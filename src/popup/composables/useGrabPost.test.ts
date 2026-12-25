import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { createPinia, setActivePinia } from "pinia";

const testCtx = vi.hoisted(() => {
  const browserStub = {
    runtime: {
      getURL: (path: string) => `moz-extension://test-uuid/${path.replace(/^\//, "")}`,
    },
    tabs: {
      query: vi.fn().mockResolvedValue([]),
      sendMessage: vi.fn(),
    },
    storage: {
      local: {
        get: vi.fn().mockResolvedValue({}),
        set: vi.fn().mockResolvedValue(undefined),
        remove: vi.fn().mockResolvedValue(undefined),
      },
      session: {
        get: vi.fn().mockResolvedValue({}),
        set: vi.fn().mockResolvedValue(undefined),
        remove: vi.fn().mockResolvedValue(undefined),
      },
      onChanged: { addListener: vi.fn() },
    },
  };
  return { browserStub };
});

// unplugin-auto-import turns the global `browser` into an import of webextension-polyfill,
// which throws outside of a real extension environment.
vi.mock("webextension-polyfill", () => testCtx.browserStub);

import { POPUP_SESSION_STATE_KEY, grabContentHash } from "~/models";
import { cfg, usePopupStore } from "~/stores";
import { flushPopupState } from "./usePopupStatePersistence";
import { useGrabPost } from "./useGrabPost";

// The serialized ScrapeResults shape as it arrives from the content script /
// stash: class prototypes lost, and only own properties survive - the posts
// getter is gone, so the wire shape carries results only.
const scrapedPost = {
  contentUrl: "https://pbs.twimg.com/media/abc.jpg",
  contentType: "image",
  pageUrl: "",
  rating: "safe",
  sources: [],
  tags: [],
  notes: [],
  uploadMode: "url",
};
const stashedScrapeResults = {
  results: [{ engine: "twitter", description: "", posts: [scrapedPost] }],
};

function makeDeps() {
  return {
    enableAutoSearch: ref(true),
    findSimilar: vi.fn().mockResolvedValue(undefined),
    loadTagCounts: vi.fn().mockResolvedValue(undefined),
    fetchPostsInfo: vi.fn().mockResolvedValue(undefined),
  };
}

async function makeComposable() {
  setActivePinia(createPinia());
  const deps = makeDeps();
  const composable = useGrabPost(deps);
  // Keep populatePosts offline and deterministic per test.
  cfg.value.fetchPostInfo = false;
  cfg.value.loadTagCounts = false;
  cfg.value.resolveTagAliases = false;
  cfg.value.autoSearchSimilar = false;
  return { pop: usePopupStore(), deps, ...composable };
}

beforeEach(() => {
  vi.clearAllMocks();
  testCtx.browserStub.storage.local.get.mockResolvedValue({});
  testCtx.browserStub.storage.local.remove.mockResolvedValue(undefined);
  testCtx.browserStub.storage.session.get.mockResolvedValue({});
  testCtx.browserStub.tabs.query.mockResolvedValue([]);
});

