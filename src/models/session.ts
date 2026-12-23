import type { ScrapedPostDetails } from "./post";

/**
 * Tab identity recorded with every grab (tab grab AND context-menu stash
 * pickup). The persisted popup state is only restored while the opening
 * surface's active tab is one of these tabs, still on the recorded url -
 * otherwise the info is considered stale and a fresh grab runs. The
 * background additionally clears the persisted state on navigation (see
 * src/background/sessionState.ts), so url equality here is a belt-and-braces
 * re-check for events the background may have missed (e.g. the service
 * worker being dead is not enough to miss them, but race windows exist).
 *
 * `url` can be undefined where the platform withheld it; an unknown url only
 * weakens the check (the background listener stays authoritative).
 */
export interface GrabIdentity {
  windowId?: number;
  sourceTabs: Array<{ id: number; url?: string }>;
}

/**
 * The serialized popup session: everything the action popup shows that is
 * worth surviving its own focus-loss close. Lives in storage.session (in
 * memory, cleared on browser restart - page urls never touch disk). Posts
 * are plain JSON ScrapedPostDetails (prototypes lost); the popup rehydrates
 * them on restore (see popup/composables/popupStateSnapshot.ts).
 *
 * Deliberately NO timestamp: the serialized state must be a pure function of
 * the store - the multi-surface echo suppression compares serialized
 * strings, and a field regenerated per serialize would turn every adoption
 * into another write (endless popup <-> panel ping-pong).
 *
 * `writerId` is NOT part of the store snapshot: persistNow stamps it onto
 * the written value (a random id per surface page), and the echo suppression
 * uses it to recognize the surface's own writes. It must be a plain string -
 * Chromium's storage.session onChanged delivery mangles nested arrays into
 * objects, so any array-bearing content is untrustworthy there (see
 * usePopupStatePersistence).
 */
export interface PersistedPopupState {
  version: 1;
  grab?: GrabIdentity;
  selectedPostId?: string;
  contextGrabError?: string;
  posts: unknown[];
  writerId?: string;
}

/** storage.session key shared by the popup surfaces and the background. */
export const POPUP_SESSION_STATE_KEY = "popupSessionState";

/** Type guard for what comes back out of storage.session. */
export function isPersistedPopupState(value: unknown): value is PersistedPopupState {
  if (typeof value != "object" || value == null) return false;
  const state = value as PersistedPopupState;
  return state.version === 1 && Array.isArray(state.posts);
}

/**
 * Normalizes a GrabIdentity out of untrusted stored data: everything else
 * (posts, banners) has its own guards, but the identity drives the
 * restore/no-restore decision, so it must be structurally trustworthy.
 * Tolerates Chromium's storage.session onChanged deliveries, which mangle
 * nested arrays into index-keyed objects ({0: {...}}).
 */
export function toGrabIdentity(value: unknown): GrabIdentity | undefined {
  if (typeof value != "object" || value == null) return undefined;
  const rawTabs = (value as GrabIdentity).sourceTabs;
  // Heal array-mangled deliveries: {"0": tab, "1": tab} -> [tab, tab].
  const tabs = Array.isArray(rawTabs)
    ? rawTabs
    : rawTabs && typeof rawTabs == "object"
      ? Object.keys(rawTabs)
          .map((key) => Number(key))
          .sort((a, b) => a - b)
          .map((index) => (rawTabs as Record<number, unknown>)[index])
      : [];
  const sourceTabs = (Array.isArray(tabs) ? tabs : [])
    .filter((tab) => typeof tab?.id == "number")
    .map((tab) => ({
      id: tab.id,
      url: typeof tab.url == "string" && tab.url.length > 0 ? tab.url : undefined,
    }));
  if (sourceTabs.length == 0) return undefined;
  const windowId = (value as GrabIdentity).windowId;
  return {
    windowId: typeof windowId == "number" ? windowId : undefined,
    sourceTabs,
  };
}

/**
 * The shape of a post as it sits in a persisted state. Only declared so the
 * revival path is typed; the runtime data is plain JSON (prototypes are
 * rebuilt by popup/composables/popupStateSnapshot.ts).
 */
export type PersistedPost = ScrapedPostDetails;
