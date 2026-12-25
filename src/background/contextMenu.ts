import type { Menus, Tabs } from "webextension-polyfill";
import type { ScrapeResults } from "neo-scraper";
import { getErrorMessage } from "~/utils";
import { BrowserCommand, GrabElementResult, GrabPostElementCommandData, grabContentHash } from "~/models";
import { isPanelOpenIn } from "./panel";
import { siteAdapters } from "~/sites";
import { rewriteMediaUrl } from "~/sites/mediaRewrites";

const MENU_TITLE = "Send to szuru";
const MEDIA_MENU_ID = "szuru-grab-media";
const PAGE_MENU_ID = "szuru-grab-page";
const MENU_IDS: ReadonlySet<string> = new Set([MEDIA_MENU_ID, PAGE_MENU_ID]);
const STASH_KEY = "contextGrabStash";

/**
 * Android has no context menus - the API namespace itself is absent there,
 * while the permission guarantees it on desktop. Every touch must be gated on
 * this: a top-level throw would abort the whole background page before the
 * runtime.onMessage listener in main.ts is ever registered, which surfaces to
 * users as "Could not establish connection. Receiving end does not exist."
 * for every popup command (uploads included).
 */
const contextMenusSupported = typeof browser.contextMenus !== "undefined";

/**
 * Two items whose visibility is provably disjoint, so exactly one row can
 * ever show per click - checked against both engines' matchers (Chromium's
 * ExtensionContextAndPatternMatch, Firefox's menus enabledForContext +
 * getMenuContexts):
 * - "page" only applies to clicks with no link/selection/editable/media
 *   target, so the media and page items can never match the same click.
 * - "link" lives INSIDE the media item rather than in a separate one: a
 *   linked image (every booru thumbnail) reports {image, link} at once, so a
 *   separate link-context item would duplicate the row whenever the media
 *   item is also visible. Folded in, the menu shows on every link of every
 *   site - on supported sites the element grab still resolves the post
 *   container, elsewhere links usually dead-end in the failure banner
 *   (accepted cost).
 * - Deliberately NO targetUrlPatterns: Firefox hides pattern-bearing items on
 *   page-context clicks (there is no target URL to match) and matches linked
 *   images via srcUrl OR href, while Chromium checks href only for links and
 *   never consults the patterns for page - the same item definition would
 *   behave differently per engine.
 */

/**
 * storage.local contract shared with the consuming surfaces
 * (useGrabPost.pickupStashedGrab):
 * success: { grabbedAt, targetUrl, scrapeResults: <plain JSON ScrapeResults> },
 * failure: { grabbedAt, targetUrl, error }.
 * Single slot - a new grab overwrites an unpicked one, the consumer removes
 * the key after pickup. Failures are surfaced INSIDE the consuming surface
 * (no notifications by design). The consumer is the popup, opened after the
 * stash - unless the side panel is open in the grabbed tab's window, in
 * which case it picks the stash up live and the popup stays closed (see
 * surfaceGrab / panel.ts).
 */

/**
 * Whether the popup can be auto-opened after a grab. The context menu only
 * exists where this holds: without auto-open there is no way to surface a
 * grab (notifications are not used), so the feature stays absent entirely.
 */
async function openPopupSupported(): Promise<boolean> {
  // Chromium: the manifest floor (127) is where action.openPopup became stable.
  if (typeof browser.runtime.getBrowserInfo !== "function") {
    return true;
  }
  // Firefox: openPopup exists before 149 but only works from 149 on.
  const info = await browser.runtime.getBrowserInfo();
  const major = parseInt(info.version.split(".")[0], 10);
  return major >= 149;
}

/**
 * documentUrlPatterns of the page item, restricting it to hosts scraped by
 * our engines, so the item only exists on pages some engine could handle.
 * `*://*.host/*` also matches the bare host per match-pattern semantics; both
 * forms are emitted for parity with the site adapter host lists. Raw CDN
 * media (e.g. a pbs.twimg.com url opened in its own tab) needs no entry here:
 * the media item's image/video context covers it without host restrictions.
 */
function documentUrlPatterns(): string[] {
  const patterns = new Set<string>();
  for (const host of siteAdapters.flatMap((adapter) => adapter.hosts)) {
    patterns.add(`*://${host}/*`);
    patterns.add(`*://*.${host}/*`);
  }
  return [...patterns];
}

/** (Re)creates the menu items; idempotent across reloads and SW wakes. */
async function registerContextMenu() {
  if (!contextMenusSupported) {
    return;
  }
  await browser.contextMenus.removeAll();
  if (!(await openPopupSupported())) {
    return;
  }
  // Every image/video/link on every site: on supported sites the element grab
  // resolves the post container (links included - a tag or timestamp link
  // grabs its post); on unsupported sites and raw CDN media tabs the click
  // falls through to the tier-1 rewrite tier instead.
  browser.contextMenus.create({
    id: MEDIA_MENU_ID,
    title: MENU_TITLE,
    contexts: ["image", "video", "link"],
  });
  browser.contextMenus.create({
    id: PAGE_MENU_ID,
    title: MENU_TITLE,
    // The user's model is right-clicking the post container (e.g. a tweet's
    // text area), not only its media - that surface is the page context.
    contexts: ["page"],
    documentUrlPatterns: documentUrlPatterns(),
  });
}