describe("pickupStashedGrab", () => {
  it("populates the popup from a fresh stash and removes the key afterwards", async () => {
    const { pop, pickupStashedGrab } = await makeComposable();
    const stash = { grabbedAt: Date.now(), targetUrl: "https://x.com/status/123", scrapeResults: stashedScrapeResults };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    const picked = await pickupStashedGrab();

    expect(picked).toBe("picked");
    expect(pop.posts).toHaveLength(1);
    expect(pop.posts[0].name).toBe("[twitter] Post 1");
    expect(pop.selectedPostId).toBe(pop.posts[0].id);
    expect(pop.contextGrabError).toBeUndefined();
    expect(testCtx.browserStub.storage.local.remove).toHaveBeenCalledWith("contextGrabStash");
  });

  it("returns 'none' when there is no stash", async () => {
    const { pop, pickupStashedGrab } = await makeComposable();

    const picked = await pickupStashedGrab();

    expect(picked).toBe("none");
    expect(pop.posts).toHaveLength(0);
    expect(testCtx.browserStub.storage.local.remove).not.toHaveBeenCalled();
  });

  it("surfaces a failure record as the banner and does not grab the tab", async () => {
    const { pop, pickupStashedGrab } = await makeComposable();
    const stash = { grabbedAt: Date.now(), targetUrl: "https://x.com/status/123", error: "No post found under the right-clicked element." };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    const picked = await pickupStashedGrab();

    expect(picked).toBe("failed");
    expect(pop.contextGrabError).toBe("No post found under the right-clicked element.");
    expect(pop.posts).toHaveLength(0);
    expect(testCtx.browserStub.storage.local.remove).toHaveBeenCalledWith("contextGrabStash");
  });

  it("discards a stash older than the ttl", async () => {
    const { pickupStashedGrab } = await makeComposable();
    const stash = {
      grabbedAt: Date.now() - 6 * 60 * 1000,
      targetUrl: "https://x.com/status/123",
      scrapeResults: stashedScrapeResults,
    };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    const picked = await pickupStashedGrab();

    expect(picked).toBe("none");
    expect(testCtx.browserStub.storage.local.remove).toHaveBeenCalledWith("contextGrabStash");
  });

  it("discards a malformed stash and never blocks the popup", async () => {
    const { pop, pickupStashedGrab } = await makeComposable();
    // results as a number makes materializeScrapeResults throw.
    const stash = { grabbedAt: Date.now(), targetUrl: "", scrapeResults: { results: 5 } };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    const picked = await pickupStashedGrab();

    expect(picked).toBe("none");
    expect(pop.posts).toHaveLength(0);
    expect(testCtx.browserStub.storage.local.remove).toHaveBeenCalledWith("contextGrabStash");
  });

  it("keeps the stash when storage reads fail", async () => {
    const { pickupStashedGrab } = await makeComposable();
    testCtx.browserStub.storage.local.get.mockRejectedValue(new Error("storage broken"));

    const picked = await pickupStashedGrab();

    expect(picked).toBe("none");
    expect(testCtx.browserStub.storage.local.remove).not.toHaveBeenCalled();
  });
});

describe("auto reverse search", () => {
  it("runs for image posts when autoSearchSimilar is on", async () => {
    const { pop, pickupStashedGrab, deps } = await makeComposable();
    cfg.value.autoSearchSimilar = true;
    const stash = { grabbedAt: Date.now(), targetUrl: "", scrapeResults: stashedScrapeResults };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    await pickupStashedGrab();

    expect(pop.posts).toHaveLength(1);
    expect(deps.findSimilar).toHaveBeenCalledTimes(1);
  });

  it("skips video posts (the exact-match search would download the whole media on mere selection)", async () => {
    const { pop, pickupStashedGrab, deps } = await makeComposable();
    cfg.value.autoSearchSimilar = true;
    const videoScrapeResults = {
      results: [{ engine: "twitter", description: "", posts: [{ ...scrapedPost, contentType: "video" }] }],
    };
    const stash = { grabbedAt: Date.now(), targetUrl: "", scrapeResults: videoScrapeResults };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    await pickupStashedGrab();

    expect(pop.posts).toHaveLength(1);
    expect(deps.findSimilar).not.toHaveBeenCalled();
  });
});

describe("grab pipeline gate", () => {
  it("raises grabPipelineRunning during the pipeline and clears it after", async () => {
    const { pop, pickupStashedGrab, deps } = await makeComposable();
    const stash = { grabbedAt: Date.now(), targetUrl: "", scrapeResults: stashedScrapeResults };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });
    // Observed from inside the gated section (the info probe): uploads and
    // manual searches are locked out while urls may still change, and the
    // gate is cleared by the time populatePosts returns (the final
    // findSimilar call correctly runs after it).
    const runningDuringPipeline: boolean[] = [];
    deps.fetchPostsInfo.mockImplementation(async () => {
      runningDuringPipeline.push(pop.grabPipelineRunning);
    });
    cfg.value.fetchPostInfo = true;

    await pickupStashedGrab();

    expect(runningDuringPipeline).toEqual([true]);
    expect(pop.grabPipelineRunning).toBe(false);
  });

  it("clears the gate even when the pipeline throws", async () => {
    const { pop, pickupStashedGrab, deps } = await makeComposable();
    // Run the probe stage so its rejection crosses the gate.
    cfg.value.fetchPostInfo = true;
    deps.fetchPostsInfo.mockRejectedValue(new Error("probe broken"));
    const stash = { grabbedAt: Date.now(), targetUrl: "", scrapeResults: stashedScrapeResults };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    await expect(pickupStashedGrab()).rejects.toThrow("probe broken");
    expect(pop.grabPipelineRunning).toBe(false);
  });
});

