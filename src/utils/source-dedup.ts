import { sourceUrlFamilies } from "~/sites";
import { LOCALE_PATH_SEGMENTS, samePostInFamily } from "~/sites/identity";

function parseUrl(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

function stripWww(host: string): string {
  return host.replace(/^www\./, "");
}

/**
 * Normalizes a url for dedup comparison: lowercases the host, strips a leading
 * "www.", strips hash and query, drops a locale path segment directly after the
 * host and trims trailing slashes. Returns the input unchanged if it is not a
 * parsable absolute url.
 */
export function normalizeSourceUrl(url: string): string {
  const parsed = parseUrl(url);
  if (!parsed) return url;

  const host = stripWww(parsed.hostname.toLowerCase());
  const segments = parsed.pathname.split("/").filter((s) => s != "");
  // Only strip a locale in front of other segments; "/en" alone might be a real page.
  if (segments.length > 1 && LOCALE_PATH_SEGMENTS.has(segments[0].toLowerCase())) {
    segments.shift();
  }
  return segments.length > 0 ? `${host}/${segments.join("/")}` : host;
}

/**
 * Returns true if both urls refer to the same post: either they normalize to the
 * same url, or their hosts belong to the same site family, both urls carry the
 * post id as their last path segment and those ids match.
 */
export function urlsReferToSamePost(urlA: string, urlB: string): boolean {
  if (normalizeSourceUrl(urlA) == normalizeSourceUrl(urlB)) return true;

  const parsedA = parseUrl(urlA);
  const parsedB = parseUrl(urlB);
  if (!parsedA || !parsedB) return false;

  const hostA = stripWww(parsedA.hostname.toLowerCase());
  const hostB = stripWww(parsedB.hostname.toLowerCase());
  const pathA = parsedA.pathname;
  const pathB = parsedB.pathname;

  return sourceUrlFamilies.some((family) => samePostInFamily(family, hostA, pathA, hostB, pathB));
}

/**
 * True when the url is a post permalink of a known site family. Family hosts
 * mark sites with distinct listing pages (timelines, media tabs) whose urls
 * are never post sources: an engine that fails to resolve the post leaves the
 * source empty and pageUrl at the listing url, and appending it would attach
 * the wrong attribution to the upload. Hosts without family info keep the
 * append behavior - there, the page url IS the post page.
 */
function isPostPermalink(url: string): boolean {
  const parsed = parseUrl(url);
  if (!parsed) return true;

  const host = stripWww(parsed.hostname.toLowerCase());
  const families = sourceUrlFamilies.filter((family) => family.hosts.includes(host));
  if (families.length == 0) return true;

  return families.some(
    (family) => family.idPath.test(parsed.pathname) || (family.idInPath?.test(parsed.pathname) ?? false),
  );
}

/**
 * Appends the page url to the source field if wanted, unless the source already
 * refers to the same post: engines often already emit the page url as source,
 * possibly in another locale/host/query variant.
 * The dedup check always runs, only appending is governed by addPageUrlToSource.
 * Family-site listing pages (e.g. x.com/<user>/media) are never appended: they
 * are not the picked post's page, so neither the empty-source fallback nor the
 * explicit setting may promote them to the source.
 */
export function appendPageUrlToSource(source: string, pageUrl: string, addPageUrlToSource?: boolean): string {
  // Engine-emitted posts always carry a source, but hand-shaped or foreign
  // data can omit it - treat a missing source as empty instead of throwing.
  source ??= "";
  if (source.split("\n").some((line) => urlsReferToSamePost(line, pageUrl))) return source;

  if (!isPostPermalink(pageUrl)) return source;

  if (addPageUrlToSource || source == "") {
    if (source != "") source += "\n";
    source += pageUrl;
  }
  return source;
}

/**
 * Merges the scraped source lines into the existing source, skipping lines that
 * already refer to the same post (see urlsReferToSamePost), so form variants of
 * an existing source (other locale/host/query) never produce duplicates.
 * With a canonicalize function, legacy variant lines are repaired while
 * merging: a stored line referring to the same post whose canonical form
 * equals a canonical-form scraped line's is rewritten to it, and further
 * canonical-equal stored lines are dropped (old scrapes could stack such
 * variants). Deliberate form variants whose canonical forms differ (e.g.
 * family hosts stored per browsed host) keep the stored lines untouched, and
 * the default identity canonicalizer reduces the repair to exact-line dedup.
 */
export function mergeSources(
  existingSource: string | undefined,
  scrapedSource: string,
  canonicalize: (url: string) => string = (x) => x,
): string {
  const existingLines = existingSource?.split(/\r?\n/) ?? [];
  const lines = [...existingLines];
  // Stored line indexes removed by the repair; deletions happen at the end so
  // the indexes stay valid while the loop compares against pre-existing lines.
  const dropped = new Set<number>();
  for (const line of scrapedSource.split(/\r?\n/)) {
    // Compare only against pre-existing lines: scraped companion lines of the
    // dual-line source format (browsed href + canonical) refer to the same post
    // and must not collapse each other when merging into an absent source.
    const samePost = existingLines
      .map((existing, i) => (!dropped.has(i) && urlsReferToSamePost(existing, line) ? i : -1))
      .filter((i) => i != -1);
    if (samePost.length == 0) {
      lines.push(line);
      continue;
    }
    // Repair candidates: same-post lines whose canonical form equals the
    // scraped line's. Only canonical-form scraped lines repair - the scraped
    // state reaching this merge is canonical (materialize canonizes before
    // merging), so the stored legacy variant is rewritten to it.
    const canonical = canonicalize(line);
    const variants = canonical == line ? samePost.filter((i) => canonicalize(existingLines[i]) == canonical) : [];
    if (variants.length > 0) {
      if (lines[variants[0]] != line) {
        lines[variants[0]] = line;
      }
      for (const i of variants.slice(1)) {
        dropped.add(i);
      }
    }
  }
  return lines.filter((_, i) => !dropped.has(i)).join("\n");
}
