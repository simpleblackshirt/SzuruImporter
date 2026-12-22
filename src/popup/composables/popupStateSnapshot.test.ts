import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

const testCtx = vi.hoisted(() => {
  const browserStub = {
    storage: {
      local: {
        get: vi.fn().mockResolvedValue({}),
        set: vi.fn().mockResolvedValue(undefined),
        remove: vi.fn().mockResolvedValue(undefined),
      },
    },
  };
  return { browserStub };
});

// unplugin-auto-import turns the global `browser` into an import of webextension-polyfill,
// which throws outside of a real extension environment (pulled in via ~/stores).
vi.mock("webextension-polyfill", () => testCtx.browserStub);

import { ScrapedPostDetails, TagDetails } from "~/models";
import type { PoolDetails } from "~/models";
import { materializeScrapeResults } from "./materialize";
import { revivePopupState, serializePopupState } from "./popupStateSnapshot";
import { ScrapeResults } from "neo-scraper";
import { usePopupStore } from "~/stores";

/**
 * A real materialized post: the same shape a grab puts in the store, with a
 * staged tag and instance data attached the way the UI does it.
 */
function makePost(id?: string): ScrapedPostDetails {
  const scrapeResults = Object.assign(new ScrapeResults(), {
    results: [
      {
        engine: "twitter",
        description: "",
        posts: [
          {
            contentUrl: "https://pbs.twimg.com/media/abc.jpg",
            contentType: "image",
            pageUrl: "https://x.com/someone/status/123",
            rating: "safe",
            sources: ["https://x.com/someone/status/123"],
            tags: [{ name: "cat", category: "general" }],
            notes: [],
            uploadMode: "url",
          },
        ],
      },
    ],
  });
  const [post] = materializeScrapeResults(scrapeResults);
  if (id) (post as any).id = id; // the id field's inferred type is the uuid template literal
  // Simulate UI mutations that must survive the round trip.
  const staged = new TagDetails(["new tag"], "general");
  staged.staged = { implications: ["other tag"] };
  post.tags.push(staged);
  post.tags[0].usages = 42;
  post.rating = "sketchy";
  post.source = "edited source";
  post.instanceSpecificData["site-1"] = { reverseSearchResult: { exactPostId: 7, similarPosts: [] } };
  return post;
}

function storeWithPost(id = "post-1") {
  setActivePinia(createPinia());
  const pop = usePopupStore();
  pop.posts.push(makePost(id));
  pop.selectedPostId = id;
  pop.grab = { windowId: 3, sourceTabs: [{ id: 5, url: "https://x.com/1" }] };
  return pop;
}

describe("serializePopupState", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it("returns undefined for an empty store so the caller clears the key", () => {
    const pop = usePopupStore();
    expect(serializePopupState(pop)).toBeUndefined();
  });

  it("produces a version-1 plain JSON snapshot of posts, selection, banner and grab", () => {
    const pop = storeWithPost();
    pop.contextGrabError = "No post found under the right-clicked element.";

    const state = serializePopupState(pop)!;

    expect(state.version).toBe(1);
    expect(state.selectedPostId).toBe("post-1");
    expect(state.contextGrabError).toBe("No post found under the right-clicked element.");
    expect(state.grab).toEqual({ windowId: 3, sourceTabs: [{ id: 5, url: "https://x.com/1" }] });
    // Plain JSON: prototypes stripped, own fields intact.
    expect((state.posts[0] as any).id).toBe("post-1");
    expect((state.posts[0] as any).name).toBe("[twitter] Post 1");
  });
});

describe("revivePopupState", () => {
  it("rebuilds class prototypes so getters keep working after restore", () => {
    const state = serializePopupState(storeWithPost())!;

    const revived = revivePopupState(state);

    expect(revived.posts).toHaveLength(1);
    const post = revived.posts[0];
    expect(post).toBeInstanceOf(ScrapedPostDetails);

    // TagDetails getters + staged creation-card state survive.
    const [scrapedTag, stagedTag] = post.tags;
    expect(scrapedTag).toBeInstanceOf(TagDetails);
    expect(scrapedTag.name).toBe("cat");
    expect(scrapedTag.usages).toBe(42);
    expect(stagedTag.name).toBe("new tag");
    expect(stagedTag.staged).toEqual({ implications: ["other tag"] });

    // Everything else rides along as plain data.
    expect(post.instanceSpecificData["site-1"].reverseSearchResult?.exactPostId).toBe(7);
    expect(post.rating).toBe("sketchy");
    expect(post.source).toBe("edited source");
    expect(revived.selectedPostId).toBe("post-1");
    expect(revived.grab).toEqual({ windowId: 3, sourceTabs: [{ id: 5, url: "https://x.com/1" }] });
    expect(revived.contextGrabError).toBeUndefined();
  });

  it("keeps pool name getters", () => {
    setActivePinia(createPinia());
    const pop = usePopupStore();
    const post = makePost("post-1");
    post.pools.push({ names: ["my pool"], category: "default", postCount: 3 } as PoolDetails);
    pop.posts.push(post);

    const revived = revivePopupState(serializePopupState(pop)!);

    expect(revived.posts[0].pools[0].name).toBe("my pool");
    expect(revived.posts[0].pools[0].postCount).toBe(3);
  });

  it("revives implication chains recursively", () => {
    setActivePinia(createPinia());
    const pop = usePopupStore();
    const post = makePost("post-1");
    post.tags[0].implications = [new TagDetails(["parent"], "general")];
    pop.posts.push(post);

    const [revived] = revivePopupState(serializePopupState(pop)!).posts;

    expect(revived.tags[0].implications[0].name).toBe("parent");
  });

  it("falls back to the first post when the persisted selection is missing", () => {
    const state = {
      version: 1 as const,
      posts: JSON.parse(JSON.stringify([makePost("post-1")])),
      selectedPostId: "gone",
    };

    const revived = revivePopupState(state);

    expect(revived.selectedPostId).toBe("post-1");
  });

  it("round-trips byte-stably: serialize -> revive -> serialize is the same JSON", () => {
    // The multi-surface echo suppression compares serialized strings; key
    // order drift between the class field order and the revival would turn
    // every adoption into another write.
    const first = JSON.stringify(serializePopupState(storeWithPost())!);

    setActivePinia(createPinia());
    const pop = usePopupStore();
    const revived = revivePopupState(JSON.parse(first));
    pop.posts.splice(0, 0, ...revived.posts);
    pop.selectedPostId = revived.selectedPostId;
    pop.contextGrabError = revived.contextGrabError;
    pop.grab = revived.grab;
    const second = JSON.stringify(serializePopupState(pop));

    expect(second).toBe(first);
  });
});
