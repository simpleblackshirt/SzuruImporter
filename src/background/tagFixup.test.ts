import { describe, expect, it } from "vitest";
import type { MicroTag, Tag, TagCategory } from "~/api/models";
import { canonicalizeProfileUrl } from "~/sites";
import { TagDetails } from "~/models";
import { candidateTagNames, computeTagUpdates, withProfileUrl } from "./tagFixup";
import type { ScrapedTagInfo } from "./tagFixup";

function postTag(names: string[], category: string): MicroTag {
  return { names, category, usages: 0 };
}

function instanceTag(names: string[], category: string, version = 1, description?: string): Tag {
  return {
    names,
    category,
    version,
    description,
    usages: 0,
    creationTime: new Date(),
    suggestions: [],
    implications: [],
  } as unknown as Tag;
}

function category(name: string, isDefault = false): TagCategory {
  return { name, version: 1, color: "#ffffff", usages: 0, default: isDefault };
}

// Legacy rednote profile lines carry tracking params (captured from overlay
// author links); canonicalization strips them, keeping the browsed host, so
// the repair recognizes them as the same profile.
const dirtyRednote =
  "https://www.rednote.com/user/profile/5a?xsec_token=ABNrj4EG-jQ4tsUgfSTYb_C3ECcTRtSt-4LcoaSVqafPw=&xsec_source=pc_note&channel_type=web_user_page";
const clean = "https://www.rednote.com/user/profile/5a";

describe("candidateTagNames", () => {
  it("returns szuru tags matching scraped tags with a category or profile url", () => {
    const scraped = [
      new TagDetails(["plain"], undefined),
      new TagDetails(["artist_tag"], "artist"),
      new TagDetails(["meta_tag"], undefined, undefined, "https://x.com/meta"),
    ];
    const postTags = [postTag(["plain"], "default"), postTag(["artist_tag"], "default"), postTag(["meta_tag"], "default")];

    expect(candidateTagNames(scraped, postTags)).toEqual(["artist_tag", "meta_tag"]);
  });

  it("matches via any of the szuru tag's names (aliases)", () => {
    const scraped = [new TagDetails(["alias"], "artist")];
    const postTags = [postTag(["primary", "alias"], "default")];

    expect(candidateTagNames(scraped, postTags)).toEqual(["primary"]);
  });

  // Regression: in the background the scraped tags are plain objects -
  // runtime messaging strips prototype members, so TagDetails' `name` getter
  // is gone. Matching must use the `names` array (the old code matched on
  // `name`, found nothing, and the whole fixup silently no-oped).
  it("works with deserialized (getter-less) scraped tags", () => {
    const scraped: ScrapedTagInfo[] = [
      { names: ["artist_tag"], category: "artist", profileUrl: "https://x.com/artist" },
      { names: ["plain"] },
    ];
    const postTags = [postTag(["artist_tag"], "default"), postTag(["plain"], "default")];

    expect(candidateTagNames(scraped, postTags)).toEqual(["artist_tag"]);
  });
});

