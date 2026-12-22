import { describe, expect, it, vi } from "vitest";
import { ScrapeResult, ScrapedPost, ScrapeResults } from "neo-scraper";
import { mediaSrcFromTarget, mediaUrlsMatch, resolveGrabTarget, scrapeGrabTarget } from "./grabTarget";

// Uses the vitest jsdom environment's own document: mediaSrcFromTarget and
// resolveGrabTarget must operate in the same DOM realm as the elements for
// instanceof/isConnected to hold (a separate new JSDOM() realm would not).

function elementFrom(html: string): Element {
  const wrapper = document.createElement("div");
  wrapper.innerHTML = html.trim();
  return wrapper.firstElementChild!;
}

// Mirror of the live tweet shape: media img inside the tweet article, plus a
// stale (re-render-replaced) node that is no longer in the document.
function fixture() {
  document.body.innerHTML = `
    <article data-testid="tweet">
      <div data-testid="User-Name"><a href="/ArtistOne"><span>Artist One</span></a></div>
      <a role="link" href="/ArtistOne/status/111/photo/1">
        <div data-testid="tweetPhoto"><img id="live" src="https://pbs.twimg.com/media/HU1?format=jpg&amp;name=small"></div>
      </a>
    </article>`;
  const stale = document.createElement("img");
  stale.src = "https://pbs.twimg.com/media/HU1?format=jpg&name=small";
  return { stale, live: document.querySelector("#live")! };
}

describe("mediaSrcFromTarget", () => {
  it("returns the src of an image target", () => {
    expect(mediaSrcFromTarget(elementFrom(`<img src="https://pbs.twimg.com/media/HU1?format=jpg&name=small">`))).toBe(
      "https://pbs.twimg.com/media/HU1?format=jpg&name=small",
    );
  });

  it("returns undefined for an image without a usable src", () => {
    expect(mediaSrcFromTarget(elementFrom(`<img>`))).toBeUndefined();
    expect(mediaSrcFromTarget(elementFrom(`<img src="">`))).toBeUndefined();
  });

  it("returns the poster of a video target", () => {
    expect(
      mediaSrcFromTarget(elementFrom(`<video poster="https://pbs.twimg.com/amplify_video_thumb/1/img/x.jpg">`)),
    ).toBe("https://pbs.twimg.com/amplify_video_thumb/1/img/x.jpg");
    expect(mediaSrcFromTarget(elementFrom(`<video></video>`))).toBeUndefined();
  });

  it("returns undefined for non-media targets", () => {
    expect(mediaSrcFromTarget(elementFrom(`<div></div>`))).toBeUndefined();
    expect(mediaSrcFromTarget(elementFrom(`<a href="/x"><span>t</span></a>`))).toBeUndefined();
    expect(mediaSrcFromTarget(null)).toBeUndefined();
  });
});

describe("mediaUrlsMatch", () => {
  it("matches on origin + path, ignoring rendition params", () => {
    expect(
      mediaUrlsMatch(
        "https://pbs.twimg.com/media/HU1?format=jpg&name=small",
        "https://pbs.twimg.com/media/HU1?format=jpg&name=orig",
      ),
    ).toBe(true);
    expect(mediaUrlsMatch("https://pbs.twimg.com/media/HU1", "https://pbs.twimg.com/media/HU1?format=jpg")).toBe(true);
  });

  it("does not match a different media id or host", () => {
    expect(mediaUrlsMatch("https://pbs.twimg.com/media/HU1", "https://pbs.twimg.com/media/XYZ")).toBe(false);
    expect(mediaUrlsMatch("https://pbs.twimg.com/media/HU1", "https://evil.example/media/HU1")).toBe(false);
  });

  it("rejects unparseable urls", () => {
    expect(mediaUrlsMatch("not a url", "https://pbs.twimg.com/media/HU1")).toBe(false);
  });
});

