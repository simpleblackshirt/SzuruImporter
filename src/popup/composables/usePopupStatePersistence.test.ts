import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

const testCtx = vi.hoisted(() => {
  const sessionListeners: Array<(changes: any, area: string) => void> = [];
  const sessionData = new Map<string, unknown>();
  const teardownListeners: Array<{ target: any; type: string; fn: any }> = [];
  const browserStub = {
    tabs: {
      query: vi.fn().mockResolvedValue([]),
    },
    storage: {
      local: {
        get: vi.fn().mockResolvedValue({}),
        set: vi.fn().mockResolvedValue(undefined),
        remove: vi.fn().mockResolvedValue(undefined),
      },
      session: {
        get: vi.fn(async (key: string) => ({ [key]: sessionData.get(key) })),
        set: vi.fn(async (values: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(values)) sessionData.set(k, v);
        }),
        remove: vi.fn(async (key: string) => {
          sessionData.delete(key);
        }),
      },
      onChanged: {
        addListener: vi.fn((fn: any) => sessionListeners.push(fn)),
        removeListener: vi.fn((fn: any) => {
          const i = sessionListeners.indexOf(fn);
          if (i >= 0) sessionListeners.splice(i, 1);
        }),
      },
    },
    sessionListeners,
    sessionData,
    teardownListeners,
    emitSessionChange(key: string, newValue: unknown) {
      for (const fn of [...sessionListeners]) fn({ [key]: { newValue } }, "session");
    },
  };
  return { browserStub, teardownListeners };
});

// unplugin-auto-import turns the global `browser` into an import of webextension-polyfill,
// which throws outside of a real extension environment.
vi.mock("webextension-polyfill", () => testCtx.browserStub);

// The composable registers teardown listeners on the persistent window /
// document, but every test builds a fresh module (fresh armed flag). Without
// a purge, dispatching blur in test N would also fire tests 1..N-1 writers -
// each still armed inside its own closure. Record and remove between tests.
const realWindowAdd = window.addEventListener.bind(window);
const realDocumentAdd = document.addEventListener.bind(document);
window.addEventListener = ((type: string, fn: any, options?: any) => {
  if (type === "blur" || type === "pagehide") testCtx.teardownListeners.push({ target: window, type, fn });
  return realWindowAdd(type, fn, options);
}) as any;
document.addEventListener = ((type: string, fn: any, options?: any) => {
  if (type === "visibilitychange") testCtx.teardownListeners.push({ target: document, type, fn });
  return realDocumentAdd(type, fn, options);
}) as any;

import { POPUP_SESSION_STATE_KEY } from "~/models";
import { usePopupStore } from "~/stores";

// The composable keeps module-level writer state (armed / lastSerialized) on
// purpose - it is per-extension-page. Fresh module per test mirrors a fresh
// popup open.
async function freshModule() {
  vi.resetModules();
  return import("./usePopupStatePersistence");
}

