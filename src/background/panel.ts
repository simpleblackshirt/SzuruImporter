/**
 * Points the side panel surface at the popup entry with the panel marker
 * (?surface=panel): Chromium via the global sidePanel options, Firefox via
 * sidebarAction. The static manifest keys (side_panel.default_path /
 * sidebar_action.default_panel) stay the plain popup path as a fallback -
 * if this configuration fails, the panel loads with the popup-width layout
 * instead of the stacked one (degraded, usable).
 *
 * Runtime configuration (instead of query strings in the manifest keys)
 * keeps the marker deterministic on both engines; every engine ignores the
 * other's namespace entirely, and Android has neither (the pop-out button
 * hides there). Idempotent - called on every service worker wake.
 */
import type { Runtime } from "webextension-polyfill";

const PANEL_URL = "dist/popup/index.html?surface=panel";

export async function configurePanelSurface() {
  try {
    const sidePanel = (browser as any).sidePanel;
    if (typeof sidePanel?.setOptions === "function") {
      await sidePanel.setOptions({ path: PANEL_URL });
    } else if (typeof browser.sidebarAction !== "undefined") {
      await browser.sidebarAction.setPanel({ panel: PANEL_URL });
    }
  } catch (ex) {
    console.error("Configuring the panel surface failed:", ex);
  }
}

configurePanelSurface();

/**
 * Panel-open detection for the context-menu grab flow (contextMenu.ts):
 * neither engine offers an "is the panel open" query (Firefox has
 * sidebarAction.isOpen, Chromium has nothing), so the panel surface
 * announces itself with a runtime port named "szuru-panel:<windowId>" (see
 * popup/composables/usePanelPresence) and the background keeps the live
 * ports. A closed panel removes its entry via onDisconnect, and so does a
 * service worker suspension - which drops every port - where the panel's
 * reconnect logic re-registers (waking this worker in the process).
 */
const panelPorts = new Map<Runtime.Port, number>();

browser.runtime.onConnect.addListener((port) => {
  const match = /^szuru-panel:(\d+)$/.exec(port.name);
  if (!match) {
    return;
  }
  panelPorts.set(port, parseInt(match[1], 10));
  port.onDisconnect.addListener(() => panelPorts.delete(port));
});

/** Whether the side panel surface is open (and still connected) in this window. */
export function isPanelOpenIn(windowId: number | undefined): boolean {
  if (windowId == undefined) {
    return false;
  }
  for (const portWindowId of panelPorts.values()) {
    if (portWindowId == windowId) {
      return true;
    }
  }
  return false;
}
