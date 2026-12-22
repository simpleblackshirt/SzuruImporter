import { NeoScraper, ScrapeResults } from "neo-scraper";
import { BrowserCommand, GrabElementResult } from "~/models";
import { mediaSrcFromTarget, resolveGrabTarget, scrapeGrabTarget } from "~/contentScripts/grabTarget";
import { rewriteMediaUrl } from "~/sites/mediaRewrites";

// Firefox `browser.tabs.executeScript()` requires scripts return a primitive value
(() => {
  // One shared instance: the click tracker below runs on every click and
  // constructing all engines per event would be wasteful.
  const scraper = new NeoScraper();

  // The contextMenus API only reports clicked URLs, never the clicked element
  // (Chrome's OnClickData.targetElementId has no consuming API). This
  // capture-phase listener records the right-clicked element before the menu
  // opens; it is the portable baseline for element-scoped grabs.
  let lastRightClicked: Element | undefined = undefined;

  // The media url of the last right-clicked media element. Node identity is
  // fragile on sites that re-render media around their own context menus
  // (x.com swaps the image node when its media menu opens, and the native
  // menu is only reachable on a second right-click whose target is the
  // menu's overlay) - the url is the re-render-proof handle for resolving
  // the target. Deliberately NOT cleared on non-media targets: the overlay
  // right-click must not erase the image clicked before it.
  let lastRightClickedMediaSrc: string | undefined = undefined;

  // The last right-click element that sat INSIDE a post container. Site menus
  // portal their overlays outside the post container (x.com's media menu
  // resolves to a document-root node on grab), so the menu-item click itself
  // anchors nothing - this sticky handle still points at the element the user
  // aimed at. Deliberately NOT cleared on overlay right-clicks, mirroring the
  // media url above.
  let lastRightClickedInContainer: Element | undefined = undefined;

  // The container SCRAPE stashed at right-click time. The 2026-12 x.com
  // redesign re-renders the timeline when its menu opens - the right-clicked
  // article subtree detaches wholesale, so a grab resolved at menu-item click
  // time scrapes nodes whose container ancestry is gone. The resting DOM from
  // right-click moment predates all of that and is scrape-proven by
  // definition. Sticky like the media url above (overlay right-clicks don't
  // clear it); superseded by the next container-anchored right-click.
  let lastRightClickedSnapshot: ScrapeResults | undefined = undefined;

  window.addEventListener(
    "contextmenu",
    (event) => {
      const target = event.target;
      lastRightClicked = target instanceof Element ? target : undefined;
      lastRightClickedMediaSrc = mediaSrcFromTarget(target) ?? lastRightClickedMediaSrc;
      if (target instanceof Element) {
        const container = scraper.findPostContainer(target);
        if (container) {
          lastRightClickedInContainer = target;
          try {
            lastRightClickedSnapshot = scraper.scrapeElement(container);
          } catch (error) {
            console.error("[szuru] right-click snapshot scrape failed:", error);
          }
        }
      }
    },
    true,
  );

  // Viewer candidate tracking: site viewers (e.g. Lofter's) open from a
  // left-click on a card image and render the enlarged artwork WITHOUT any
  // metadata linking back to the post. Remembering the card the click
  // resolved to lets a later viewer grab carry full metadata.
  const viewerCandidateTtl = 5 * 60 * 1000;
  let viewerCandidate: { element: Element; at: number } | undefined = undefined;

  window.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        return;
      }
      const card = scraper.findPostContainer(target);
      if (card) {
        viewerCandidate = { element: card, at: Date.now() };
      }
    },
    true,
  );

  function grabPost(): ScrapeResults {
    // Raw CDN media page (e.g. a pbs.twimg.com url opened in its own tab):
    // no site engine claims the location and the fallback engine would emit
    // a bare, un-upgraded post. Prefer the same tier-1 rewrites the
    // background's context-menu tier uses, so both grab paths agree on CDN
    // urls. The canImport guard keeps site engines authoritative elsewhere.
    if (!scraper.engines.some((engine) => engine.canImport(document.location))) {
      const rewritten = rewriteMediaUrl(document.location.href, document.location.href);
      if (rewritten) {
        return rewritten;
      }
    }
    return scraper.scrapeDocument(document, true);
  }

  function grabPostElement(targetElementId?: number): GrabElementResult {
    if (!scraper.engines.some((engine) => engine.canImport(document.location))) {
      return new GrabElementResult("unsupported-site", undefined, `no engine matches ${document.location.href}`);
    }

    // Prefer Firefox's exact element resolution (menus.getTargetElement runs
    // in the frame the click happened in, so the id always matches this
    // document) over the possibly stale stored element.
    let element: Element | undefined = lastRightClicked;
    if (targetElementId != undefined && typeof browser.menus?.getTargetElement === "function") {
      element = browser.menus.getTargetElement(targetElementId) ?? element;
    }

    // Sites re-render media around their own context menus (x.com swaps the
    // image node when its media menu opens, and the native menu is only
    // reachable on a second right-click onto the menu's overlay), which can
    // leave both references disconnected - revive the target from the media
    // url tracked at right-click time. Failure keeps the caller's bail
    // behavior (the rewrite tier / failure banner).
    const resolved = resolveGrabTarget(element, lastRightClickedMediaSrc, document);
    if (!resolved) {
      return new GrabElementResult("no-element");
    }
    element = resolved;

    // Lofter's image viewer (div.photos) renders the enlarged image without
    // any metadata linking back to the post. The left-click that OPENED the
    // viewer resolved the real post card - prefer it while fresh. Without a
    // fresh candidate the engine falls back to a content-only grab of the
    // overlay image(s).
    if (element.closest("div.photos")) {
      const candidate = viewerCandidate;
      if (
        candidate &&
        candidate.element.isConnected &&
        Date.now() - candidate.at <= viewerCandidateTtl
      ) {
        return new GrabElementResult("ok", scraper.scrapeElement(candidate.element));
      }
    }

    // When the resolved target scrapes to nothing, retry: x.com's media menu
    // overlay portals outside the tweet article (timeline grabs resolved to a
    // connected but article-less node), while the container-anchored
    // right-click element and the tracked media url still identify the actual
    // post. See scrapeGrabTarget.
    const results = scrapeGrabTarget(
      element,
      [lastRightClickedInContainer].filter((el): el is Element => el !== undefined),
      document,
      lastRightClickedMediaSrc,
      (el) => scraper.scrapeElement(el),
    );
    if (results.posts.length > 0) {
      return new GrabElementResult("ok", results);
    }
    // The menu-open re-render can leave every node-based target without
    // container ancestry. The right-click-time snapshot predates it: same
    // container, scraped while the DOM was still resting. Same stickiness
    // semantics as the media url (overlay right-clicks don't clear it).
    if (lastRightClickedSnapshot && lastRightClickedSnapshot.posts.length > 0) {
      return new GrabElementResult("ok", lastRightClickedSnapshot);
    }
    return new GrabElementResult("no-container");
  }

  async function messageHandler(cmd: BrowserCommand): Promise<any> {
    switch (cmd.name) {
      case "grab_post":
        return grabPost();
      case "grab_post_element":
        return grabPostElement(cmd.data?.targetElementId);
    }
  }

  browser.runtime.onMessage.addListener(messageHandler);
})();