describe("resolveGrabTarget", () => {
  const srcUrl = "https://pbs.twimg.com/media/HU1?format=jpg&name=small";

  it("returns a connected candidate untouched (fallback not consulted)", () => {
    const { live } = fixture();

    expect(resolveGrabTarget(live, "https://pbs.twimg.com/media/other", document)).toBe(live);
  });

  it("revives the target from the tracked media url when the candidate is disconnected", () => {
    const { stale, live } = fixture();

    const resolved = resolveGrabTarget(stale, srcUrl, document);
    expect(resolved?.isConnected).toBe(true);
    expect(resolved).toBe(live);
  });

  it("revives across rendition param changes (name=small vs name=orig)", () => {
    const { stale, live } = fixture();

    expect(resolveGrabTarget(stale, "https://pbs.twimg.com/media/HU1?format=jpg&name=orig", document)).toBe(live);
  });

  it("keeps the bail behavior when nothing matches", () => {
    const { stale } = fixture();

    expect(resolveGrabTarget(stale, "https://pbs.twimg.com/media/other", document)).toBeUndefined();
    expect(resolveGrabTarget(stale, undefined, document)).toBeUndefined();
    expect(resolveGrabTarget(undefined, undefined, document)).toBeUndefined();
  });

  it("prefers the connected candidate even when a same-url img exists elsewhere", () => {
    const { live } = fixture();

    const elsewhere = document.createElement("img");
    elsewhere.src = srcUrl;
    document.body.appendChild(elsewhere);

    expect(resolveGrabTarget(live, srcUrl, document)).toBe(live);
    expect(elsewhere.isConnected).toBe(true);
    elsewhere.remove();
  });
});

