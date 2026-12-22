import { PoolDetails, ScrapedPostDetails, TagDetails } from "~/models";
import type { GrabIdentity, PersistedPopupState } from "~/models";
import { usePopupStore } from "~/stores";

/**
 * Serialization + revival of the popup session for storage.session (see
 * PersistedPopupState in ~/models/session). The popup store holds class
 * instances (ScrapedPostDetails/TagDetails/PoolDetails) whose getters are
 * lost by the JSON round trip - the same trap as every message boundary in
 * this codebase ("no getters after deserializing", materialize.ts). Unlike
 * the message paths, the persisted state must come back to LIFE here, so
 * prototypes are explicitly rebuilt: tag.name / pool.name getters, staged
 * tags and implication arrays all keep working after a restore.
 */

/**
 * Plain-JSON snapshot of the store worth persisting, or undefined when there
 * is nothing to persist (no posts - the caller clears the storage key).
 * JSON round trip both detaches Vue reactivity and strips prototypes; the
 * field shapes are exactly what revive expects.
 */
export function serializePopupState(pop: ReturnType<typeof usePopupStore>): PersistedPopupState | undefined {
  if (pop.posts.length == 0) {
    return undefined;
  }
  return {
    version: 1,
    grab: pop.grab,
    selectedPostId: pop.selectedPostId,
    contextGrabError: pop.contextGrabError,
    posts: JSON.parse(JSON.stringify(pop.posts)),
  };
}

/** Field defaults mirroring the ScrapedPostDetails constructor, applied in
 * the class' compiled initialization order (parameter properties first - none
 * here -, field initializers with a value, then constructor body assignments;
 * fields without initializers only materialize where the body assigns them).
 * This keeps a revived-and-reserialized state byte-stable: the multi-surface
 * echo suppression compares serialized strings, so key order drift would turn
 * every adoption into another write. The stored own properties always win.
 * Late-added fields (contentSize/contentSubType/previewUrl/resolvedContent are
 * set by adapters and probes AFTER construction) stay at the tail, where a
 * live post's key order has them. */
function revivePost(plain: any): ScrapedPostDetails {
  const vm = Object.create(ScrapedPostDetails.prototype) as ScrapedPostDetails;
  vm.id = typeof plain?.id == "string" ? plain.id : window.crypto.randomUUID();
  vm.name = plain?.name ?? "";
  vm.tags = reviveTags(plain?.tags);
  vm.pools = revivePools(plain?.pools);
  vm.instanceSpecificData = plain?.instanceSpecificData ?? {};
  vm.contentUrl = plain?.contentUrl;
  vm.extraContentUrl = plain?.extraContentUrl;
  vm.pageUrl = plain?.pageUrl ?? "";
  vm.contentType = plain?.contentType;
  vm.rating = plain?.rating;
  vm.source = plain?.source ?? "";
  vm.referrer = plain?.referrer;
  vm.notes = Array.isArray(plain?.notes) ? plain.notes : [];
  vm.resolution = plain?.resolution;
  vm.uploadMode = plain?.uploadMode ?? "url";
  vm.contentSize = plain?.contentSize;
  vm.contentSubType = plain?.contentSubType;
  vm.previewUrl = plain?.previewUrl;
  vm.resolvedContent = plain?.resolvedContent;
  return vm;
}

function reviveTag(plain: any): TagDetails {
  const tag = Object.create(TagDetails.prototype) as TagDetails;
  // Assignment order mirrors the compiled initialization order: parameter
  // properties (names/category/usages/profileUrl), then the implications
  // field initializer; staged is set after construction by the UI, so it
  // stays last (see the revivePost note on byte stability).
  tag.names = Array.isArray(plain?.names) ? plain.names : [];
  tag.category = plain?.category;
  tag.usages = plain?.usages;
  tag.profileUrl = plain?.profileUrl;
  tag.implications = Array.isArray(plain?.implications) ? plain.implications.map((x: any) => reviveTag(x)) : [];
  tag.staged = plain?.staged;
  return tag;
}

function revivePool(plain: any): PoolDetails {
  const pool = Object.create(PoolDetails.prototype) as PoolDetails;
  pool.names = Array.isArray(plain?.names) ? plain.names : [];
  pool.category = plain?.category;
  pool.postCount = plain?.postCount;
  return pool;
}

function reviveTags(plain: any): TagDetails[] {
  return Array.isArray(plain) ? plain.map((x) => reviveTag(x)) : [];
}

function revivePools(plain: any): PoolDetails[] {
  return Array.isArray(plain) ? plain.map((x) => revivePool(x)) : [];
}

export interface RevivedPopupState {
  posts: ScrapedPostDetails[];
  grab: GrabIdentity | undefined;
  selectedPostId: string | undefined;
  contextGrabError: string | undefined;
}

/**
 * Rebuilds live store data from a persisted state. A selectedPostId that
 * survived storage but not the posts array (impossible today, defensive
 * against format drift) falls back to the first post.
 */
export function revivePopupState(state: PersistedPopupState): RevivedPopupState {
  const posts = state.posts.map((x) => revivePost(x));
  const selectedPostId = posts.some((x) => x.id == state.selectedPostId) ? state.selectedPostId : posts[0]?.id;
  return {
    posts,
    grab: state.grab,
    selectedPostId,
    contextGrabError: state.contextGrabError,
  };
}
