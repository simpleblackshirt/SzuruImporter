import { hostsToMatchUrl, type SourceUrlFamily } from "./identity";
import type { RefererRule, SiteAdapter } from "./index";

// Page hosts scraped by the neo-scraper Bilibili engine (opus detail pages on
// any subdomain, the space upload/opus gallery on space.bilibili.com).
// Host data copied from neo-scraper src/engines/Bilibili.ts @ 96cf8d6.
const hosts = ["bilibili.com"];

// The same opus post is reachable on several bilibili hosts and via
// protocol-relative gallery permalinks; the idPath anchors the opus id as the
// last path segment of the canonical /opus/<id> layout.
const sourceFamilies: SourceUrlFamily[] = [
  {
    hosts,
    idPath: /\/opus\/\d+$/,
  },
];

// The bilibili media CDNs (hdslb.com and biliimg.com - older dynamics host
// on album.biliimg.com) 403 requests carrying a foreign Referer (no referer
// and the bilibili referer both work). Extension pages may attach their own
// origin as Referer, so the rule pins the bilibili one - the same value the
// engine declares on its posts.
const biliMediaUrlRegex = /^https?:\/\/([^/]+\.)?(hdslb|biliimg)\.com\//;

const bilibili: SiteAdapter = {
  id: "bilibili",
  hosts,
  matchUrl: hostsToMatchUrl(hosts),
  refererRule: {
    urlFilter: [
      "*://*.hdslb.com/*",
      "*://hdslb.com/*",
      "*://*.biliimg.com/*",
      "*://biliimg.com/*",
    ],
    urlPattern: biliMediaUrlRegex,
    requestDomains: ["hdslb.com", "biliimg.com"],
    referer: "https://www.bilibili.com/",
    // Attach the Referer only for requests initiated by our own extension
    // pages (background/popup) - never for requests from normal web browsing.
    extensionInitiatedOnly: true,
  } satisfies RefererRule,
  sourceFamilies,
};

export default bilibili;
