import { hostsToMatchUrl, LOCALE_PATH_SEGMENTS } from "./identity";
import type { RefererRule, SiteAdapter } from "./index";

// Page hosts scraped by the neo-scraper Pixiv engine (its supportedHosts).
// Host data copied from neo-scraper src/engines/Pixiv.ts @ efcea42.
const hosts = ["pixiv.net"];

// Pixiv's i.pximg.net CDN answers 403 for image requests without a pixiv
// Referer (hotlink protection).
const pximgUrlRegex = /^https?:\/\/[^/]*\.pximg\.net\//;

/**
 * Builds a url canonicalizer for pixiv artwork/profile pages: the locale path
 * segment pixiv places after the host varies per browsed locale, so sources
 * and profile urls are stored locale-free (www.pixiv.net/<kind>/<numeric id>).
 * Only numeric artwork/profile ids canonicalize - tag pages, user subpages
 * and sketch/embed subdomains pass through, as does anything non-pixiv.
 */
function pixivCanonicalizer(kinds: string): (url: string) => string {
  const regex = new RegExp(
    `^(https?://)(?:www\\.)?pixiv\\.net/(?:(${[...LOCALE_PATH_SEGMENTS].join("|")})/)?(${kinds})/(\\d+)/?(?:[?#].*)?$`,
  );
  return (url: string): string => {
    const match = regex.exec(url);
    return match ? `${match[1]}www.pixiv.net/${match[3]}/${match[4]}` : url;
  };
}

const canonicalSourceUrl = pixivCanonicalizer("artworks|users");
const canonicalProfileUrl = pixivCanonicalizer("users");

const pixiv: SiteAdapter = {
  id: "pixiv",
  hosts,
  matchUrl: hostsToMatchUrl(hosts),
  refererRule: {
    urlFilter: ["*://*.i.pximg.net/*"],
    urlPattern: pximgUrlRegex,
    requestDomains: ["pximg.net"],
    referer: "https://pixiv.net/",
    // Attach the Referer only for requests initiated by our own extension
    // pages/background - never for requests from normal web browsing.
    extensionInitiatedOnly: true,
  } satisfies RefererRule,
  canonicalSourceUrl,
  canonicalProfileUrl,
};

export default pixiv;
