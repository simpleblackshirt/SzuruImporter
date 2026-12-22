import { POPUP_SESSION_STATE_KEY, isPersistedPopupState } from "~/models";

/**
 * Navigation invalidation for the persisted popup session
 * (storage.session[POPUP_SESSION_STATE_KEY], written by the popup via
 * usePopupStatePersistence): any navigation of a grabbed source tab - url
 * change - clears the state, and so does closing a source tab. This is the
 * authoritative half of the staleness rules ("unless the user navigates to a
 * new url"); the popup additionally re-checks the active tab's url on
 * restore for events that raced past these listeners.
 *
 * Top-level listener registration (MV3): each event wakes the service
 * worker, so a closed popup - and a sleeping worker - still invalidate.
 * storage.session is in-memory on both engines and dies with the browser
 * session, matching the popup state's lifetime.
 */

async function clearIfSourceTab(tabId: number) {
  let stored: unknown;
  try {
    stored = (await browser.storage.session.get(POPUP_SESSION_STATE_KEY))[POPUP_SESSION_STATE_KEY];
  } catch (ex) {
    console.error("Reading the persisted popup state failed:", ex);
    return;
  }
  if (!isPersistedPopupState(stored)) {
    return;
  }
  const isSource = (stored.grab?.sourceTabs ?? []).some((tab) => tab.id == tabId);
  if (!isSource) {
    return;
  }
  try {
    await browser.storage.session.remove(POPUP_SESSION_STATE_KEY);
  } catch (ex) {
    console.error("Clearing the persisted popup state failed:", ex);
  }
}

/**
 * `url` in changeInfo is present on both engines whenever the tab's url
 * changes (regular navigations AND history.pushState SPA navigations, which
 * the scraped sites are full of). Plain load events without a url change
 * (reload, bfcache restore) deliberately keep the state: the info is still
 * about the page the user grabbed, and the popup re-checks the url anyway.
 */
browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url === undefined) {
    return;
  }
  clearIfSourceTab(tabId).catch((ex) => console.error("tab navigation invalidation failed:", ex));
});

browser.tabs.onRemoved.addListener((tabId) => {
  clearIfSourceTab(tabId).catch((ex) => console.error("tab close invalidation failed:", ex));
});