function makeStoredState(overrides: Record<string, unknown> = {}): any {
  return {
    version: 1,
    grab: { windowId: 3, sourceTabs: [{ id: 5, url: "https://x.com/1" }] },
    selectedPostId: "post-1",
    contextGrabError: undefined,
    posts: [
      {
        id: "post-1",
        name: "[twitter] Post 1",
        tags: [],
        pools: [],
        notes: [],
        contentUrl: "https://pbs.twimg.com/media/abc.jpg",
        pageUrl: "https://x.com/1",
        contentType: "image",
        rating: "safe",
        source: "",
        uploadMode: "url",
        instanceSpecificData: {},
      },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  testCtx.browserStub.sessionData.clear();
  testCtx.browserStub.sessionListeners.length = 0;
  testCtx.browserStub.tabs.query.mockResolvedValue([]);
  // Detach the previous test module's teardown listeners (see the patch note
  // above the imports).
  for (const { target, type, fn } of testCtx.teardownListeners.splice(0)) {
    target.removeEventListener(type, fn);
  }
});

describe("restorePopupState", () => {
  it("restores posts, selection, grab and banner when the active tab matches", async () => {
    const { restorePopupState } = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    const stored = makeStoredState();
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, stored);
    testCtx.browserStub.tabs.query.mockResolvedValue([{ id: 5, windowId: 3, url: "https://x.com/1" }]);
    // Simulate a reverse search that was mid-flight when the popup died.
    pop.isSearchingForSimilarPosts = 3;

    expect(await restorePopupState()).toBe(true);

    expect(pop.posts).toHaveLength(1);
    expect(pop.posts[0].name).toBe("[twitter] Post 1");
    expect(pop.selectedPostId).toBe("post-1");
    expect(pop.grab).toEqual({ windowId: 3, sourceTabs: [{ id: 5, url: "https://x.com/1" }] });
    // In-flight reverse searches died with the previous context.
    expect(pop.isSearchingForSimilarPosts).toBe(0);
  });

  it("returns false when nothing is stored (falls through to the tab grab)", async () => {
    const { restorePopupState } = await freshModule();
    setActivePinia(createPinia());

    expect(await restorePopupState()).toBe(false);
  });

  it("refuses a state whose grab has no usable identity", async () => {
    const { restorePopupState } = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, makeStoredState({ grab: undefined }));

    expect(await restorePopupState()).toBe(false);
    expect(pop.posts).toHaveLength(0);
  });

  it("refuses when the active tab is not a source tab (grabbed elsewhere)", async () => {
    const { restorePopupState } = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, makeStoredState());
    testCtx.browserStub.tabs.query.mockResolvedValue([{ id: 99, windowId: 3, url: "https://x.com/1" }]);

    expect(await restorePopupState()).toBe(false);
    expect(pop.posts).toHaveLength(0);
  });

  it("refuses when the source tab navigated (url changed)", async () => {
    const { restorePopupState } = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, makeStoredState());
    testCtx.browserStub.tabs.query.mockResolvedValue([{ id: 5, windowId: 3, url: "https://x.com/other" }]);

    expect(await restorePopupState()).toBe(false);
    expect(pop.posts).toHaveLength(0);
  });

  it("refuses when the tab moved to another window", async () => {
    const { restorePopupState } = await freshModule();
    setActivePinia(createPinia());
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, makeStoredState());
    testCtx.browserStub.tabs.query.mockResolvedValue([{ id: 5, windowId: 77, url: "https://x.com/1" }]);

    expect(await restorePopupState()).toBe(false);
  });

  it("skips the url check when either url is unknown (permission edge)", async () => {
    const { restorePopupState } = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    const stored = makeStoredState();
    stored.grab.sourceTabs[0].url = undefined;
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, stored);
    testCtx.browserStub.tabs.query.mockResolvedValue([{ id: 5, windowId: 3, url: undefined }]);

    expect(await restorePopupState()).toBe(true);
    expect(pop.posts).toHaveLength(1);
  });

  it("tolerates storage failures (fresh grab path)", async () => {
    const { restorePopupState } = await freshModule();
    setActivePinia(createPinia());
    testCtx.browserStub.sessionData.clear();
    testCtx.browserStub.storage.session.get.mockRejectedValueOnce(new Error("session storage broken"));

    expect(await restorePopupState()).toBe(false);
    expect(usePopupStore().contextGrabError).toContain("Reading the persisted grab session failed");
  });

  it("stays silent when nothing is stored (the normal first open)", async () => {
    const { restorePopupState } = await freshModule();
    setActivePinia(createPinia());

    expect(await restorePopupState()).toBe(false);
    expect(usePopupStore().contextGrabError).toBeUndefined();
  });

  it("surfaces the staleness reason on the banner when the source tab navigated", async () => {
    const { restorePopupState } = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, makeStoredState());
    testCtx.browserStub.tabs.query.mockResolvedValue([{ id: 5, windowId: 3, url: "https://x.com/other" }]);

    expect(await restorePopupState()).toBe(false);
    expect(pop.contextGrabError).toContain("went stale");
    expect(pop.contextGrabError).toContain("navigated to another url");
  });

  it("surfaces the staleness reason when the active tab is not a source tab", async () => {
    const { restorePopupState } = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, makeStoredState());
    testCtx.browserStub.tabs.query.mockResolvedValue([{ id: 99, windowId: 3, url: "https://x.com/1" }]);

    expect(await restorePopupState()).toBe(false);
    expect(pop.contextGrabError).toContain("not one of the grabbed tabs");
  });

  it("surfaces a banner when the stored identity is unusable", async () => {
    const { restorePopupState } = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, makeStoredState({ grab: undefined }));

    expect(await restorePopupState()).toBe(false);
    expect(pop.contextGrabError).toContain("unusable");
  });
});

