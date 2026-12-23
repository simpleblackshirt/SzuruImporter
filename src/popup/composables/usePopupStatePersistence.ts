import { watch } from "vue";
import { POPUP_SESSION_STATE_KEY, isPersistedPopupState, toGrabIdentity } from "~/models";
import type { GrabIdentity, PersistedPopupState } from "~/models";
import { usePopupStore } from "~/stores";
import { revivePopupState, serializePopupState } from "./popupStateSnapshot";

/**
 * Blur-survival for the action popup: the browser force-closes the popup on
 * focus loss and its whole JS context dies with it, so the store is
 * continuously mirrored into storage.session. Reopening restores the state
 * INSTEAD of re-scraping - unless the grab went stale (see GrabIdentity):
 * the source tab navigated, was closed (background listeners in
 * background/sessionState.ts), or a context-menu grab replaced everything
 * (the stash pickup always runs first in PopupMain's onMounted chain).
 *
 * The same module powers the side panel surface: both surfaces run this
 * composable and adopt each other's writes via storage.onChanged, so at most
 * one write happens per mutation no matter which surface is open.
 */

/** Write gating: armed once the opening surface finished its pickup ->
 * restore -> grab chain, so the initial empty store can never clobber the
 * persisted state before it was read (PopupMain calls this). */
let armed = false;
/** Serialized form of what this surface last wrote/adopted - collapses
 * self-echoes and the write-back of a just-adopted remote state. */
let lastSerialized: string | undefined;
/** True while applying an incoming remote state, so the deep watcher it
 * triggers does not turn the adoption into a write. */
let adopting = false;
/**
 * Identifies THIS surface page's writes in storage.session. Chromium's
 * storage.session onChanged delivery mangles nested arrays into objects, so
 * the delivered value of our own write never string-matches what we wrote -
 * the writer id (a plain string, which survives the mangling) is the only
 * reliable own-echo signal.
 */
const writerId = crypto.randomUUID();

export function armPopupStatePersistence() {
  armed = true;
}

/**
 * Restores the persisted state into the store. Returns false when there is
 * nothing usable (nothing stored, unparseable, or the grab went stale) so
 * the caller falls through to a fresh grab.
 */
export async function restorePopupState(): Promise<boolean> {
  const pop = usePopupStore();

  let stored: unknown;
  try {
    stored = (await browser.storage.session.get(POPUP_SESSION_STATE_KEY))[POPUP_SESSION_STATE_KEY];
  } catch (ex) {
    console.error("Reading the persisted popup state failed:", ex);
    pop.contextGrabError = "Reading the persisted grab session failed - re-grabbing.";
    return false;
  }

  // Nothing stored is the normal first-open case: stay silent.
  if (!isPersistedPopupState(stored) || stored.posts.length == 0) {
    return false;
  }

  // The identity is validated structurally first: a malformed grab can never
  // decide a restore.
  const grab = toGrabIdentity(stored.grab);
  if (!grab) {
    pop.contextGrabError = "The persisted grab session is unusable - re-grabbing.";
    return false;
  }
  const invalidReason = await grabInvalidReason(grab);
  if (invalidReason) {
    // Staleness is a designed wipe (see GrabIdentity), but silently
    // replacing the session looks exactly like lost edits - say what
    // happened instead.
    pop.contextGrabError = `The grab session went stale (${invalidReason}) - re-grabbing.`;
    return false;
  }

  const revived = revivePopupState({ ...stored, grab });
  pop.posts.splice(0, pop.posts.length, ...revived.posts);
  pop.selectedPostId = revived.selectedPostId;
  pop.contextGrabError = revived.contextGrabError;
  pop.grab = grab;
  // Reverse searches in flight died with the previous popup context; the
  // completed results themselves ride along on the posts.
  pop.isSearchingForSimilarPosts = 0;
  // The revived state is local now - persisting it back would be an echo.
  lastSerialized = JSON.stringify({ ...stored, grab });
  return true;
}

/**
 * Restore guard: the opening surface must sit on one of the grabbed source
 * tabs, in the same window, on the same url. Returns the reason the
 * persisted state is stale, or undefined when it is still valid. Url checks
 * are skipped when either side is unknown (permission edge) - the background
 * navigation listener stays the authoritative invalidator.
 */
async function grabInvalidReason(grab: GrabIdentity): Promise<string | undefined> {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  const active = tabs[0];
  if (!active?.id) {
    return "no active tab";
  }
  const source = grab.sourceTabs.find((x) => x.id == active.id);
  if (!source) {
    return "this tab is not one of the grabbed tabs";
  }
  if (grab.windowId !== undefined && active.windowId !== undefined && grab.windowId != active.windowId) {
    return "the grabbed tab moved to another window";
  }
  if (source.url !== undefined && active.url !== undefined && active.url !== source.url) {
    return "the source tab navigated to another url";
  }
  return undefined;
}

/**
 * Starts the writer and the remote-adopt listener. Runs once per extension
 * page (popup AND side panel surface - App.vue), surviving route changes
 * within the surface. Writes are debounced: a popup close on focus loss is a
 * hard teardown with no unload events, so state must always be already
 * persisted, not persisted on close.
 */
/**
 * Immediate write path, shared by the debounced watcher and the teardown
 * flushes (flushPopupState).
 */
