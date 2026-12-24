import { describe, expect, it } from "vitest";
import bilibili from "./bilibili";

describe("bilibili site adapter", () => {
  it("should declare the page hosts of the neo-scraper Bilibili engine", () => {
    // Host data copied from neo-scraper src/engines/Bilibili.ts @ 96cf8d6.
    expect(bilibili.hosts).toEqual(["bilibili.com"]);
  });

  it("should match page urls on bilibili hosts including subdomains", () => {
    expect(bilibili.matchUrl.test("https://www.bilibili.com/opus/781877901453688913")).toBe(true);
    expect(bilibili.matchUrl.test("https://space.bilibili.com/33715929/upload/opus")).toBe(true);
    expect(bilibili.matchUrl.test("https://m.bilibili.com/opus/781877901453688913")).toBe(true);
    expect(bilibili.matchUrl.test("https://bilibilicom.example/opus/1")).toBe(false);
  });

  it("should carry the opus family for source dedup", () => {
    expect(bilibili.sourceFamilies).toEqual([
      {
        hosts: ["bilibili.com"],
        idPath: /\/opus\/\d+$/,
      },
    ]);
  });

  it("should scope the bilibili referer rule to the bilibili cdns", () => {
    // Failure mode: a wildcard host pattern would rewrite Referers for
    // lookalike hosts, and a web-page-initiated rule would alter user traffic.
    const rule = bilibili.refererRule!;
    expect(rule.referer).toBe("https://www.bilibili.com/");
    expect(rule.extensionInitiatedOnly).toBe(true);
    expect(rule.urlPattern.test("https://i0.hdslb.com/bfs/new_dyn/x.png")).toBe(true);
    // Older dynamics host on album.biliimg.com.
    expect(rule.urlPattern.test("https://album.biliimg.com/bfs/new_dyn/x.png")).toBe(true);
    expect(rule.urlPattern.test("https://hdslb.com.evil.example/x.png")).toBe(false);
    expect(rule.urlPattern.test("https://biliimg.com.evil.example/x.png")).toBe(false);
    expect(rule.requestDomains).toEqual(["hdslb.com", "biliimg.com"]);
  });
});