describe("grabPost (tab grab, regression guard)", () => {
  it("still populates the popup from the active tabs when no stash exists", async () => {
    const { pop, grabPost } = await makeComposable();
    testCtx.browserStub.tabs.query.mockResolvedValue([{ id: 1, highlighted: true }]);
    testCtx.browserStub.tabs.sendMessage.mockResolvedValue(stashedScrapeResults);

    await grabPost();

    expect(pop.posts).toHaveLength(1);
    expect(pop.posts[0].name).toBe("[twitter] Post 1");
    expect(testCtx.browserStub.tabs.sendMessage).toHaveBeenCalledWith(1, expect.objectContaining({ name: "grab_post" }));
  });

  it("records the grab identity (source tabs + urls + window) for the restore guard", async () => {
    const { pop, grabPost } = await makeComposable();
    testCtx.browserStub.tabs.query.mockResolvedValue([
      { id: 1, windowId: 3, url: "https://x.com/1", highlighted: true },
      { id: 2, windowId: 3, url: "https://x.com/2", highlighted: true },
    ]);
    // Only the first tab answers; the merge path reuses the response's result
    // objects by reference, so two same-engine answers would double the posts
    // on the shared fixture. The second tab failing exercises the skip path.
    testCtx.browserStub.tabs.sendMessage
      .mockResolvedValueOnce(stashedScrapeResults)
      .mockRejectedValueOnce(new Error("no content script"));

    await grabPost();

    expect(pop.posts).toHaveLength(1);
    expect(pop.grab).toEqual({
      windowId: 3,
      sourceTabs: [
        { id: 1, url: "https://x.com/1" },
        { id: 2, url: "https://x.com/2" },
      ],
      contentHash: grabContentHash(stashedScrapeResults),
    });
  });

  it("still grabs when the tab objects carry no url (identity just weakens)", async () => {
    const { pop, grabPost } = await makeComposable();
    testCtx.browserStub.tabs.query.mockResolvedValue([{ id: 1, windowId: 3, highlighted: true }]);
    testCtx.browserStub.tabs.sendMessage.mockResolvedValue(stashedScrapeResults);

    await grabPost();

    expect(pop.posts).toHaveLength(1);
    expect(pop.grab).toEqual({
      windowId: 3,
      sourceTabs: [{ id: 1, url: undefined }],
      contentHash: grabContentHash(stashedScrapeResults),
    });
  });
});

describe("stash grab identity", () => {
  it("adopts the background-recorded identity from the stash", async () => {
    const { pop, pickupStashedGrab } = await makeComposable();
    const stash = {
      grabbedAt: Date.now(),
      targetUrl: "https://x.com/status/123",
      grab: { windowId: 7, sourceTabs: [{ id: 9, url: "https://x.com/status/123" }] },
      scrapeResults: stashedScrapeResults,
    };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    await pickupStashedGrab();

    expect(pop.grab).toEqual({ windowId: 7, sourceTabs: [{ id: 9, url: "https://x.com/status/123" }] });
  });

  it("tolerates a malformed stash identity (the grab just is not restorable)", async () => {
    const { pop, pickupStashedGrab } = await makeComposable();
    const stash = {
      grabbedAt: Date.now(),
      targetUrl: "https://x.com/status/123",
      grab: { sourceTabs: "garbage" },
      scrapeResults: stashedScrapeResults,
    };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    await pickupStashedGrab();

    expect(pop.posts).toHaveLength(1);
    expect(pop.grab).toBeUndefined();
  });
});

