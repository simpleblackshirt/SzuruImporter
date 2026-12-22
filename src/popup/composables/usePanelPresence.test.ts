import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const testCtx = vi.hoisted(() => {
  const ports: any[] = [];
  const browserStub: any = {
    runtime: {
      getURL: (path: string) => `moz-extension://test-uuid/${path.replace(/^\//, "")}`,
      connect: vi.fn(() => {
        const port = { name: "", onDisconnect: { addListener: vi.fn() } };
        ports.push(port);
        return port;
      }),
    },
    windows: { getCurrent: vi.fn().mockResolvedValue({ id: 7 }) },
  };
  return { browserStub, ports, isPanelSurface: { value: true } };
});

// unplugin-auto-import turns the global `browser` into an import of webextension-polyfill,
// which throws outside of a real extension environment.
vi.mock("webextension-polyfill", () => testCtx.browserStub);
vi.mock("~/env", () => ({ isPanelSurface: testCtx.isPanelSurface.value }));

const flushMicrotasks = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  testCtx.ports.length = 0;
  testCtx.isPanelSurface.value = true;
  testCtx.browserStub.windows.getCurrent.mockResolvedValue({ id: 7 });
});

afterEach(() => {
  vi.useRealTimers();
});

async function init() {
  vi.resetModules();
  // vi.mock factories are cached across resetModules, so the hoisted ~/env
  // stub would pin isPanelSurface to its first value - re-stub per init.
  vi.doMock("~/env", () => ({ isPanelSurface: testCtx.isPanelSurface.value }));
  const { usePanelPresence } = await import("./usePanelPresence");
  usePanelPresence();
  await flushMicrotasks();
}

describe("panel presence port", () => {
  it("connects with the window-scoped port name on the panel surface", async () => {
    await init();

    expect(testCtx.browserStub.runtime.connect).toHaveBeenCalledTimes(1);
    expect(testCtx.browserStub.runtime.connect).toHaveBeenCalledWith({ name: "szuru-panel:7" });
    expect(testCtx.browserStub.windows.getCurrent).toHaveBeenCalledTimes(1);
  });

  it("stays silent off the panel surface (the popup never announces itself)", async () => {
    testCtx.isPanelSurface.value = false;

    await init();

    expect(testCtx.browserStub.runtime.connect).not.toHaveBeenCalled();
  });

  it("reconnects after a dropped port (worker slept / panel reopened)", async () => {
    await init();
    expect(testCtx.browserStub.runtime.connect).toHaveBeenCalledTimes(1);

    testCtx.ports[0].onDisconnect.addListener.mock.calls[0][0]();
    expect(testCtx.browserStub.runtime.connect).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(100);
    expect(testCtx.browserStub.runtime.connect).toHaveBeenCalledTimes(2);
    expect(testCtx.browserStub.runtime.connect).toHaveBeenLastCalledWith({ name: "szuru-panel:7" });
  });

  it("backs off when reconnect attempts fail, resets once a connection sticks", async () => {
    // No window yet (worker starting up): every attempt dies in getCurrent,
    // before runtime.connect - attempts are counted on getCurrent, successes
    // on runtime.connect.
    testCtx.browserStub.windows.getCurrent.mockRejectedValue(new Error("no window yet"));
    await init();
    expect(testCtx.browserStub.windows.getCurrent).toHaveBeenCalledTimes(1);
    expect(testCtx.browserStub.runtime.connect).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(100);
    expect(testCtx.browserStub.windows.getCurrent).toHaveBeenCalledTimes(2);

    // Delay doubled: no attempt at +199, the next one lands at +200.
    await vi.advanceTimersByTimeAsync(199);
    expect(testCtx.browserStub.windows.getCurrent).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(testCtx.browserStub.windows.getCurrent).toHaveBeenCalledTimes(3);

    // The worker is up now: the next scheduled attempt (+400, doubled again)
    // succeeds and resets the delay.
    testCtx.browserStub.windows.getCurrent.mockResolvedValue({ id: 7 });
    await vi.advanceTimersByTimeAsync(400);
    expect(testCtx.browserStub.windows.getCurrent).toHaveBeenCalledTimes(4);
    expect(testCtx.browserStub.runtime.connect).toHaveBeenCalledTimes(1);
    expect(testCtx.browserStub.runtime.connect).toHaveBeenCalledWith({ name: "szuru-panel:7" });

    // After the reset, a dropped port reconnects at the base 100ms again.
    testCtx.ports.at(-1).onDisconnect.addListener.mock.calls[0][0]();
    await vi.advanceTimersByTimeAsync(100);
    expect(testCtx.browserStub.runtime.connect).toHaveBeenCalledTimes(2);
  });
});