describe("scrapeGrabTarget", () => {
  const srcUrl = "https://pbs.twimg.com/media/HU1?format=jpg&name=small";

  function resultsWith(contentUrls: string[]): ScrapeResults {
    const res = new ScrapeResults();
    const result = new ScrapeResult("twitter");
    for (const contentUrl of contentUrls) {
      const post = new ScrapedPost();
      post.contentUrl = contentUrl;
      result.tryAddPost(post);
    }
    res.results.push(result);
    return res;
  }

  // The x.com timeline shape: the live media img inside the tweet article,
  // the tweet body div (container-anchored), and the site's menu overlay
  // CONNECTED but portaled outside any article.
  function fixtureWithMenu() {
    const { live } = fixture();
    const bodyDiv = elementFrom(`<div id="tweet-body"><span>some art</span></div>`);
    document.querySelector("article")!.appendChild(bodyDiv);
    const menu = elementFrom(`<div id="site-menu" role="menu"><span>Copy image address</span></div>`);
    document.body.appendChild(menu);
    return { live, bodyDiv, menu };
  }

  it("returns the first scrape untouched when it produced posts", () => {
    const { live, menu } = fixtureWithMenu();
    const scrape = vi.fn(() => resultsWith(["https://pbs.twimg.com/media/HU1?format=jpg&name=orig"]));

    const res = scrapeGrabTarget(menu, [], document, srcUrl, scrape);

    expect(res.posts).toHaveLength(1);
    expect(scrape).toHaveBeenCalledTimes(1);
    expect(scrape).toHaveBeenCalledWith(menu);
    expect(scrape).not.toHaveBeenCalledWith(live);
  });

  it("retries via the tracked media url when the resolved target yields nothing", () => {
    // Menu overlay first (no container -> empty), then the revived img (the
    // tweet article) -> the real post.
    const { live, menu } = fixtureWithMenu();
    const scrape = vi.fn((el: Element) =>
      el === menu ? resultsWith([]) : resultsWith(["https://pbs.twimg.com/media/HU1?format=jpg&name=orig"]),
    );

    const res = scrapeGrabTarget(menu, [], document, srcUrl, scrape);

    expect(res.posts).toHaveLength(1);
    expect(res.posts[0].contentUrl).toBe("https://pbs.twimg.com/media/HU1?format=jpg&name=orig");
    expect(scrape).toHaveBeenNthCalledWith(1, menu);
    expect(scrape).toHaveBeenNthCalledWith(2, live);
  });

  it("keeps the empty result when the revived target yields nothing too", () => {
    const { menu } = fixtureWithMenu();
    const scrape = vi.fn(() => resultsWith([]));

    const res = scrapeGrabTarget(menu, [], document, srcUrl, scrape);

    expect(res.posts).toHaveLength(0);
    expect(scrape).toHaveBeenCalledTimes(2);
    menu.remove();
  });

  it("never retries without a tracked media url and no retry targets", () => {
    const { menu } = fixtureWithMenu();
    const scrape = vi.fn(() => resultsWith([]));

    const res = scrapeGrabTarget(menu, [], document, undefined, scrape);

    expect(res.posts).toHaveLength(0);
    expect(scrape).toHaveBeenCalledTimes(1);
    menu.remove();
  });

  it("does not double-scrape when the revived target is the resolved element itself", () => {
    const { live } = fixture();
    const scrape = vi.fn(() => resultsWith([]));

    const res = scrapeGrabTarget(live, [], document, srcUrl, scrape);

    expect(res.posts).toHaveLength(0);
    expect(scrape).toHaveBeenCalledTimes(1);
  });

  it("retries the container-anchored right-click element (post-body grab, no media url)", () => {
    // Right-clicking the tweet BODY: no media url is tracked, the resolved
    // target is the portaled menu overlay, and the sticky container-anchored
    // element is the tweet body -> its scrape carries the tweet's media.
    const { bodyDiv, menu } = fixtureWithMenu();
    const scrape = vi.fn((el: Element) =>
      el === menu
        ? resultsWith([])
        : resultsWith(["https://pbs.twimg.com/media/FAAA111?format=jpg&name=orig"]),
    );

    const res = scrapeGrabTarget(menu, [bodyDiv], document, undefined, scrape);

    expect(res.posts).toHaveLength(1);
    expect(res.posts[0].contentUrl).toBe("https://pbs.twimg.com/media/FAAA111?format=jpg&name=orig");
    expect(scrape).toHaveBeenNthCalledWith(1, menu);
    expect(scrape).toHaveBeenNthCalledWith(2, bodyDiv);
    expect(scrape).toHaveBeenCalledTimes(2);
    menu.remove();
  });

  it("runs the container retry before the media revival", () => {
    const { live, bodyDiv, menu } = fixtureWithMenu();
    const scrape = vi.fn((el: Element) =>
      el === bodyDiv ? resultsWith(["https://pbs.twimg.com/media/FROMBODY?format=jpg&name=orig"]) : resultsWith([]),
    );

    const res = scrapeGrabTarget(menu, [bodyDiv], document, srcUrl, scrape);

    expect(res.posts[0].contentUrl).toBe("https://pbs.twimg.com/media/FROMBODY?format=jpg&name=orig");
    expect(scrape).toHaveBeenNthCalledWith(2, bodyDiv);
    expect(scrape).toHaveBeenCalledTimes(2);
    expect(scrape).not.toHaveBeenCalledWith(live);
    menu.remove();
  });

  it("falls through to the media revival when the container retry also yields nothing", () => {
    const { live, bodyDiv, menu } = fixtureWithMenu();
    const scrape = vi.fn((el: Element) => (el === live ? resultsWith(["https://pbs.twimg.com/media/HU1?format=jpg&name=orig"]) : resultsWith([])));

    const res = scrapeGrabTarget(menu, [bodyDiv], document, srcUrl, scrape);

    expect(res.posts).toHaveLength(1);
    expect(res.posts[0].contentUrl).toBe("https://pbs.twimg.com/media/HU1?format=jpg&name=orig");
    expect(scrape).toHaveBeenNthCalledWith(1, menu);
    expect(scrape).toHaveBeenNthCalledWith(2, bodyDiv);
    expect(scrape).toHaveBeenNthCalledWith(3, live);
    menu.remove();
  });

  it("scrapes a disconnected but intact retry target (x.com detaches the article subtree on menu open)", () => {
    // The menu-open re-render removes the whole article subtree wholesale;
    // the sticky element goes disconnected, but its internal parent chain
    // still resolves the (detached) article - fully scrapeable.
    const detached = elementFrom(`<div id="detached-tweet"><span>some art</span></div>`);
    const { menu } = fixtureWithMenu();
    const scrape = vi.fn((el: Element) =>
      el === detached ? resultsWith(["https://pbs.twimg.com/media/HU1?format=jpg&name=orig"]) : resultsWith([]),
    );

    const res = scrapeGrabTarget(menu, [detached], document, undefined, scrape);

    expect(res.posts).toHaveLength(1);
    expect(res.posts[0].contentUrl).toBe("https://pbs.twimg.com/media/HU1?format=jpg&name=orig");
    expect(scrape).toHaveBeenNthCalledWith(1, menu);
    expect(scrape).toHaveBeenNthCalledWith(2, detached);
    menu.remove();
  });

  it("skips a retry target equal to the resolved element", () => {
    const { menu } = fixtureWithMenu();
    const scrape = vi.fn(() => resultsWith([]));

    const res = scrapeGrabTarget(menu, [menu], document, undefined, scrape);

    expect(res.posts).toHaveLength(0);
    expect(scrape).toHaveBeenCalledTimes(1);
    menu.remove();
  });

  it("does not media-revive into a target already covered by the retry targets", () => {
    const { live, menu } = fixtureWithMenu();
    // The sticky container-anchored element IS the media img itself (image
    // right-click with the menu overlay resolved) - the revival must not
    // scrape it a second time after the container retry already failed.
    const scrape = vi.fn(() => resultsWith([]));

    const res = scrapeGrabTarget(menu, [live], document, srcUrl, scrape);

    expect(res.posts).toHaveLength(0);
    expect(scrape).toHaveBeenCalledTimes(2);
    expect(scrape).toHaveBeenNthCalledWith(1, menu);
    expect(scrape).toHaveBeenNthCalledWith(2, live);
    menu.remove();
  });
});