describe("usePopupStatePersistence writer", () => {
  it("does not write before arming (the opening chain reads first)", async () => {
    const { usePopupStatePersistence } = await freshModule();
    vi.useFakeTimers();
    try {
      setActivePinia(createPinia());
      const pop = usePopupStore();
      usePopupStatePersistence();
      pop.posts.push(makeStoredState().posts[0] as any);

      await vi.advanceTimersByTimeAsync(1000);

      expect(testCtx.browserStub.storage.session.set).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("persists store mutations after arming", async () => {
    const { armPopupStatePersistence, usePopupStatePersistence } = await freshModule();
    vi.useFakeTimers();
    try {
      setActivePinia(createPinia());
      const pop = usePopupStore();
      usePopupStatePersistence();
      armPopupStatePersistence();

      pop.posts.push(makeStoredState().posts[0] as any);
      pop.selectedPostId = "post-1";
      await vi.advanceTimersByTimeAsync(400);

      expect(testCtx.browserStub.storage.session.set).toHaveBeenCalledTimes(1);
      const written = testCtx.browserStub.storage.session.set.mock.calls[0][0] as Record<string, any>;
      expect(written[POPUP_SESSION_STATE_KEY].version).toBe(1);
      expect(written[POPUP_SESSION_STATE_KEY].posts).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("writes at mutation time - no debounce window a teardown could lose edits in", async () => {
    const mod = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    mod.usePopupStatePersistence();
    mod.armPopupStatePersistence();

    pop.posts.push(makeStoredState().posts[0] as any);
    // No timers, no teardown intent: the mutation itself must have written.
    // This is the regression guard for the debounced writer, where a popup
    // closing inside the debounce window dropped the edits entirely.
    await Promise.resolve();
    await Promise.resolve();

    expect(testCtx.browserStub.storage.session.set).toHaveBeenCalledTimes(1);
    const written = testCtx.browserStub.storage.session.set.mock.calls[0][0] as Record<string, any>;
    expect(written[POPUP_SESSION_STATE_KEY].posts).toHaveLength(1);
  });

  it("persists NESTED mutations (the user's tag adds) - deep watch on the store", async () => {
    const mod = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    mod.usePopupStatePersistence();
    mod.armPopupStatePersistence();

    // Posts in, persisted (first write).
    const post = makeStoredState().posts[0] as any;
    post.tags = [];
    pop.posts.push(post);
    await Promise.resolve();
    await Promise.resolve();
    expect(testCtx.browserStub.storage.session.set).toHaveBeenCalledTimes(1);

    // The user's edit: a tag pushed into a post's tags array - a nested
    // mutation on a class instance inside the store. If the deep watch
    // misses this, the session silently stays tag-less (the reported bug).
    pop.posts[0].tags.push({ names: ["added-tag"] });
    await Promise.resolve();
    await Promise.resolve();

    expect(testCtx.browserStub.storage.session.set).toHaveBeenCalledTimes(2);
    const written = testCtx.browserStub.storage.session.set.mock.calls[1][0] as Record<string, any>;
    expect(written[POPUP_SESSION_STATE_KEY].posts[0].tags).toEqual([{ names: ["added-tag"] }]);
  });

  it("clears the key when the store empties", async () => {
    const { armPopupStatePersistence, usePopupStatePersistence } = await freshModule();
    vi.useFakeTimers();
    try {
      setActivePinia(createPinia());
      const pop = usePopupStore();
      usePopupStatePersistence();
      armPopupStatePersistence();

      pop.posts.push(makeStoredState().posts[0] as any);
      await vi.advanceTimersByTimeAsync(400);
      pop.posts.splice(0);
      await vi.advanceTimersByTimeAsync(400);

      expect(testCtx.browserStub.storage.session.remove).toHaveBeenCalledWith(POPUP_SESSION_STATE_KEY);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("usePopupStatePersistence multi-surface sync", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("adopts another surface's write into the local store", async () => {
    const { usePopupStatePersistence } = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    usePopupStatePersistence();
    expect(testCtx.browserStub.storage.onChanged.addListener).toHaveBeenCalledTimes(1);

    const stored = makeStoredState({ selectedPostId: "post-1" });
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, stored);
    testCtx.browserStub.emitSessionChange(POPUP_SESSION_STATE_KEY, { ...stored, writerId: "other-surface" });
    await settle();

    expect(pop.posts).toHaveLength(1);
    expect(pop.posts[0].name).toBe("[twitter] Post 1");
    expect(pop.selectedPostId).toBe("post-1");
  });

  it("ignores other storage areas and other keys", async () => {
    const { usePopupStatePersistence } = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    usePopupStatePersistence();

    for (const fn of [...testCtx.browserStub.sessionListeners]) fn({ someKey: { newValue: 1 } }, "local");
    await settle();

    expect(pop.posts).toHaveLength(0);
  });

  it("mirrors remote clears (navigation invalidation from the background)", async () => {
    const { usePopupStatePersistence } = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    pop.posts.push(makeStoredState().posts[0] as any);
    usePopupStatePersistence();

    testCtx.browserStub.emitSessionChange(POPUP_SESSION_STATE_KEY, undefined);
    await settle();

    expect(pop.posts).toHaveLength(0);
    expect(pop.selectedPostId).toBeUndefined();
    expect(pop.grab).toBeUndefined();
  });

  it("does not adopt its own echoes", async () => {
    const { armPopupStatePersistence, usePopupStatePersistence } = await freshModule();
    vi.useFakeTimers();
    try {
      setActivePinia(createPinia());
      const pop = usePopupStore();
      usePopupStatePersistence();
      armPopupStatePersistence();

      pop.posts.push(makeStoredState().posts[0] as any);
      pop.selectedPostId = "post-1";
      await vi.advanceTimersByTimeAsync(400);

      // Echo the written value back, as storage would after our own set:
      const written = testCtx.browserStub.sessionData.get(POPUP_SESSION_STATE_KEY);
      const postsBefore = pop.posts.slice();
      testCtx.browserStub.emitSessionChange(POPUP_SESSION_STATE_KEY, written);
      // settle() would hang under fake timers - flush with the timer queue.
      await vi.advanceTimersByTimeAsync(0);

      // The store references must be untouched (no splice from adoption).
      expect(pop.posts[0]).toBe(postsBefore[0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores its own echo even when the delivery carries mangled arrays", async () => {
    // Chromium's storage.session onChanged delivery turns nested arrays into
    // index-keyed objects. Adopting such a delivery would null the grab
    // (toGrabIdentity rejects non-array sourceTabs) and corrupt posts - the
    // writer id is the only reliable own-echo signal.
    const { armPopupStatePersistence, usePopupStatePersistence } = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    pop.grab = { windowId: 3, sourceTabs: [{ id: 5, url: "https://x.com/1" }] };
    pop.posts.push(makeStoredState().posts[0] as any);
    usePopupStatePersistence();
    armPopupStatePersistence();

    pop.posts[0].tags.push({ names: ["probe-tag"] } as any);
    await settle();
    // Our own (writerId-tagged) write, with Chromium's mangled delivery:
    const written = testCtx.browserStub.sessionData.get(POPUP_SESSION_STATE_KEY) as any;
    const mangled = {
      ...written,
      grab: {
        windowId: written.grab.windowId,
        sourceTabs: Object.fromEntries(written.grab.sourceTabs.map((tab: any, i: number) => [String(i), tab])),
      },
    };
    const grabBefore = pop.grab;
    const postsBefore = pop.posts.slice();
    testCtx.browserStub.emitSessionChange(POPUP_SESSION_STATE_KEY, mangled);
    await settle();

    expect(pop.grab).toBe(grabBefore);
    expect(pop.posts[0]).toBe(postsBefore[0]);
    expect(pop.posts[0].tags.some((tag) => tag.names[0] == "probe-tag")).toBe(true);
  });

  it("adopts a genuine remote write whose delivered shape is mangled (re-reads the key)", async () => {
    const { usePopupStatePersistence } = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    usePopupStatePersistence();

    // The stored truth is clean (get() deliveries keep arrays intact); the
    // onChanged delivery of the same write is mangled. The handler must
    // discard the delivery and adopt the re-read.
    const stored = makeStoredState({ selectedPostId: "post-1" });
    stored.grab = { windowId: 3, sourceTabs: [{ id: 5, url: "https://x.com/1" }] };
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, stored);
    const mangledDelivery = {
      ...stored,
      grab: {
        windowId: 3,
        sourceTabs: Object.fromEntries(stored.grab.sourceTabs.map((tab: any, i: number) => [String(i), tab])),
      },
      writerId: "other-surface",
    };
    testCtx.browserStub.emitSessionChange(POPUP_SESSION_STATE_KEY, mangledDelivery);
    await settle();

    expect(pop.posts).toHaveLength(1);
    expect(pop.grab).toEqual({ windowId: 3, sourceTabs: [{ id: 5, url: "https://x.com/1" }] });
    expect(pop.selectedPostId).toBe("post-1");
  });
});

describe("teardown flushes", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  async function armedWriter() {
    const mod = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    mod.usePopupStatePersistence();
    mod.armPopupStatePersistence();
    return { pop, flushPopupState: mod.flushPopupState };
  }

  it("flushPopupState writes immediately, bypassing the debounce", async () => {
    const { pop, flushPopupState } = await armedWriter();

    pop.posts.push(makeStoredState().posts[0] as any);
    await flushPopupState();

    expect(testCtx.browserStub.storage.session.set).toHaveBeenCalledTimes(1);
    const written = testCtx.browserStub.storage.session.set.mock.calls[0][0] as Record<string, any>;
    expect(written[POPUP_SESSION_STATE_KEY].posts).toHaveLength(1);
  });

  it("blur flushes edits that the debounce would lose on focus-loss teardown", async () => {
    const { pop } = await armedWriter();

    pop.posts.push(makeStoredState().posts[0] as any);
    // No timer advance: the teardown intent must flush ahead of the debounce.
    window.dispatchEvent(new Event("blur"));
    await settle();

    expect(testCtx.browserStub.storage.session.set).toHaveBeenCalledTimes(1);
  });

  it("pagehide flushes pending edits", async () => {
    const { pop } = await armedWriter();

    pop.posts.push(makeStoredState().posts[0] as any);
    window.dispatchEvent(new Event("pagehide"));
    await settle();

    expect(testCtx.browserStub.storage.session.set).toHaveBeenCalledTimes(1);
  });

  it("visibilitychange to hidden flushes pending edits", async () => {
    const { pop } = await armedWriter();
    const visibilitySpy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");

    try {
      pop.posts.push(makeStoredState().posts[0] as any);
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();

      expect(testCtx.browserStub.storage.session.set).toHaveBeenCalledTimes(1);
    } finally {
      visibilitySpy.mockRestore();
    }
  });

  it("respects the arming guard even on teardown intents", async () => {
    const mod = await freshModule();
    setActivePinia(createPinia());
    const pop = usePopupStore();
    mod.usePopupStatePersistence();

    pop.posts.push(makeStoredState().posts[0] as any);
    window.dispatchEvent(new Event("blur"));
    await settle();

    expect(testCtx.browserStub.storage.session.set).not.toHaveBeenCalled();
  });
});
