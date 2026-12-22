import type { Runtime } from "webextension-polyfill";
import { isPanelSurface } from "~/env";

/**
 * Announces the side panel surface to the background (background/panel.ts):
 * a runtime port named "szuru-panel:<windowId>" is the background's only
 * panel-open signal (neither engine offers an open-state query), gating the
 * post-grab popup open (contextMenu.ts surfaceGrab). The action popup never
 * connects: it cannot be open while a grab happens, so the background never
 * needs its state.
 *
 * The port dies with the service worker (MV3 idling drops every port), so a
 * dropped port reconnects with a capped backoff - the reconnect itself wakes
 * the worker again. The window comes from windows.getCurrent(), which in the
 * panel/sidebar context is the window the panel is docked to.
 */
const RECONNECT_DELAY_MS = 100;
const RECONNECT_DELAY_MAX_MS = 4000;

export function usePanelPresence() {
  if (!isPanelSurface) {
    return;
  }

  let port: Runtime.Port | undefined;
  let delay = RECONNECT_DELAY_MS;

  function schedule() {
    window.setTimeout(() => {
      if (!port) {
        connect();
      }
    }, delay);
    delay = Math.min(delay * 2, RECONNECT_DELAY_MAX_MS);
  }

  async function connect() {
    try {
      const win = await browser.windows.getCurrent();
      port = browser.runtime.connect({ name: `szuru-panel:${win.id}` });
      delay = RECONNECT_DELAY_MS;
      port.onDisconnect.addListener(() => {
        port = undefined;
        schedule();
      });
    } catch (ex) {
      console.error("Connecting the panel presence port failed:", ex);
      schedule();
    }
  }

  connect();
}
