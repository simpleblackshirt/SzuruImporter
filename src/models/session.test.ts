import { describe, expect, it } from "vitest";
import { grabContentHash, toGrabIdentity } from "./session";

describe("grabContentHash", () => {
  it("builds a fingerprint from the scrape's post identity urls", () => {
    const scrape = {
      results: [
        {
          engine: "twitter",
          posts: [
            { contentUrl: "https://pbs.twimg.com/media/a.jpg" },
            { contentUrl: "https://pbs.twimg.com/media/b.jpg" },
          ],
        },
      ],
    };
    expect(grabContentHash(scrape)).toBe("https://pbs.twimg.com/media/a.jpg\nhttps://pbs.twimg.com/media/b.jpg");
  });

  it("is order-independent (multi-post page grabs scrape in no guaranteed order)", () => {
    const one = grabContentHash({ results: [{ posts: [{ contentUrl: "a" }, { contentUrl: "b" }] }] });
    const two = grabContentHash({ results: [{ posts: [{ contentUrl: "b" }, { contentUrl: "a" }] }] });
    expect(one).toBe(two);
  });

  it("falls back through previewUrl / extraContentUrl / pageUrl when contentUrl is missing", () => {
    expect(grabContentHash({ results: [{ posts: [{ previewUrl: "https://thumb/1.jpg" }] }] })).toBe(
      "https://thumb/1.jpg",
    );
    expect(grabContentHash({ results: [{ posts: [{ extraContentUrl: "https://extra/1" }] }] })).toBe("https://extra/1");
    expect(grabContentHash({ results: [{ posts: [{ pageUrl: "https://x.com/status/1" }] }] })).toBe(
      "https://x.com/status/1",
    );
  });

  it("merges posts across engine results", () => {
    const scrape = {
      results: [
        { engine: "twitter", posts: [{ contentUrl: "https://a/1" }] },
        { engine: "bluesky", posts: [{ contentUrl: "https://a/2" }] },
      ],
    };
    expect(grabContentHash(scrape)).toBe("https://a/1\nhttps://a/2");
  });

  it("returns undefined without any usable evidence", () => {
    expect(grabContentHash(undefined)).toBeUndefined();
    expect(grabContentHash({})).toBeUndefined();
    expect(grabContentHash({ results: [] })).toBeUndefined();
    expect(grabContentHash({ results: [{ engine: "twitter", posts: [] }] })).toBeUndefined();
    // Posts without any identity url carry no evidence either.
    expect(grabContentHash({ results: [{ posts: [{ pageUrl: "", tags: [] }] }] })).toBeUndefined();
  });

  it("tolerates non-string url fields (plain-JSON wire shapes)", () => {
    expect(grabContentHash({ results: [{ posts: [{ contentUrl: 42, previewUrl: "https://thumb/1.jpg" }] }] })).toBe(
      "https://thumb/1.jpg",
    );
  });
});

describe("toGrabIdentity contentHash", () => {
  const withTabs = { sourceTabs: [{ id: 1 }] };

  it("carries a valid hash through the untrusted-storage normalization", () => {
    expect(toGrabIdentity({ ...withTabs, contentHash: "https://a/1" })?.contentHash).toBe("https://a/1");
  });

  it("drops empty and non-string hashes (they weaken the check, not break it)", () => {
    expect(toGrabIdentity({ ...withTabs, contentHash: "" })?.contentHash).toBeUndefined();
    expect(toGrabIdentity({ ...withTabs, contentHash: 42 })?.contentHash).toBeUndefined();
    expect(toGrabIdentity({ ...withTabs, contentHash: null })?.contentHash).toBeUndefined();
    // Absent hash: the identity stays valid, just weaker.
    expect(toGrabIdentity(withTabs)).toEqual({ windowId: undefined, sourceTabs: [{ id: 1, url: undefined }] });
  });
});