describe("withProfileUrl", () => {
  it("sets the url when the description is empty", () => {
    expect(withProfileUrl(undefined, "https://x.com/a")).toBe("https://x.com/a");
    expect(withProfileUrl("", "https://x.com/a")).toBe("https://x.com/a");
    expect(withProfileUrl("  ", "https://x.com/a")).toBe("https://x.com/a");
  });

  it("appends the url to an existing description on a new line", () => {
    expect(withProfileUrl("The artist.", "https://x.com/a")).toBe("The artist.\nhttps://x.com/a");
  });

  it("keeps a description that already has the url as a whole line", () => {
    expect(withProfileUrl("The artist.\nhttps://x.com/a", "https://x.com/a")).toBeUndefined();
    // Trailing whitespace on the line does not defeat the match.
    expect(withProfileUrl("https://x.com/a  ", "https://x.com/a")).toBeUndefined();
    expect(withProfileUrl("a\r\nhttps://x.com/a\r\nb", "https://x.com/a")).toBeUndefined();
  });

  it("still appends when the url only appears inside another line", () => {
    expect(withProfileUrl("see https://x.com/a for more", "https://x.com/a")).toBe(
      "see https://x.com/a for more\nhttps://x.com/a",
    );
  });

  it("keeps a description whose url line only differs by trailing slashes", () => {
    // e.g. lofter blog urls written with a slash by szuru-ingest
    expect(withProfileUrl("The artist.\nhttps://x.com/a/", "https://x.com/a")).toBeUndefined();
    expect(withProfileUrl("The artist.\nhttps://x.com/a", "https://x.com/a/")).toBeUndefined();
    // only whole-line matches count — this is not a trailing-slash check
    expect(withProfileUrl("see https://x.com/a/ for more", "https://x.com/a")).toBe(
      "see https://x.com/a/ for more\nhttps://x.com/a",
    );
  });

  it("rewrites a legacy variant line to the clean url on the same host", () => {
    expect(withProfileUrl("The artist.\n" + dirtyRednote, clean, canonicalizeProfileUrl)).toBe(
      "The artist.\n" + clean,
    );
  });

  it("rewrites a legacy pixiv locale line to the bare profile url", () => {
    // The engine's DOM fallback emits profile urls as browsed, locale segment
    // included - canonicalization claims them as variants of the bare form.
    expect(
      withProfileUrl("The artist.\nhttps://www.pixiv.net/en/users/12345", "https://www.pixiv.net/users/12345", canonicalizeProfileUrl),
    ).toBe("The artist.\nhttps://www.pixiv.net/users/12345");
  });

  it("still no-ops on a trailing-slash-only difference", () => {
    expect(withProfileUrl("https://www.rednote.com/user/profile/5a/", clean, canonicalizeProfileUrl)).toBeUndefined();
  });

  it("keeps a description that already has the clean url line", () => {
    expect(withProfileUrl("The artist.\n" + clean, clean, canonicalizeProfileUrl)).toBeUndefined();
  });

  it("treats the other host as a distinct profile line (known tradeoff)", () => {
    // The engine's state path and overlay path are on whatever host was
    // browsed; a description can legitimately hold both hosts' lines.
    expect(withProfileUrl("https://www.xiaohongshu.com/user/profile/5a", clean, canonicalizeProfileUrl)).toBe(
      "https://www.xiaohongshu.com/user/profile/5a\n" + clean,
    );
  });

  it("collapses stacked variant lines into one clean line", () => {
    // Old scrapes could append a second variant when line dedup compared
    // urls verbatim (e.g. tokened overlay + clean state scrape).
    expect(withProfileUrl(dirtyRednote + "\n" + clean, clean, canonicalizeProfileUrl)).toBe(clean);
    expect(withProfileUrl("bio\n" + dirtyRednote + "\n" + clean + "\nmore", clean, canonicalizeProfileUrl)).toBe(
      "bio\n" + clean + "\nmore",
    );
  });

  it("appends the canonical url when no line refers to the profile", () => {
    expect(withProfileUrl("The artist.", clean, canonicalizeProfileUrl)).toBe("The artist.\n" + clean);
    // Non-matching profile lines of other sites stay untouched.
    expect(withProfileUrl("https://x.com/a", clean, canonicalizeProfileUrl)).toBe(
      "https://x.com/a\n" + clean,
    );
  });
});

