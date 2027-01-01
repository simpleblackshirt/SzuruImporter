import { describe, expect, it } from "vitest";
import { canonicalizeProfileUrl, canonicalizeSourceUrl } from "~/sites";
import pixiv from "./pixiv";

describe("pixiv site adapter", () => {
  it("should declare the page hosts of the neo-scraper Pixiv engine", () => {
    // Host data copied from neo-scraper src/engines/Pixiv.ts @ efcea42.
    expect(pixiv.hosts).toEqual(["pixiv.net"]);
  });

  describe("canonicalSourceUrl", () => {
    it("should strip the locale segment from artwork urls", () => {
      expect(pixiv.canonicalSourceUrl?.("https://www.pixiv.net/en/artworks/146072324")).toBe(
        "https://www.pixiv.net/artworks/146072324",
      );
      expect(pixiv.canonicalSourceUrl?.("https://www.pixiv.net/ja/artworks/93964654")).toBe(
        "https://www.pixiv.net/artworks/93964654",
      );
      expect(pixiv.canonicalSourceUrl?.("https://www.pixiv.net/pt-br/artworks/1")).toBe(
        "https://www.pixiv.net/artworks/1",
      );
      expect(pixiv.canonicalSourceUrl?.("https://www.pixiv.net/zh-cn/artworks/1")).toBe(
        "https://www.pixiv.net/artworks/1",
      );
    });

    it("should strip the locale segment from user urls", () => {
      expect(pixiv.canonicalSourceUrl?.("https://www.pixiv.net/en/users/12345")).toBe(
        "https://www.pixiv.net/users/12345",
      );
    });

    it("should canonize the host to www.pixiv.net and keep the scheme", () => {
      expect(pixiv.canonicalSourceUrl?.("https://pixiv.net/en/artworks/146072324")).toBe(
        "https://www.pixiv.net/artworks/146072324",
      );
      expect(pixiv.canonicalSourceUrl?.("https://pixiv.net/artworks/146072324")).toBe(
        "https://www.pixiv.net/artworks/146072324",
      );
      expect(pixiv.canonicalSourceUrl?.("http://www.pixiv.net/en/artworks/146072324")).toBe(
        "http://www.pixiv.net/artworks/146072324",
      );
    });

    it("should strip query, hash and trailing slash", () => {
      expect(pixiv.canonicalSourceUrl?.("https://www.pixiv.net/en/artworks/146072324?i=2#manga")).toBe(
        "https://www.pixiv.net/artworks/146072324",
      );
      expect(pixiv.canonicalSourceUrl?.("https://www.pixiv.net/artworks/146072324/")).toBe(
        "https://www.pixiv.net/artworks/146072324",
      );
    });

    it("should keep an already canonical url unchanged", () => {
      const url = "https://www.pixiv.net/artworks/146072324";
      expect(pixiv.canonicalSourceUrl?.(url)).toBe(url);
      expect(pixiv.canonicalSourceUrl?.("https://www.pixiv.net/users/12345")).toBe(
        "https://www.pixiv.net/users/12345",
      );
    });

    it("should leave non-post pixiv pages unchanged", () => {
      // A tag page ending in /artworks anchors no post id.
      expect(pixiv.canonicalSourceUrl?.("https://www.pixiv.net/en/tags/R-18/artworks")).toBe(
        "https://www.pixiv.net/en/tags/R-18/artworks",
      );
      // User subpages anchor no numeric profile id as the last segment.
      expect(pixiv.canonicalSourceUrl?.("https://www.pixiv.net/en/users/someone/bookmarks")).toBe(
        "https://www.pixiv.net/en/users/someone/bookmarks",
      );
      // A bare locale root, bookmark pages and sketch paths are not posts.
      expect(pixiv.canonicalSourceUrl?.("https://www.pixiv.net/en")).toBe("https://www.pixiv.net/en");
      expect(pixiv.canonicalSourceUrl?.("https://www.pixiv.net/bookmark.php")).toBe(
        "https://www.pixiv.net/bookmark.php",
      );
      expect(pixiv.canonicalSourceUrl?.("https://www.pixiv.net/sketch/123")).toBe(
        "https://www.pixiv.net/sketch/123",
      );
    });

    it("should leave other hosts unchanged", () => {
      // The pximg CDN and subdomains other than www are not page hosts.
      expect(pixiv.canonicalSourceUrl?.("https://i.pximg.net/img-master/img/2024/01/01/00/00/00/1_p0.png")).toBe(
        "https://i.pximg.net/img-master/img/2024/01/01/00/00/00/1_p0.png",
      );
      expect(pixiv.canonicalSourceUrl?.("https://sketch.pixiv.net/items/1")).toBe("https://sketch.pixiv.net/items/1");
      expect(pixiv.canonicalSourceUrl?.("https://x.com/a/status/1")).toBe("https://x.com/a/status/1");
    });
  });

  describe("canonicalProfileUrl", () => {
    it("should strip the locale segment from profile urls", () => {
      expect(pixiv.canonicalProfileUrl?.("https://www.pixiv.net/en/users/12345")).toBe(
        "https://www.pixiv.net/users/12345",
      );
      expect(pixiv.canonicalProfileUrl?.("https://pixiv.net/ja/users/12345")).toBe(
        "https://www.pixiv.net/users/12345",
      );
    });

    it("should strip query, hash and trailing slash from profile urls", () => {
      expect(pixiv.canonicalProfileUrl?.("https://www.pixiv.net/en/users/12345/?tab=illustrations#x")).toBe(
        "https://www.pixiv.net/users/12345",
      );
    });

    it("should leave artwork urls and foreign urls alone", () => {
      // The profile hook claims profile urls only.
      expect(pixiv.canonicalProfileUrl?.("https://www.pixiv.net/en/artworks/146072324")).toBe(
        "https://www.pixiv.net/en/artworks/146072324",
      );
      expect(pixiv.canonicalProfileUrl?.("https://x.com/a")).toBe("https://x.com/a");
    });
  });

  describe("registry", () => {
    it("should canonicalize pixiv urls via canonicalizeSourceUrl", () => {
      expect(canonicalizeSourceUrl("https://www.pixiv.net/en/artworks/146072324")).toBe(
        "https://www.pixiv.net/artworks/146072324",
      );
      expect(canonicalizeSourceUrl("https://www.pixiv.net/en/users/12345")).toBe(
        "https://www.pixiv.net/users/12345",
      );
    });

    it("should canonicalize pixiv profile urls via canonicalizeProfileUrl", () => {
      expect(canonicalizeProfileUrl("https://www.pixiv.net/en/users/12345")).toBe(
        "https://www.pixiv.net/users/12345",
      );
    });

    it("should pass urls through that no adapter canonicalizes", () => {
      expect(canonicalizeSourceUrl("https://example.com/a")).toBe("https://example.com/a");
      expect(canonicalizeProfileUrl("https://example.com/a")).toBe("https://example.com/a");
    });
  });
});
