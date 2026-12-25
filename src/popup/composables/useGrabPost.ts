import { ScrapeResults } from "neo-scraper";
import type { Ref } from "vue";
import type { Tabs } from "webextension-polyfill";
import {
  BrowserCommand,
  POPUP_SESSION_STATE_KEY,
  ScrapedPostDetails,
  grabContentHash,
  isPersistedPopupState,
  toGrabIdentity,
} from "~/models";
import type { GrabIdentity } from "~/models";
import { fetchLofterPermalinkHtml, upgradeLofterPosts } from "~/sites/lofterUpgrade";
import { cfg, usePopupStore } from "~/stores";
import { resolvePostsContent } from "./useContentResolve";
import { materializeScrapeResults } from "./materialize";

export { FALLBACK_UPLOAD_AS_URL_NAME } from "./materialize";

import { armPopupStatePersistence } from "./usePopupStatePersistence";

/**
 * storage.local key + value contract shared with the background (contextMenu.ts):
 * success: { grabbedAt, targetUrl, scrapeResults: <plain JSON ScrapeResults> },
 * failure: { grabbedAt, targetUrl, error: string }.
 * Single slot - a new grab overwrites an unpicked one, the consuming surface
 * removes the key after pickup - exactly the stash it read (see removeStash).
 */
const STASH_KEY = "contextGrabStash";
/** Unpicked grabs older than this are discarded at pickup. */
const STASH_TTL_MS = 5 * 60 * 1000;

/**
 * Consumes exactly the stash that was read: removes the key only while it
 * still holds this stash (same grabbedAt). A grab written by the background
 * while a pickup is mid-pipeline must survive for the next pickup instead of
 * being deleted by this one's cleanup.
 */
async function removeStash(grabbedAt: number | undefined) {
  if (grabbedAt == undefined) {
    await browser.storage.local.remove(STASH_KEY);
    return;
  }
  const current = (await browser.storage.local.get(STASH_KEY))[STASH_KEY];
  if (!current || current.grabbedAt == grabbedAt) {
    await browser.storage.local.remove(STASH_KEY);
  }
}

interface GrabPostDeps {
  /**
   * Shared with the page watches: grabPost turns it off while replacing the
   * posts so the selectedPostId watch does not trigger findSimilar mid-grab.
   */
  enableAutoSearch: Ref<boolean>;
  findSimilar: (post: ScrapedPostDetails | undefined) => Promise<void>;
  loadTagCounts: () => Promise<void>;
  fetchPostsInfo: () => Promise<void>;
}

