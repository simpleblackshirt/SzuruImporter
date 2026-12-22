import { beforeEach, describe, expect, it, vi } from "vitest";

const testCtx = vi.hoisted(() => {
  const sessionData = new Map<string, unknown>();
  const browserStub = {
    tabs: {
      onUpdated: { addListener: vi.fn() },
      onRemoved: { addListener: vi.fn() },
    },
    storage: {
      session: {
        get: vi.fn(async (key: string) => ({ [key]: sessionData.get(key) })),
        set: vi.fn(async (values: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(values)) sessionData.set(k, v);
        }),
        remove: vi.fn(async (key: string) => {
          sessionData.delete(key);
        }),
      },
    },
    sessionData,
  };
  return { browserStub };
});

// unplugin-auto-import turns the global `browser` into an import of webextension-polyfill,
// which throws outside of a real extension environment.
vi.mock("webextension-polyfill", () => testCtx.browserStub);

import { POPUP_SESSION_STATE_KEY } from "~/models";

function makeStoredState(tabIds: number[]) {
  return {
    version: 1,
    grab: { windowId: 3, sourceTabs: tabIds.map((id) => ({ id, url: `https://x.com/${id}` })) },
    posts: [{ id: "post-1" }],
  };
}

/** Imports the module fresh and returns the registered listeners. */
async function initListeners() {
  vi.resetModules();
  await import("./sessionState");
  const onUpdated = testCtx.browserStub.tabs.onUpdated.addListener.mock.calls.at(-1)![0] as (
    tabId: number,
    changeInfo: any,
  ) => void;
  const onRemoved = testCtx.browserStub.tabs.onRemoved.addListener.mock.calls.at(-1)![0] as (tabId: number) => void;
  return { onUpdated, onRemoved };
}

beforeEach(() => {
  vi.clearAllMocks();
  testCtx.browserStub.sessionData.clear();
});

describe("navigation invalidation", () => {
  it("clears the state when a source tab's url changes", async () => {
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, makeStoredState([5, 7]));
    const { onUpdated } = await initListeners();

    onUpdated(7, { url: "https://x.com/7#other" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(testCtx.browserStub.storage.session.remove).toHaveBeenCalledWith(POPUP_SESSION_STATE_KEY);
    expect(testCtx.browserStub.sessionData.has(POPUP_SESSION_STATE_KEY)).toBe(false);
  });

  it("keeps the state for url changes on unrelated tabs", async () => {
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, makeStoredState([5]));
    const { onUpdated } = await initListeners();

    onUpdated(42, { url: "https://example.com/" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(testCtx.browserStub.storage.session.remove).not.toHaveBeenCalled();
    expect(testCtx.browserStub.sessionData.has(POPUP_SESSION_STATE_KEY)).toBe(true);
  });

  it("keeps the state for load events without a url change (reload, bfcache)", async () => {
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, makeStoredState([5]));
    const { onUpdated } = await initListeners();

    onUpdated(5, { status: "loading" });
    onUpdated(5, { status: "complete" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(testCtx.browserStub.storage.session.remove).not.toHaveBeenCalled();
  });

  it("clears the state when a source tab is closed", async () => {
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, makeStoredState([5]));
    const { onRemoved } = await initListeners();

    onRemoved(5);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(testCtx.browserStub.storage.session.remove).toHaveBeenCalledWith(POPUP_SESSION_STATE_KEY);
  });

  it("keeps the state when an unrelated tab is closed", async () => {
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, makeStoredState([5]));
    const { onRemoved } = await initListeners();

    onRemoved(9);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(testCtx.browserStub.storage.session.remove).not.toHaveBeenCalled();
  });

  it("tolerates a missing or malformed stored state", async () => {
    const { onUpdated, onRemoved } = await initListeners();

    onUpdated(5, { url: "https://x.com/5" });
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, { garbage: true });
    onUpdated(5, { url: "https://x.com/5" });
    testCtx.browserStub.sessionData.set(POPUP_SESSION_STATE_KEY, makeStoredState([5]));
    testCtx.browserStub.storage.session.get.mockRejectedValueOnce(new Error("storage broken"));
    onUpdated(5, { url: "https://x.com/5" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // No unhandled rejections, no crash; the last clear attempt failed silently.
    expect(testCtx.browserStub.sessionData.has(POPUP_SESSION_STATE_KEY)).toBe(true);
    expect(onRemoved).toBeDefined();
  });
});