describe("computeTagUpdates", () => {
  // A scraped artist tag carrying both a category and a profile url.
  const artist = scrapedTagWith("artist_tag", "artist", "https://x.com/artist");
  // A scraped tag whose category is the only scraped extra.
  const categorizedOnly = scrapedTagWith("artist_tag", "artist");

  function scrapedTagWith(name: string, category?: string, profileUrl?: string) {
    return new TagDetails([name], category, undefined, profileUrl);
  }

  it("re-categorizes default-category tags on an instance that renamed the default", () => {
    // Failure mode caught: the default category was hardcoded as "default",
    // so instances naming it e.g. "general" never got scraped categories.
    const instanceTags = [instanceTag(["artist_tag"], "general")];
    const categories = [category("general", true), category("artist")];

    const updates = computeTagUpdates(instanceTags, [categorizedOnly], categories);

    expect(updates).toEqual([{ name: "artist_tag", version: 1, category: "artist" }]);
  });

  it("re-categorizes default-category tags when the default is named 'default'", () => {
    const instanceTags = [instanceTag(["artist_tag"], "default")];
    const categories = [category("default", true), category("artist")];

    expect(computeTagUpdates(instanceTags, [categorizedOnly], categories)).toEqual([
      { name: "artist_tag", version: 1, category: "artist" },
    ]);
  });

  it("never touches tags already moved out of the default category", () => {
    const categories = [category("general", true), category("artist"), category("character")];
    const instanceTags = [
      instanceTag(["artist_tag"], "artist"),
      instanceTag(["other_tag"], "character"),
    ];

    expect(computeTagUpdates(instanceTags, [categorizedOnly, scrapedTagWith("other_tag", "artist")], categories)).toEqual([]);
  });

  it("skips categories the instance does not have", () => {
    const instanceTags = [instanceTag(["artist_tag"], "general")];
    const categories = [category("general", true)];

    expect(computeTagUpdates(instanceTags, [categorizedOnly], categories)).toEqual([]);
  });

  it("merges profile urls into the description regardless of category state", () => {
    const categories = [category("general", true), category("artist")];
    const instanceTags = [
      // New tag, still in default: category + description in one update.
      instanceTag(["artist_tag"], "general"),
      // Existing artist tag without a description: description-only update.
      instanceTag(["known_artist"], "artist", 3),
    ];
    const scraped = [
      artist,
      scrapedTagWith("known_artist", "artist", "https://x.com/known"),
    ];

    const updates = computeTagUpdates(instanceTags, scraped, categories);

    expect(updates).toEqual([
      { name: "artist_tag", version: 1, category: "artist", description: "https://x.com/artist" },
      { name: "known_artist", version: 3, description: "https://x.com/known" },
    ]);
  });

  it("merges profile urls into the description when matching via a non-primary alias", () => {
    // Failure mode caught: alias-matched tags only got their category synced.
    // The description fixup must behave the same as a primary-name match.
    const categories = [category("general", true), category("artist")];
    const instanceTags = [instanceTag(["primary", "artist_alias"], "artist", 4)];
    const scraped = [scrapedTagWith("artist_alias", "artist", "https://x.com/alias")];

    expect(computeTagUpdates(instanceTags, scraped, categories)).toEqual([
      { name: "primary", version: 4, description: "https://x.com/alias" },
    ]);
  });

  it("emits nothing when an alias-matched tag already has the profile url", () => {
    const categories = [category("general", true), category("artist")];
    const instanceTags = [instanceTag(["primary", "artist_alias"], "artist", 4, "bio\nhttps://x.com/alias")];
    const scraped = [scrapedTagWith("artist_alias", "artist", "https://x.com/alias")];

    expect(computeTagUpdates(instanceTags, scraped, categories)).toEqual([]);
  });

  it("emits nothing when neither category nor description change", () => {
    const categories = [category("general", true), category("artist")];
    const instanceTags = [instanceTag(["artist_tag"], "artist", 5, "bio\nhttps://x.com/artist")];

    expect(computeTagUpdates(instanceTags, [artist], categories)).toEqual([]);
  });

  it("ignores tags the post was not scraped with (e.g. implied tags)", () => {
    const categories = [category("general", true), category("artist")];
    const instanceTags = [instanceTag(["implied_tag"], "general")];

    expect(computeTagUpdates(instanceTags, [artist], categories)).toEqual([]);
  });

  it("matches scraped tags via any of the szuru tag's names", () => {
    const categories = [category("general", true), category("artist")];
    const instanceTags = [instanceTag(["primary", "artist_tag"], "general")];

    expect(computeTagUpdates(instanceTags, [categorizedOnly], categories)).toEqual([
      { name: "primary", version: 1, category: "artist" },
    ]);
  });

  // Regression companion to the candidateTagNames deserialization case: the
  // merge flow passes deserialized scraped tags through the same helper.
  it("works with deserialized (getter-less) scraped tags", () => {
    const categories = [category("general", true), category("artist")];
    const instanceTags = [instanceTag(["artist_tag"], "general", 2, "bio")];
    const scraped: ScrapedTagInfo[] = [
      { names: ["artist_tag"], category: "artist", profileUrl: "https://x.com/artist" },
    ];

    expect(computeTagUpdates(instanceTags, scraped, categories)).toEqual([
      { name: "artist_tag", version: 2, category: "artist", description: "bio\nhttps://x.com/artist" },
    ]);
  });

  it("rewrites legacy variant profile lines instead of stacking duplicates", () => {
    const categories = [category("general", true), category("artist")];
    const instanceTags = [
      instanceTag(["artist_tag"], "artist", 4, "bio\n" + dirtyRednote),
      instanceTag(["stacked"], "artist", 4, dirtyRednote + "\n" + clean),
    ];
    const scraped = [
      scrapedTagWith("artist_tag", "artist", clean),
      scrapedTagWith("stacked", "artist", clean),
    ];

    expect(computeTagUpdates(instanceTags, scraped, categories, canonicalizeProfileUrl)).toEqual([
      { name: "artist_tag", version: 4, description: "bio\n" + clean },
      { name: "stacked", version: 4, description: clean },
    ]);
  });

  it("canonicalizes the scraped profile url itself", () => {
    // Defense in depth: the engine emits canonical urls, but a scraped
    // variant must never reach a description verbatim.
    const categories = [category("general", true), category("artist")];
    const instanceTags = [instanceTag(["artist_tag"], "general")];

    expect(
      computeTagUpdates(instanceTags, [scrapedTagWith("artist_tag", "artist", dirtyRednote)], categories, canonicalizeProfileUrl),
    ).toEqual([{ name: "artist_tag", version: 1, category: "artist", description: clean }]);
  });

  it("repairs a stored pixiv locale profile line to the bare form", () => {
    // A description line captured from a /en/ browse is the same profile as
    // the bare url - the fixup rewrites it in place instead of stacking.
    const categories = [category("general", true), category("artist")];
    const instanceTags = [instanceTag(["artist_tag"], "artist", 6, "bio\nhttps://www.pixiv.net/en/users/12345")];
    const scraped = [scrapedTagWith("artist_tag", "artist", "https://www.pixiv.net/users/12345")];

    expect(computeTagUpdates(instanceTags, scraped, categories, canonicalizeProfileUrl)).toEqual([
      { name: "artist_tag", version: 6, description: "bio\nhttps://www.pixiv.net/users/12345" },
    ]);
  });
});