/** Orchestrates multi-tab grabbing: scrape the selected tabs and rebuild the popup's posts. */
export function useGrabPost(deps: GrabPostDeps) {
  const pop = usePopupStore();
  const { enableAutoSearch, findSimilar, loadTagCounts, fetchPostsInfo } = deps;

  /**
   * The post-population block shared by both entry points (tab grab and stash
   * pickup): select the first post and kick off the content info/similar search
   * pipeline exactly once.
   */
  async function populatePosts() {
    // Hack so that findSimilar does not trigger when we set selectedPostId, due to the watch(...).
    // This because we might change the contentUrl in fetchPostInfo, after which we'd need to call findSimilar again.
    // In which case it would be better to just call it once.
    enableAutoSearch.value = false;
    pop.selectedPostId = pop.posts[0].id;

    // Block uploads and manual similar searches until the pipeline settles:
    // the lofter permalink upgrade (and the content resolution/info probes)
    // can still change the content urls, and acting on the pre-upgrade url
    // would submit or reverse-search the wrong rendition with no re-run.
    pop.grabPipelineRunning = true;
    try {
      // Lofter normalization: single-image card grabs keep the feed rendition
      // (no gallery `large` reference), while the post's permalink page serves
      // a different stored rendition - adopt the permalink's bigimgsrc urls so
      // both grab surfaces yield the same file (and the booru's dedup sees one
      // post). Runs after paint (the preview shows the identical-pixels feed
      // rendition meanwhile) and before the content resolution/info probes so
      // they measure the final urls. Best-effort: failures keep the scraped
      // urls.
      try {
        await upgradeLofterPosts(pop.posts, fetchLofterPermalinkHtml);
      } catch (ex) {
        console.error("lofter permalink upgrade failed:", ex);
      }

      // Resolution needs the same instance tag data as the usage counts, so
      // either option triggers the shared (single) batched fetch.
      if (cfg.value.loadTagCounts || cfg.value.resolveTagAliases) {
        loadTagCounts();
      }

      // Swap video placeholders for their real content (twitter mp4 variants,
      // bluesky video classification) before the info probe reads them.
      await resolvePostsContent(pop.posts);

      if (cfg.value.fetchPostInfo) {
        await fetchPostsInfo();
      }
    } finally {
      pop.grabPipelineRunning = false;
    }

    // Delayed call to findSimilar, as fetchPostInfo might change the post's contentUrl.
    enableAutoSearch.value = true;
    // Video posts skip the auto search: their reverse search is exact-match
    // only, and it would download the entire media through the client on mere
    // selection. The manual button and the upload-time exact-post handling
    // remain.
    if (cfg.value.autoSearchSimilar && pop.selectedPost.contentType != "video") {
      findSimilar(pop.selectedPost);
    }
  }

  async function grabPost() {
    // Get active tab
    const selectedTabs = await getSelectedTabs();
    const selectedTabIds = selectedTabs.map((tab) => tab.id as number);

    const scrapeResults: ScrapeResults = new ScrapeResults();
    for (const selectedTabId of selectedTabIds) {
      // Send 'grab_post' to the content script on the active tabs
      let x: any;
      try {
        x = await browser.tabs.sendMessage(selectedTabId, new BrowserCommand("grab_post"));
      } catch (ex) {
        // A highlighted tab without a content script (chrome://, a page from
        // before the extension loaded, ...) must not discard the other
        // tabs' results - skip it and keep grabbing.
        console.error("grab_post failed on tab", selectedTabId, ex);
        continue;
      }
      // We need to create a new ScrapeResults object and fill it with our data, because the get_posts()
      // method gets 'lost' when sent from the contentscript to the popup (it gets JSON.stringified and any prototype defines are lost there)
      const results: ScrapeResults = Object.assign(new ScrapeResults(), x);

      for (const result of results.results) {
        const res = scrapeResults.results.find((r) => r.engine === result.engine);
        if (res) res.posts.push(...result.posts);
        else scrapeResults.results.push(result);
      }
    }

    console.dir(scrapeResults);

    // Record where these posts came from: the persisted state's restore
    // guard (usePopupStatePersistence) only offers old info while the popup
    // reopens on one of these tabs, still on the same url. The content hash
    // comes from the RAW scrape (pre-materialization) so it stays comparable
    // with the background's stash hashes (see sameGrabIdentity).
    pop.grab = {
      windowId: selectedTabs[0].windowId,
      sourceTabs: selectedTabs.map((tab) => ({ id: tab.id as number, url: tab.url })),
      contentHash: grabContentHash(scrapeResults),
    };

    pop.posts.splice(0);
    pop.posts.push(...materializeScrapeResults(scrapeResults));
    // Same early arming as the stash pickup: the pipeline below is network
    // work and the user can edit while it runs - those edits must persist.
    if (pop.posts.length > 0) {
      armPopupStatePersistence();
      await populatePosts();
    }
  }

  /**
   * Identity match: some source tab id, same url when both sides know it,
   * and - when both sides carry one - the same content hash. A differing
   * hash means another element was grabbed on the same page: a deliberate
   * replacement, not a reopen. Missing hashes (failure stashes, sessions
   * persisted before the hash existed) only weaken the check, like unknown
   * urls.
   */
  function sameGrabIdentity(a: GrabIdentity, b: GrabIdentity): boolean {
    const sameTab = b.sourceTabs.some((st) =>
      a.sourceTabs.some((ss) => ss.id == st.id && (ss.url === undefined || st.url === undefined || ss.url == st.url)),
    );
    if (!sameTab) {
      return false;
    }
    return a.contentHash === undefined || b.contentHash === undefined || a.contentHash == b.contentHash;
  }

  /**
   * Whether a stash targets the session the user is already working on: the
   * live store's grab (panel live pickup - the store IS the session) or the
   * persisted session's grab (popup mount path - the store is still empty).
   */
  async function isSameGrabContext(identity: GrabIdentity): Promise<boolean> {
    if (pop.grab && sameGrabIdentity(pop.grab, identity)) {
      return true;
    }
    try {
      const storedSession = (await browser.storage.session.get(POPUP_SESSION_STATE_KEY))[POPUP_SESSION_STATE_KEY];
      const sessionIdentity = isPersistedPopupState(storedSession) ? toGrabIdentity(storedSession.grab) : undefined;
      return sessionIdentity != undefined && sameGrabIdentity(sessionIdentity, identity);
    } catch (ex) {
      console.error("Reading the persisted popup state failed:", ex);
      return false;
    }
  }

  /**
   * Picks up a context-menu stash written by the background. Returns:
   * - "picked": posts materialized into the popup,
   * - "failed": the grab failed; the error banner is shown instead (the tab
   *   auto-grab must NOT run - the user aimed at a post, not at the page),
   * - "none": nothing usable - or a same-context re-grab, which is a REOPEN
   *   of the session rather than a replacement (see below) - caller falls
   *   through to the restore / keeps the live state.
   * The stash key is removed once consumed, so a popup crash never loses a grab.
   */
  async function pickupStashedGrab(): Promise<"picked" | "failed" | "none"> {
    let stored: any;
    try {
      stored = (await browser.storage.local.get(STASH_KEY))[STASH_KEY];
    } catch (ex) {
      console.error("Reading the context grab stash failed:", ex);
      return "none";
    }

    if (!stored) {
      return "none";
    }

    if (typeof stored.grabbedAt != "number" || Date.now() - stored.grabbedAt > STASH_TTL_MS) {
      await removeStash(typeof stored.grabbedAt == "number" ? stored.grabbedAt : undefined);
      return "none";
    }

    // A stash whose identity matches the session the user is already working
    // on is a REOPEN, not a replacement: re-right-clicking the SAME element
    // is the common way to bring the popup back, and replacing the session
    // with a fresh scrape would drop pending tag edits. The scrape is
    // discarded - Re-grab is the explicit refresh - and "none" sends the
    // popup to the session restore / makes the panel's live watcher a no-op.
    // A different tab or url still replaces everything, so wipe-on-navigate
    // (background/sessionState.ts) stays intact - and so does grabbing
    // ANOTHER element of the same page: there tab+url match, but the stash's
    // content hash (what was scraped) differs from the session's, which
    // makes it a replacement (see sameGrabIdentity). This also covers
    // failure stashes: a failed right-click on the page already being worked
    // on must not degrade the session to an empty store + banner.
    const stashIdentity = toGrabIdentity(stored.grab);
    if (stashIdentity && (await isSameGrabContext(stashIdentity))) {
      await removeStash(stored.grabbedAt);
      return "none";
    }

    // Failure record: the background opened the surface to show exactly this.
    if (stored.error) {
      pop.contextGrabError = stored.error;
      await removeStash(stored.grabbedAt);
      return "failed";
    }

    if (!stored.scrapeResults) {
      await removeStash(stored.grabbedAt);
      return "none";
    }

    try {
      // Same prototype rehydration as the tab grab path: storage JSON-serializes
      // the class instances away.
      const scrapeResults = Object.assign(new ScrapeResults(), stored.scrapeResults);
      // Materialize before touching the store: a deterministically bad stash
      // must never block popup opens.
      const posts = materializeScrapeResults(scrapeResults);
      pop.posts.splice(0);
      pop.posts.push(...posts);
      // Arm the persistence writer NOW, before the population pipeline's
      // network awaits: the posts are already visible and the user can start
      // editing immediately - edits made while the pipeline runs must land
      // in the session, not die with an unarmed writer.
      armPopupStatePersistence();
    } catch (ex) {
      console.error("Materializing the stashed grab failed:", ex);
      await removeStash(stored.grabbedAt);
      return "none";
    }

    // The stash carries the grab identity recorded by the background (right-
    // clicked tab + url): from here on this grab is restorable like any tab
    // grab. A malformed identity is tolerated - the grab simply is not
    // restorable (toGrabIdentity yields undefined).
    pop.grab = toGrabIdentity(stored.grab);

    await removeStash(stored.grabbedAt);

    if (pop.posts.length > 0) {
      await populatePosts();
    }

    return "picked";
  }

  /**
   * Serialized stash pickups. Context-menu grabs can arrive while a pickup
   * is still running its population pipeline (the panel's live watcher
   * fires on every stash write), and two concurrent populatePosts would
   * interleave store mutations. Pickups run in arrival order; a stash that
   * arrived while an earlier pickup ran is consumed by the next one (see
   * removeStash).
   */
  let stashPickups: Promise<unknown> = Promise.resolve();

  function pickupStashedGrabQueued(): Promise<"picked" | "failed" | "none"> {
    const run = stashPickups.then(() => pickupStashedGrab());
    stashPickups = run.catch(() => undefined);
    return run;
  }

  /**
   * Live stash consumption for the side panel surface: the background
   * stashes the grab and skips opening the popup when this surface is open
   * in the grabbed tab's window (panel.ts isPanelOpenIn) - this watcher is
   * the only thing that picks the grab up. The popup surface does not
   * register it: the popup cannot be open while a grab happens (right-
   * clicking a page light-dismisses it first), so its pickup stays
   * mount-time only. Only stash writes trigger a pickup - the removal is
   * this surface's own consumption echo.
   */
  function watchStashedGrabs() {
    browser.storage.onChanged.addListener((changes, area) => {
      if (area != "local" || changes[STASH_KEY]?.newValue == undefined) {
        return;
      }
      pickupStashedGrabQueued().catch((ex) => console.error("Live stash pickup failed:", ex));
    });
  }

  return { grabPost, pickupStashedGrab: pickupStashedGrabQueued, watchStashedGrabs };
}

async function getSelectedTabs(): Promise<Tabs.Tab[]> {
  const selectedTabs = await browser.tabs.query({
    highlighted: true,
    currentWindow: true,
  });

  if (selectedTabs.length > 0 && selectedTabs[0].id) {
    return selectedTabs.filter((tab) => tab.id);
  }
  throw new Error("No active tab.");
}
