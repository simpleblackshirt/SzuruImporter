const forbiddenProtocols = [
  "chrome-extension://",
  "chrome-search://",
  "chrome://",
  "devtools://",
  "edge://",
  "moz-extension://",
  "https://chrome.google.com/webstore",
];

export function isForbiddenUrl(url: string): boolean {
  return forbiddenProtocols.some((protocol) => url.startsWith(protocol));
}

export const isFirefox = navigator.userAgent.includes("Firefox");
export const isChrome = navigator.userAgent.match(/Chrome|Chromium/i);

// Based on https://stackoverflow.com/a/25394023
export const isMobile = navigator.userAgent.match(/Android/i);

/**
 * The popup entry doubles as the side panel / sidebar surface: the
 * background points it at ?surface=panel (background/panel.ts), and the
 * surface switches the narrow-panel layout on and skips the popup width
 * forcing (popup/main.ts). Content scripts and the background never see the
 * marker (their own location carries no such query).
 */
export const isPanelSurface = new URLSearchParams(location.search).get("surface") === "panel";
