import { beforeEach, describe, expect, it, vi } from "vitest";

const testCtx = vi.hoisted(() => {
  const sidePanel = { setOptions: vi.fn().mockResolvedValue(undefined) };
  const sidebarAction = { setPanel: vi.fn().mockResolvedValue(undefined) };
  const browserStub: any = {
    runtime: {
      getURL: (path: string) => `moz-extension://test-uuid/${path.replace(/^\//, "")}`,
      onConnect: { addListener: vi.fn() },
    },
    // Chromium-shaped by default; tests swap these.
    sidePanel,
    sidebarAction: undefined as any,
  };
  return { browserStub, sidePanel, sidebarAction };
});

// unplugin-auto-import turns the global `browser` into an import of webextension-polyfill,
// which throws outside of a real extension environment.
vi.mock("webextension-polyfill", () => testCtx.browserStub);

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function init() {
  vi.resetModules();
  await import("./panel");
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  testCtx.browserStub.sidePanel = testCtx.sidePanel;
  testCtx.browserStub.sidebarAction = undefined;
});

describe("panel surface configuration", () => {
  it("points Chromium's global side panel at the marked popup entry", async () => {
    await init();

    expect(testCtx.sidePanel.setOptions).toHaveBeenCalledTimes(1);
    const [options] = testCtx.sidePanel.setOptions.mock.calls[0];
    expect(options.path).toBe("dist/popup/index.html?surface=panel");
    expect(options.path).toContain("surface=panel");
  });

  it("falls back to sidebarAction where the sidePanel API is absent (Firefox)", async () => {
    testCtx.browserStub.sidePanel = undefined;
    testCtx.browserStub.sidebarAction = testCtx.sidebarAction;

    await init();

    expect(testCtx.sidebarAction.setPanel).toHaveBeenCalledTimes(1);
    const [options] = testCtx.sidebarAction.setPanel.mock.calls[0];
    expect(options.panel).toBe("dist/popup/index.html?surface=panel");
  });

  it("does nothing where the platform has neither API (Android)", async () => {
    testCtx.browserStub.sidePanel = undefined;
    testCtx.browserStub.sidebarAction = undefined;

    await expect(init()).resolves.toBeUndefined();
    expect(testCtx.sidePanel.setOptions).not.toHaveBeenCalled();
    expect(testCtx.sidebarAction.setPanel).not.toHaveBeenCalled();
  });

  it("swallows configuration failures (manifest default_path stays the fallback)", async () => {
    testCtx.sidePanel.setOptions.mockRejectedValue(new Error("no panel for you"));

    await expect(init()).resolves.toBeUndefined();
  });
});

describe("panel presence ports", () => {
  /** The latest module instance's onConnect listener. */
  const connectListener = () =>
    testCtx.browserStub.runtime.onConnect.addListener.mock.calls.at(-1)![0] as (port: any) => void;

  const makePort = (name: string) => ({ name, onDisconnect: { addListener: vi.fn() } });

  const drop = (port: ReturnType<typeof makePort>) => port.onDisconnect.addListener.mock.calls[0][0]();

  async function initModule() {
    vi.resetModules();
    const mod = await import("./panel");
    await flush();
    return mod;
  }

  it("tracks a panel port by the window in its name", async () => {
    const { isPanelOpenIn } = await initModule();

    connectListener()(makePort("szuru-panel:7"));

    expect(isPanelOpenIn(7)).toBe(true);
    expect(isPanelOpenIn(8)).toBe(false);
    expect(isPanelOpenIn(undefined)).toBe(false);
  });

  it("drops the window when the port disconnects (panel closed / worker slept)", async () => {
    const { isPanelOpenIn } = await initModule();
    const port = makePort("szuru-panel:7");

    connectListener()(port);
    expect(isPanelOpenIn(7)).toBe(true);

    drop(port);
    expect(isPanelOpenIn(7)).toBe(false);
  });

  it("ignores ports that are not panel surfaces", async () => {
    const { isPanelOpenIn } = await initModule();

    connectListener()(makePort("some-other-page:7"));
    connectListener()(makePort("szuru-panel:not-a-number"));

    expect(isPanelOpenIn(7)).toBe(false);
  });

  it("tracks windows independently", async () => {
    const { isPanelOpenIn } = await initModule();
    const p1 = makePort("szuru-panel:1");
    const p2 = makePort("szuru-panel:2");

    connectListener()(p1);
    connectListener()(p2);
    expect(isPanelOpenIn(1)).toBe(true);
    expect(isPanelOpenIn(2)).toBe(true);

    // Closing one window's panel keeps the other window's suppression alive.
    drop(p1);
    expect(isPanelOpenIn(1)).toBe(false);
    expect(isPanelOpenIn(2)).toBe(true);
  });
});