describe("watchStashedGrabs (panel live pickup)", () => {
  const stashListener = () =>
    testCtx.browserStub.storage.onChanged.addListener.mock.calls.at(-1)![0] as (
      changes: Record<string, { newValue?: unknown }>,
      area: string,
    ) => void;

  /** Lets the queued pickup(s) of a fired change run to completion. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  const fireStashWrite = (stash: unknown, area = "local") =>
    stashListener()({ contextGrabStash: { newValue: stash } }, area);

  it("populates the store when a stash write lands", async () => {
    const { pop, watchStashedGrabs } = await makeComposable();
    watchStashedGrabs();
    const stash = { grabbedAt: Date.now(), targetUrl: "", scrapeResults: stashedScrapeResults };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    fireStashWrite(stash);
    await settle();

    expect(pop.posts).toHaveLength(1);
    expect(pop.posts[0].name).toBe("[twitter] Post 1");
    expect(pop.selectedPostId).toBe(pop.posts[0].id);
    expect(testCtx.browserStub.storage.local.remove).toHaveBeenCalledWith("contextGrabStash");
  });

  it("surfaces a failure stash as the banner instead of posts", async () => {
    const { pop, watchStashedGrabs } = await makeComposable();
    watchStashedGrabs();
    const stash = { grabbedAt: Date.now(), targetUrl: "", error: "No post found under the right-clicked element." };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    fireStashWrite(stash);
    await settle();

    expect(pop.contextGrabError).toBe("No post found under the right-clicked element.");
    expect(pop.posts).toHaveLength(0);
    expect(testCtx.browserStub.storage.local.remove).toHaveBeenCalledWith("contextGrabStash");
  });

  it("ignores removals, other areas and other keys", async () => {
    const { pop, watchStashedGrabs } = await makeComposable();
    watchStashedGrabs();

    // A removal is this surface's own consumption echo - never re-pickup.
    fireStashWrite(undefined);
    // The stash lives in storage.local only.
    fireStashWrite({ grabbedAt: Date.now(), targetUrl: "" }, "session");
    // Keys other than the stash never trigger a pickup.
    stashListener()({ someOtherKey: { newValue: 1 } }, "local");
    await settle();

    expect(testCtx.browserStub.storage.local.get).not.toHaveBeenCalled();
    expect(pop.posts).toHaveLength(0);
  });

  it("does not delete a grab that arrived while a pickup was running (consumes exactly what was read)", async () => {
    const { pop, watchStashedGrabs } = await makeComposable();
    watchStashedGrabs();
    const older = { grabbedAt: Date.now() - 2000, targetUrl: "", scrapeResults: stashedScrapeResults };
    const fresh = { grabbedAt: Date.now(), targetUrl: "", scrapeResults: stashedScrapeResults };
    // The pickup reads the older stash; by the time its cleanup runs, the
    // background has replaced the slot with a fresh grab (fired the watcher,
    // queued behind this pickup). The cleanup must leave the fresh stash in
    // place for the next pickup.
    testCtx.browserStub.storage.local.get
      .mockResolvedValueOnce({ contextGrabStash: older })
      .mockResolvedValue({ contextGrabStash: fresh });

    fireStashWrite(older);
    await settle();

    expect(pop.posts).toHaveLength(1);
    expect(testCtx.browserStub.storage.local.remove).not.toHaveBeenCalled();

    // The queued pickup for the fresh grab consumes it normally.
    fireStashWrite(fresh);
    await settle();

    expect(testCtx.browserStub.storage.local.remove).toHaveBeenCalledWith("contextGrabStash");
    expect(pop.posts).toHaveLength(1);
  });

  it("runs overlapping grabs' pickups one at a time", async () => {
    const { pop, watchStashedGrabs, deps } = await makeComposable();
    watchStashedGrabs();
    cfg.value.fetchPostInfo = true;
    let stored: unknown = undefined;
    testCtx.browserStub.storage.local.get.mockImplementation(async () => ({ contextGrabStash: stored }));
    let releasePipeline!: () => void;
    const pipelineGate = new Promise<void>((resolve) => (releasePipeline = resolve));
    deps.fetchPostsInfo.mockImplementation(async () => {
      await pipelineGate;
    });

    const first = { grabbedAt: Date.now(), targetUrl: "", scrapeResults: stashedScrapeResults };
    stored = first;
    fireStashWrite(first);
    await settle();
    expect(deps.fetchPostsInfo).toHaveBeenCalledTimes(1);

    // A second grab lands while the first pickup's pipeline is still running:
    // its pickup must queue, not interleave store mutations.
    const second = { grabbedAt: Date.now() + 1, targetUrl: "", scrapeResults: stashedScrapeResults };
    stored = second;
    fireStashWrite(second);
    await settle();
    expect(deps.fetchPostsInfo).toHaveBeenCalledTimes(1);

    releasePipeline();
    await settle();
    await settle();
    expect(deps.fetchPostsInfo).toHaveBeenCalledTimes(2);
    expect(pop.posts).toHaveLength(1);
    expect(testCtx.browserStub.storage.local.remove).toHaveBeenCalledWith("contextGrabStash");
  });

  it("persists edits made while the grab pipeline is still running (early arming)", async () => {
    const { pop, pickupStashedGrab, deps } = await makeComposable();
    cfg.value.fetchPostInfo = true;
    const stash = { grabbedAt: Date.now(), targetUrl: "", scrapeResults: stashedScrapeResults };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });
    let releasePipeline!: () => void;
    const pipelineGate = new Promise<void>((resolve) => (releasePipeline = resolve));
    deps.fetchPostsInfo.mockImplementation(async () => {
      await pipelineGate;
    });

    // Posts are visible while the pipeline is parked on the gate - the user
    // can edit right now, and this is exactly when edits used to be lost to
    // the unarmed writer.
    const pending = pickupStashedGrab();
    await settle();
    pop.posts[0].tags.push({ names: ["added-tag"] } as any);

    // The unfocus flush must carry the mid-pipeline edit into the session.
    await flushPopupState();
    const written = testCtx.browserStub.storage.session.set.mock.calls.at(-1)![0] as Record<string, any>;
    expect(written[POPUP_SESSION_STATE_KEY].posts[0].tags).toEqual([{ names: ["added-tag"] }]);

    releasePipeline();
    await pending;
  });
});

describe("same-context re-grab (reopen, not replace)", () => {
  const identity = { windowId: 7, sourceTabs: [{ id: 9, url: "https://x.com/status/123" }] };

  /** A persisted session whose grab identity the stash is compared against. */
  const sessionState = (grab: unknown) => ({
    version: 1,
    grab,
    selectedPostId: "post-1",
    posts: [{ id: "post-1", tags: [{ names: ["added-tag"] }] }],
  });

  it("drops a same-context stash so the popup falls through to the session restore", async () => {
    const { pop, pickupStashedGrab } = await makeComposable();
    const stash = { grabbedAt: Date.now(), targetUrl: "", grab: identity, scrapeResults: stashedScrapeResults };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });
    testCtx.browserStub.storage.session.get.mockResolvedValue({
      popupSessionState: sessionState(identity),
    });

    const picked = await pickupStashedGrab();

    // The stash is consumed but NOT materialized: the caller's restore brings
    // the session (with the user's tag edits) back instead.
    expect(picked).toBe("none");
    expect(testCtx.browserStub.storage.local.remove).toHaveBeenCalledWith("contextGrabStash");
    expect(pop.posts).toHaveLength(0);
  });

  it("no-ops a same-context stash against the live panel session", async () => {
    const { pop, pickupStashedGrab } = await makeComposable();
    pop.posts.push({ id: "keep-me", name: "edited post", tags: [] } as any);
    pop.grab = identity;
    const stash = { grabbedAt: Date.now(), targetUrl: "", grab: identity, scrapeResults: stashedScrapeResults };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    const picked = await pickupStashedGrab();

    expect(picked).toBe("none");
    expect(pop.posts).toHaveLength(1);
    expect(pop.posts[0].name).toBe("edited post");
    expect(testCtx.browserStub.storage.local.remove).toHaveBeenCalledWith("contextGrabStash");
  });

  it("replaces the session when ANOTHER element of the same page was grabbed (content hash differs)", async () => {
    const { pop, pickupStashedGrab } = await makeComposable();
    pop.posts.push({ id: "old", tags: [] } as any);
    pop.grab = { ...identity, contentHash: grabContentHash(stashedScrapeResults) };
    const stash = {
      grabbedAt: Date.now(),
      targetUrl: "",
      // Same tab + url, but the right-click hit a different media element:
      // the scrape's identity urls differ.
      grab: { ...identity, contentHash: "https://pbs.twimg.com/media/other.jpg" },
      scrapeResults: stashedScrapeResults,
    };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    const picked = await pickupStashedGrab();

    expect(picked).toBe("picked");
    expect(pop.posts).toHaveLength(1);
    expect(pop.posts[0].name).toBe("[twitter] Post 1");
    // The session now carries the new grab's identity, hash included.
    expect(pop.grab?.contentHash).toBe("https://pbs.twimg.com/media/other.jpg");
  });

  it("drops a same-ELEMENT re-grab on the same page (content hash matches)", async () => {
    const { pop, pickupStashedGrab } = await makeComposable();
    pop.posts.push({ id: "keep-me", name: "edited post", tags: [] } as any);
    pop.grab = { ...identity, contentHash: grabContentHash(stashedScrapeResults) };
    const stash = {
      grabbedAt: Date.now(),
      targetUrl: "",
      grab: { ...identity, contentHash: grabContentHash(stashedScrapeResults) },
      scrapeResults: stashedScrapeResults,
    };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    const picked = await pickupStashedGrab();

    expect(picked).toBe("none");
    expect(pop.posts).toHaveLength(1);
    expect(pop.posts[0].name).toBe("edited post");
    expect(testCtx.browserStub.storage.local.remove).toHaveBeenCalledWith("contextGrabStash");
  });

  it("replaces everything when the stash targets another url (same tab)", async () => {
    const { pop, pickupStashedGrab } = await makeComposable();
    pop.posts.push({ id: "old", tags: [] } as any);
    pop.grab = { windowId: 7, sourceTabs: [{ id: 9, url: "https://x.com/old" }] };
    const stash = {
      grabbedAt: Date.now(),
      targetUrl: "",
      grab: { windowId: 7, sourceTabs: [{ id: 9, url: "https://x.com/new" }] },
      scrapeResults: stashedScrapeResults,
    };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    const picked = await pickupStashedGrab();

    expect(picked).toBe("picked");
    expect(pop.posts).toHaveLength(1);
    expect(pop.posts[0].name).toBe("[twitter] Post 1");
  });

  it("does not degrade the session when a same-context right-click found nothing", async () => {
    const { pop, pickupStashedGrab } = await makeComposable();
    pop.posts.push({ id: "keep-me", tags: [] } as any);
    pop.grab = identity;
    const stash = {
      grabbedAt: Date.now(),
      targetUrl: "",
      grab: identity,
      error: "No post found under the right-clicked element.",
    };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    const picked = await pickupStashedGrab();

    expect(picked).toBe("none");
    expect(pop.contextGrabError).toBeUndefined();
    expect(pop.posts).toHaveLength(1);
    expect(testCtx.browserStub.storage.local.remove).toHaveBeenCalledWith("contextGrabStash");
  });

  it("still picks a stash when there is no session to reopen (first grab)", async () => {
    const { pop, pickupStashedGrab } = await makeComposable();
    const stash = { grabbedAt: Date.now(), targetUrl: "", grab: identity, scrapeResults: stashedScrapeResults };
    testCtx.browserStub.storage.local.get.mockResolvedValue({ contextGrabStash: stash });

    const picked = await pickupStashedGrab();

    expect(picked).toBe("picked");
    expect(pop.posts).toHaveLength(1);
  });
});