/**
 * Element grab (primary path): forwards the click into the page's content
 * script. Firefox resolves the exact element from targetElementId; everywhere
 * else the content script's stored contextmenu target is used.
 */
async function grabElement(info: Menus.OnClickData, tabId: number): Promise<GrabElementResult> {
  const data = info.targetElementId != undefined ? new GrabPostElementCommandData(info.targetElementId) : undefined;
  const options = info.frameId != undefined ? { frameId: info.frameId } : undefined;
  try {
    const response = await browser.tabs.sendMessage(tabId, new BrowserCommand("grab_post_element", data), options);
    return Object.assign(new GrabElementResult("no-element"), response);
  } catch (ex) {
    // e.g. "Receiving end does not exist" for cross-origin iframes without a
    // content script - or for tabs where the dev-mode injection failed. The
    // message rides in details, surfaced in the popup's failure banner.
    console.error("grab_post_element failed:", ex);
    return new GrabElementResult("no-element", undefined, `content script unreachable (${getErrorMessage(ex)})`);
  }
}

async function stashGrab(value: Record<string, unknown>, tab: Tabs.Tab) {
  // The identity rides along so the stashed grab is restorable in the popup
  // like a tab grab: the persisted state survives only while the source tab
  // stays on this url (see GrabIdentity / usePopupStatePersistence). The
  // content hash (from the raw scrape) lets the consumer tell a same-element
  // re-grab (reopen) from another element grabbed on the same page
  // (replacement). Failure stashes carry no scrapeResults and thus no hash -
  // the tab/url verdict applies to them.
  const grab = {
    windowId: tab.windowId,
    sourceTabs: [{ id: tab.id as number, url: tab.url }],
    contentHash: grabContentHash(value.scrapeResults),
  };
  await browser.storage.local.set({
    [STASH_KEY]: { grabbedAt: Date.now(), grab, ...value },
  });
}

/**
 * Stashes the grab and hands it to a surface. With the side panel open in
 * the grabbed tab's window it consumes the stash live
 * (useGrabPost.watchStashedGrabs) - opening the popup on top of it would
 * steal focus for a duplicated surface. Everywhere else the popup opens as
 * before.
 */
async function surfaceGrab(value: Record<string, unknown>, tab: Tabs.Tab) {
  await stashGrab(value, tab);
  if (!isPanelOpenIn(tab.windowId)) {
    await openPopupForGrab();
  }
}

async function openPopupForGrab() {
  try {
    // Supported browsers only (menu is gated on this) - a rejection here is
    // still swallowed so a gesture hiccup cannot produce an unhandled error.
    await browser.action.openPopup();
  } catch (ex) {
    console.log("action.openPopup failed:", ex);
  }
}

async function dispatchGrab(info: Menus.OnClickData, tab?: Tabs.Tab) {
  if (typeof info.menuItemId != "string" || !MENU_IDS.has(info.menuItemId) || !tab?.id) {
    return;
  }

  const grabbed = await grabElement(info, tab.id);

  // Count via results: scrapeResults crossed the message boundary as plain
  // JSON, so the ScrapeResults.posts getter does not exist here.
  const scrapeResults: ScrapeResults | undefined = grabbed.status == "ok" ? grabbed.scrapeResults : undefined;
  const postCount = (scrapeResults?.results ?? []).reduce((sum, result) => sum + (result.posts?.length ?? 0), 0);

  if (postCount == 0) {
    // Tier-1 rewrites: raw CDN media URLs (element grab found nothing - e.g.
    // the image was opened in its own tab). Matching produces ONE post, stashed
    // as a regular success.
    const rewritten = rewriteMediaUrl(info.srcUrl ?? info.linkUrl, info.pageUrl ?? "");
    if (rewritten) {
      await surfaceGrab({ targetUrl: info.srcUrl ?? info.linkUrl ?? info.pageUrl ?? "", scrapeResults: rewritten }, tab);
      return;
    }

    // Hand the failure to the surface's banner. The element grab's failure
    // state (which stage came up empty, or why the content script was
    // unreachable) rides in details.
    const detailLine = grabbed.details ? ` [${grabbed.details}]` : ` [${grabbed.status}]`;
    await surfaceGrab(
      { targetUrl: info.pageUrl ?? "", error: "No post found under the right-clicked element." + detailLine },
      tab,
    );
    return;
  }

  await surfaceGrab({ targetUrl: info.pageUrl ?? "", scrapeResults }, tab);
}

function onInstalledOrStartup() {
  registerContextMenu().catch((ex) => console.error("context menu registration failed:", ex));
}

browser.runtime.onInstalled.addListener(onInstalledOrStartup);
browser.runtime.onStartup.addListener(onInstalledOrStartup);
if (contextMenusSupported) {
  browser.contextMenus.onClicked.addListener((info, tab) =>
    dispatchGrab(info, tab).catch((ex) => console.error("context menu grab failed:", ex)),
  );
}