async function persistNow() {
  if (!armed || adopting) {
    return;
  }
  const pop = usePopupStore();
  const state = serializePopupState(pop);
  const json = state === undefined ? undefined : JSON.stringify(state);
  if (json === lastSerialized) {
    return;
  }
    lastSerialized = json;
    try {
      if (state === undefined) {
        await browser.storage.session.remove(POPUP_SESSION_STATE_KEY);
      } else {
        // The writer id rides on the written value (it is not part of the
        // store snapshot): onChanged deliveries must recognize our own
        // writes, because Chromium mangles their array shapes in delivery.
        // The JSON round trip is load-bearing on Firefox: storage.session
        // structured-clones the value, and the state still carries Vue
        // reactive proxies (grab: pop.grab reads back a proxy through the
        // pinia store) - Firefox throws DataCloneError on them and the
        // write would silently fail on EVERY save.
        const plain = JSON.parse(JSON.stringify({ ...state, writerId }));
        await browser.storage.session.set({ [POPUP_SESSION_STATE_KEY]: plain });
      }
    } catch (ex) {
      console.error("Persisting the popup state failed:", ex);
    }
}

/**
 * Debounce-bypassing write for teardown intents: a popup close is a hard
 * teardown with no unload events, so pending debounced edits die with the
 * page - the only safe moment is BEFORE it.
 */
export async function flushPopupState() {
  await persistNow();
}

export function usePopupStatePersistence() {
  const pop = usePopupStore();

  // IMMEDIATE write per mutation - deliberately no debounce. A popup close
  // is a hard teardown with no unload events, and even the blur/pagehide
  // flushes below can lose an in-flight write when the surface dies in the
  // same tick as the focus change. The only teardown-proof moment for a
  // write is AT the mutation: a tag added seconds before unfocusing is then
  // in storage.session no matter how the surface dies. storage.session is
  // in-memory and the state is a few KB, so per-keystroke writes on the
  // source textarea are cheap; self-echoes are suppressed via lastSerialized
  // and the other surface's adoption is guarded by `adopting`.
  watch(
    () => [pop.posts, pop.selectedPostId, pop.contextGrabError, pop.grab],
    () => persistNow(),
    { deep: true },
  );

  function adoptState(incoming: unknown) {
    adopting = true;
    try {
      if (isPersistedPopupState(incoming) && incoming.posts.length > 0) {
        const revived = revivePopupState(incoming);
        pop.posts.splice(0, pop.posts.length, ...revived.posts);
        pop.selectedPostId = revived.selectedPostId;
        pop.contextGrabError = revived.contextGrabError;
        pop.grab = toGrabIdentity(incoming.grab);
      } else {
        // Cleared elsewhere (navigation invalidation, a finished fresh grab
        // with no results): mirror the emptiness so both surfaces agree.
        pop.posts.splice(0);
        pop.selectedPostId = undefined;
        pop.contextGrabError = undefined;
        pop.grab = undefined;
      }
      lastSerialized =
        incoming === undefined || incoming === null
          ? undefined
          : JSON.stringify({ ...(incoming as PersistedPopupState), writerId: undefined });
    } finally {
      adopting = false;
    }
  }

  /**
   * Session change handling. Chromium's storage.session onChanged delivery
   * mangles nested arrays inside the value into index-keyed objects, so the
   * delivered `newValue` can NEVER be trusted or adopted directly:
   * - A delivered value with OUR writerId is our own write echoing back -
   *   ignored unconditionally (its mangled shape would wipe grab/posts on
   *   adoption).
   * - Any other value is a genuine write from the other surface or the
   *   background: the delivered shape is discarded and the key is re-read
   *   via get(), whose delivery keeps arrays intact. A re-read matching what
   *   this surface already holds is skipped (our own write, or an already
   *   adopted state) - without this the two surfaces would ping-pong.
   * - A removal (no newValue) is a genuine invalidation (background
   *   sessionState.ts): adopt the clear.
   */
  const onChanged = async (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== "session" || !(POPUP_SESSION_STATE_KEY in changes)) {
      return;
    }
    const incoming = changes[POPUP_SESSION_STATE_KEY].newValue;
    if (incoming !== undefined && incoming !== null && (incoming as { writerId?: unknown }).writerId === writerId) {
      return;
    }
    let clean: unknown;
    try {
      clean = (await browser.storage.session.get(POPUP_SESSION_STATE_KEY))[POPUP_SESSION_STATE_KEY];
    } catch (ex) {
      console.error("Reading the persisted popup state failed:", ex);
      return;
    }
    if (clean === undefined || clean === null) {
      if (incoming !== undefined && incoming !== null) {
        // The removal raced a re-write (our own write landed between the
        // event and the re-read): the re-read is authoritative.
        return;
      }
      adopting = true;
      try {
        adoptState(undefined);
      } finally {
        adopting = false;
      }
      return;
    }
    if (isPersistedPopupState(clean)) {
      // Semantic skip: the re-read (writerId-stripped) matching what this
      // surface already serializes means it is our own write, or an already
      // adopted state - adopting would be a no-op that still triggers a
      // writer pass, and the two surfaces would ping-pong.
      const { writerId: _ignored, ...cleanState } = clean;
      if (JSON.stringify(serializePopupState(pop)) === JSON.stringify(cleanState)) {
        return;
      }
    }
    adopting = true;
    try {
      adoptState(clean);
    } finally {
      adopting = false;
    }
  };

  // No listener cleanup: this composable runs once per extension page
  // (App.vue) for the page's whole lifetime - the popup / panel closing IS
  // the teardown, and there is no component-scope unmount to hook.
  browser.storage.onChanged.addListener(onChanged);

  // Teardown-intent flushes: blur fires before focus-loss teardown (outside
  // click, Esc on Firefox); pagehide and visibilitychange cover the
  // remaining destruction paths. Best-effort - persistNow swallows storage
  // failures, and a redundant flush is a no-op (lastSerialized guard).
  const flushOnTeardownIntent = () => {
    flushPopupState().catch((ex) => console.error("Flushing the popup state failed:", ex));
  };
  window.addEventListener("blur", flushOnTeardownIntent);
  window.addEventListener("pagehide", flushOnTeardownIntent);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushOnTeardownIntent();
    }
  });
}
