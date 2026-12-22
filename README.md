# Szuru Importer

Chrome/Firefox extension which can import media from various sites into a [szurubooru](https://github.com/rr-/szurubooru) instance.

[<img src="./docs/screenshots/Default%20-%20Existing%20post%20found.png" width="500" />](./docs/screenshots/Default%20-%20Existing%20post%20found.png)

Fork of [neobooru/SzuruChrome](https://github.com/neobooru/SzuruChrome). Improvements compared to upstream:

- **Manifest V3 migration** for Chromium and Firefox, with per-browser referer handling for hotlink-protected CDNs (`declarativeNetRequest` session rules on Chromium, blocking `webRequest` on Firefox)
- **Context-menu element grabbing** — right-click any image/video/link to grab just that element; grabs are stashed and picked up by the popup when opened, and raw CDN URLs are rewritten to fetchable ones (page grabs are only offered on sites with a matching scraper)
- **Blur-proof popup state + side panel** — everything in the popup (grabbed posts, edits, staged tags, upload results) survives the popup's focus-loss close and is restored on reopen, unless the source tab navigated/closed or a new right-click grab replaces it. The popup can also pop out into the browser's side panel (Chromium) / sidebar (Firefox), which stays open while you browse
- **Site adapter registry** covering all 22 [neo-scraper](https://github.com/simpleblackshirt/neo-scraper) engines, with source dedup across host-site families (e.g. weibo/sinaimg)
- **New engines via the neo-scraper fork**: Lofter, Weibo, Xiaohongshu, plus Bluesky tags — and engine accuracy fixes across Twitter, Pixiv, Weibo, Xiaohongshu, Lofter, and Bluesky
- **Tag handling**: tag categories filled from the backend so known tags show colored, plus an optional setting to replace existing aliases with primary tag names. New tags can be staged with a category and implications via a creation card right when they are added - the tag is only created on the server when the post is actually saved (never as an orphan), born with the chosen category/implications (which are also added to the post as regular tags), and degrades to plain stock behavior when tag-creation permission is missing
- **Faster tag/pool autocomplete**: queries are debounced (250 ms) and in-flight requests cancelled, inputs up to 2 characters search as a prefix (`ha*`) while longer ones search as a substring (`*hair*` — the expensive shape for the backend), and a typed `*` is always passed through verbatim so `*hair*` / `lo*hair` do explicit wildcard searches. Also fixes a crash when typing a stray `%`. Tag categories can be deprioritized in the settings, sorting e.g. artist tags to the bottom of the dropdown
- **Pure-keyboard workflow**: the whole popup loop is keyboard-driven - import & advance, safety cycling, post switching, keep-tags toggle, chip-style Backspace removal, creation-card dismissal via Backspace, Tab-to-accept in the autocomplete, and a `?` cheat sheet
- **Refactoring and package updates**: composables extracted from the popup (grab/upload/tag counts/similar search/content info/merge changeset), ESLint 10 flat config, PrimeVue 5, Pinia 4, Vitest 5, and dependency majors across the board

The functionality of most of the supported websites not mentioned above has not been checked so there might be things in need of fixing that aren't fixed yet.

## Keyboard workflow

The popup is built to be driven entirely from the keyboard. `Ctrl+Shift+U` (a browser command, rebindable in the browser's extension shortcut settings) opens it with the tag input focused. Press `?` anywhere outside a text field for an in-popup cheat sheet.

| Keys                                  | Action                                                                                                                 |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `Ctrl+Enter`                          | Import the selected post (merge page: merge changes)                                                                   |
| `Ctrl+Shift+Enter`                    | Import and advance to the next grabbed post; closes the popup after the last one                                       |
| `s · Ctrl+S`                          | Cycle safety safe → sketchy → unsafe                                                                                   |
| `,` / `.` · `Ctrl+,` / `Ctrl+.`       | Previous / next grabbed post                                                                                           |
| `k · Ctrl+K`                          | Toggle "keep tags between posts"                                                                                       |
| `m · Ctrl+M`                          | Merge into the exact/similar post when one was found                                                                   |
| `i · Ctrl+I`                          | Merge page: toggle which image to keep                                                                                 |
| `/`                                   | Focus the tag input                                                                                                    |
| `↑` / `↓`                             | Move in the autocomplete dropdown                                                                                      |
| `PageUp` / `PageDown`, `Home` / `End` | Jump 5 rows / to the ends of the dropdown                                                                              |
| `Tab`                                 | Accept the highlighted suggestion and keep typing                                                                      |
| `Backspace`                           | Empty tag input: dismiss the pending new-tag card (without adding); otherwise remove the last tag / pool / implication |
| `Esc`                                 | Dismiss the popup (never intercepted by the extension)                                                                 |
| `? · Ctrl+H`                          | Toggle the shortcut cheat sheet                                                                                        |

Single-key shortcuts never fire while you are typing in a text field. The merge page shares `s`, `i`, `/`, `Tab`, `Backspace` and the `Esc` behavior; it has no post switching or upload-and-advance. Note: Escape is deliberately never intercepted by the extension - it always dismisses the popup on both engines (Firefox does not even deliver the key to extension popups, see [bugzilla 1443758](https://bugzilla.mozilla.org/show_bug.cgi?id=1443758)). Dismissing a pending new-tag card therefore lives on `Backspace`.

All single-key actions also have `Ctrl` variants (`Ctrl+S`, `Ctrl+,` / `Ctrl+.`, `Ctrl+K`, `Ctrl+M`, `Ctrl+I`, `Ctrl+H`) that fire while a text field has focus, so acting on a post never requires leaving the tag input.

## Popup state across opens (and the side panel)

Browsers force-close an action popup whenever it loses focus. The popup therefore mirrors its whole state into in-memory session storage while it is open, and **restores it on reopen instead of re-scraping** — grabbed posts, your tag/safety/source edits, staged tags, similar-post results and upload banners all come back exactly as you left them.

The restored info is only offered while it is still fresh: it clears when a grabbed source tab navigates or closes, and a new grab always replaces it (toolbar/shortcut re-grabs the tab; right-clicking an element re-grabs that element). The `Re-grab` button next to the post selector forces a fresh scrape without touching the URL.

The panel icon in the "Basic info" header pops the same UI out into the side panel (Chromium) / sidebar (Firefox). Unlike the popup, the panel stays open while you click away or switch tabs — until you close it — and stays in sync with the popup if both are open. This is a per-session pop-out: the toolbar button, the shortcut and the context menu keep opening the popup. State lives in `storage.session`, so it never touches disk and is gone after a browser restart.

## Supported sites

Scraping is provided by [neo-scraper](https://github.com/simpleblackshirt/neo-scraper); see its [supported sites table](https://github.com/simpleblackshirt/neo-scraper#supported-sites) for the full site/feature list (22 engines plus a fallback that grabs the largest image or video on the page).

## Installation

### Firefox

Download the signed .xpi from the [release tab](./releases) and install it manually (about:addons → gear icon → "Install Add-on From File..."). Builds are signed on the unlisted channel and do not update automatically.

### Chrome

Download the .zip from the [release tab](./releases) and load it via [Chrome's "Load unpacked extension"](https://developer.chrome.com/docs/extensions/mv3/getstarted/#unpacked). Check [this Stack Overflow answer](https://stackoverflow.com/a/38011386) if you want to get rid of the developer extension popup.

## Build/debug

```sh
# Install node modules
pnpm install

# Live dev build (watch)
pnpm dev

# Production build
pnpm build
```

After this you can load them in your browser.  
Chrome: `chrome://extensions/` → "Load unpacked" → Select the `./extension` folder  
Firefox: `about:debugging` → "Load Temporary Add-on..." → Select `./extension/manifest.json`

> **Build variant note:** `scripts/manifest.ts` loads `.env`, so on a machine with `SZ_GECKO_ID` set a bare
> `pnpm build` produces the **gecko** variant (gecko id + `webRequestBlocking`). For a clean Chromium build,
> shadow it: `$env:SZ_GECKO_ID=''; pnpm build`. CI/packaging for Chrome must do the same.

### Local neo-scraper development

`neo-scraper` is installed from GitHub (`github:simpleblackshirt/neo-scraper#master`) and pinned by commit in `pnpm-lock.yaml`; bump it with `pnpm update neo-scraper`. To develop against a local checkout:

```sh
pnpm link ../neo-scraper   # node_modules/neo-scraper now points at the sibling checkout
pnpm build                 # embeds your local dist (keep it fresh: pnpm build / pnpm watch in neo-scraper)
pnpm unlink neo-scraper    # before committing anything here
```

While linked, pnpm records an `overrides` entry in `pnpm-workspace.yaml`/`pnpm-lock.yaml` which must never be committed — the pre-commit hook blocks such commits (bypass with `--no-verify` if ever truly intended). Hooks are not active on fresh clones; activate them with:

```sh
git config core.hooksPath .githooks
```

### Dev notes (MV3)

`pnpm dev` runs three things at once: manifest/HTML preparation, a Vite dev server on `http://localhost:3303` serving popup and options, and parallel watch builds for content script + background. Pair it with `pnpm start:chromium` / `pnpm start:firefox` (web-ext) to auto-reload the extension on rebuilds.

- **Popup / options** hot-swap via dev-server HMR (Firefox needs a temporary add-on load and 147+ for it).
- **Background** has no HMR: an MV3 background cannot load its script from the dev server, so it's a plain rebuilt file — reload via web-ext or manually.
- The dev server port (3303, overridable via `PORT`) is **strict**: `pnpm dev` fails if it's occupied. The extension's dev stubs hardcode the port, so a silent fallback to another port would leave the popup loading stale code from the old server. After switching between `pnpm build` and `pnpm dev`, reload the add-on (web-ext auto-reload, the `r` key, or about:debugging → Reload) — the manifest content itself differs between the two modes.
- **Content scripts** are rebuilt on change and reinjected into every page on navigation by a dev-only hook (`src/background/contentScriptHMR.ts`), so a page reload picks them up.

For the background's referer/runtime design (DNR session rules on Chromium vs. blocking webRequest on Firefox), see `docs/plan/20261015-mv3-migration/t3-mv3-background-runtime.md`.

See [the developer notes](https://github.com/neobooru/SzuruChrome/wiki/Developer-notes) for more information.
