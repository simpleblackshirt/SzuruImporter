import { hostsToMatchUrl, type SourceUrlFamily } from "./identity";
import type { SiteAdapter } from "./index";

// Page hosts scraped by the neo-scraper Xiaohongshu engine (its supportedHosts).
// Host data copied from neo-scraper src/engines/Xiaohongshu.ts @ efcea42.
const hosts = ["xiaohongshu.com", "rednote.com"];

// The same note is served on xiaohongshu.com and rednote.com with different
// path layouts. The idPath anchors the note id as the last path segment, so
// the profile-modal note url (/user/profile/<uid>/<noteId>) keeps the note id
// as the anchored last segment.
const sourceFamilies: SourceUrlFamily[] = [
  {
    hosts: ["xiaohongshu.com", "rednote.com"],
    idPath: /\/(explore|note|discovery\/item|user\/profile\/[^/]+)\/[^/]+$/,
  },
];

// Profile urls are stored per browsed host: the same account id is served
// on xiaohongshu.com and rednote.com alike, and the engine emits the url
// cleanly (browsed host, no params) on every scrape path. Legacy
// descriptions still carry tokened variants captured from overlay author
// links, so canonicalization strips the params and keeps the host - the
// repair in tagFixup recognizes those as the same profile line and
// rewrites them in place.
function canonicalProfileUrl(url: string): string {
  const match = /^(https?:\/\/(?:www\.)?(?:xiaohongshu|rednote)\.com\/user\/profile\/[a-f0-9]+)\/?(?:[?#].*)?$/.exec(url);
  return match ? match[1] : url;
}

const xiaohongshu: SiteAdapter = {
  id: "xiaohongshu",
  hosts,
  matchUrl: hostsToMatchUrl(hosts),
  sourceFamilies,
  canonicalProfileUrl,
};

export default xiaohongshu;
