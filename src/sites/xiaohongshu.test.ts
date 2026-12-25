import { describe, expect, it } from "vitest";
import xiaohongshu from "./xiaohongshu";

describe("xiaohongshu site adapter", () => {
  it("should declare the page hosts of the neo-scraper Xiaohongshu engine", () => {
    // Host data copied from neo-scraper src/engines/Xiaohongshu.ts @ efcea42.
    expect(xiaohongshu.hosts).toEqual(["xiaohongshu.com", "rednote.com"]);
  });

  it("should carry the note family for xiaohongshu/rednote source dedup", () => {
    // Relocated verbatim from the former utils POST_ID_FAMILIES entry.
    expect(xiaohongshu.sourceFamilies).toEqual([
      {
        hosts: ["xiaohongshu.com", "rednote.com"],
        idPath: /\/(explore|note|discovery\/item|user\/profile\/[^/]+)\/[^/]+$/,
      },
    ]);
  });

  it("should strip tracking params from profile urls, keeping the browsed host", () => {
    expect(
      xiaohongshu.canonicalProfileUrl?.(
        "https://www.rednote.com/user/profile/62df6cd2000000001f0050a4?channel_type=web_user_page&parent_page_channel_type=web_user_board&xsec_token=ABNrj4EG-jQ4tsUgfSTYb_C3ECcTRtSt-4LcoaSVqafPw=&xsec_source=pc_note",
      ),
    ).toBe("https://www.rednote.com/user/profile/62df6cd2000000001f0050a4");
    expect(xiaohongshu.canonicalProfileUrl?.("https://www.xiaohongshu.com/user/profile/5a?xsec_token=AB")).toBe(
      "https://www.xiaohongshu.com/user/profile/5a",
    );
    expect(xiaohongshu.canonicalProfileUrl?.("https://www.rednote.com/user/profile/5a/")).toBe(
      "https://www.rednote.com/user/profile/5a",
    );
  });

  it("should leave note urls and foreign urls alone", () => {
    // Note urls keep their token (they are the only usable note reference).
    expect(xiaohongshu.canonicalProfileUrl?.("https://www.xiaohongshu.com/explore/5a?xsec_token=AB")).toBe(
      "https://www.xiaohongshu.com/explore/5a?xsec_token=AB",
    );
    // The profile-modal note url anchors a note, not a profile.
    expect(xiaohongshu.canonicalProfileUrl?.("https://www.xiaohongshu.com/user/profile/5a/beef")).toBe(
      "https://www.xiaohongshu.com/user/profile/5a/beef",
    );
    expect(xiaohongshu.canonicalProfileUrl?.("https://x.com/a")).toBe("https://x.com/a");
  });
});
