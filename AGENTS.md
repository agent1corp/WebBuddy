# WebBuddy - agent context

This file is loaded automatically for every agent whose working directory is inside
this repository. It is the durable handoff between sessions. Read `README.md` for the
user-facing documentation and `AGENTS.local.md` (if present) for machine-specific
state. Keep the "Current state" section accurate whenever you ship a change.

## Current state

- Version: **0.1.3** (`manifest.json`), the latest release.
- Released: tag **v0.1.3** (`307d7a8`) is the latest, with **v0.1.2** (`325043f`) and
  **v0.1.1** (`72dfebb`) behind it on `feat/v0.1.1`; `main` follows the same line
  (fast-forwarded from the v0.1.0 base `9382e67`). History: `669a8ac` verified drivers +
  Claude, `fccf0e0` scroll order, `0972738` virtualised reconcile window, `325043f`
  v0.1.2 finalize, `307d7a8` v0.1.3 driver defaults.
- **Superseded and removed:** v0.2.0-v0.5.2 was replaced by the separate
  **WebBuddyPlus** repo (v0.0.1+). On 2026-12-12 its `feat/v0.2.0`...`feat/v0.5.2`
  branches and its `v0.2.0`...`v0.5.2` tags were deleted from origin and from this
  clone (reflog expired + `gc --prune=now`). That line is not recoverable here - use
  WebBuddyPlus if you need it.
- v0.1.2 delivered: 22 drivers / 37 host patterns; the catalog now holds the selectors
  the maintainer verified against logged-in live DOMs (promoted from
  `chrome.storage.local` `webbuddy:drivers` overrides, 2026-12-12). Grok, You.com and
  Hugging Face ship `disabled`; Poe stays `best-effort`. New icons rendered from the
  updated `logo_raw.png`; README screenshots removed (demo video pending).
- v0.1.3 delivered: driver defaults in the UI. *Save to default* stores the edited
  driver as that provider's baseline (`chrome.storage.local` key
  `webbuddy:driverDefaults`), *Reset to default* resets **only the selected provider**
  (renamed from "Reset to defaults"), and *Clear saved default* returns to the shipped
  driver. Resolution is shipped default -> saved default -> live override.
- Remote: `git@github.com:agent1corp/WebBuddy.git`
- Build: `python build.py` -> **80 checks**, artifact `dist/WebBuddy-v0.1.3.zip`
  (git-ignored)
- Next milestone: **v0.1.4 / v0.2.0** (scope not defined; ask the user first).

## Start-of-session checklist

1. `git status --short --branch` and `git log -1 --oneline`; ask before touching
   uncommitted work.
2. Read this file, then `README.md`; read `AGENTS.local.md` if it exists.
3. Run `python build.py` to confirm the baseline (80 checks).
4. Ask the user what the next release must contain. Do not invent scope from the backlog.
5. Create a branch: `git switch -c feat/v0.1.4` (or `release/v0.1.4`).

## Product

Manifest V3 Chrome extension that captures the user's own webchat turns into local JSON
files, one deterministic file per conversation URL, kept in sync with DOM edits,
deletions and virtualised scrolling. 22 provider drivers ship (ChatGPT, DeepSeek, Z.ai,
Claude, Gemini, Copilot, Perplexity, Mistral, Kimi, Qwen, Doubao, Yuanbao, ChatGLM,
Spark, Tiangong, ERNIE, MiniMax, Meta AI enabled; Grok / You.com / Hugging Face
disabled; Poe best-effort). No network calls, no credentials, no cloud: the content
script reads the rendered DOM, the service worker reconciles and writes via the File
System Access API.

## Architecture

| Path | Role |
| --- | --- |
| `manifest.json` | MV3 declaration, host permissions, icons, content scripts |
| `background.js` | Service worker: routing, reconcile orchestration, disk writes, status/badge |
| `content.js` | DOM extraction, role/parts logic, MutationObserver, SPA URL tracking |
| `lib/drivers.js` | Core drivers (ChatGPT / DeepSeek / Z.ai), normalisation, validation |
| `lib/driver-catalog.js` | The other 19 drivers with `status: verified / disabled / best-effort` |
| `lib/naming.js` | Canonical URL, conversation key, deterministic file name |
| `lib/reconcile.js` | Pure CRUD diff, tombstones, content parts |
| `lib/settings.js` | Settings, driver overrides, run status |
| `lib/store.js` | `chrome.storage.local` conversations + index (serialised writes) |
| `lib/archive.js` | File System Access writes/reads, IndexedDB folder handle, permissions |
| `popup.html/js` | Archive health, conversation list, export |
| `options.html/js` | Folder picker, settings, driver editor, dry-run tester, DOM dump |
| `tests/` | Node tests + DOM simulation; `browser-smoke.mjs` is optional |
| `build.py` | Manifest/HTML/import/syntax validation, tests, deterministic zip |

## Data contract (schemaVersion 2)

One JSON file per conversation, stored under `<archive root>/<subfolder>/`:

- `messages[]`: `{ id, role, content, index, hash, createdAt, updatedAt, editedAt?, domId?, parts? }`
- `content` is the **readable answer**: only the `text` parts joined with blank lines.
- `parts` is the full ordered timeline: `{ type: "text" | "thinking" | "tool" | "tool_result", text }`.
  Thinking/tool rows live only in `parts`; never put `[thinking]`/`[tool]` labels or
  reasoning into `content`.
- `tombstones[]`: `{ id, role, hash, deletedAt }` for removed turns.
- `lastChange`: stats of the most recent snapshot.
- Identity: provider DOM id, else content-derived `role-hash[-occurrence]`; edits match
  the same slot (index + role); reordered content matches by role + hash.

## Driver contract

Drivers are configuration, not code. Each driver supports:

- `selectors.message` - ordered candidates; the first selector that yields valid
  bubbles wins. Broad selectors can hide a role, so prefer `roleSelectors`.
- `selectors.role` / `roleAttribute` / `roleValues` / `roleMarkers` - role inference.
- `roleSelectors: { user: [...], assistant: [...] }` - explicit roles; both sides are
  collected in one document-ordered pass.
- `contentParts: [{ selector, type } | { pattern, type }]` - typed blocks. `pattern`
  is a JS regex used for tool rows without stable class names (deepseek `Found/Read`).
- `selectors.content` - fallback text source when a node has no parts.
- `virtualized: true` - the provider renders only viewport-adjacent turns; missing
  turns are retained instead of tombstoned. **Trade-off:** deletions outside the
  rendered window are not detected.
- `streaming`, `roleFallback`, `debounceMs` - streaming detection and heuristics.

Layers: shipped default (`lib/*.js`) -> saved default (*Save to default*, storage key
`webbuddy:driverDefaults`, per provider) -> live override (*Save driver*, key
`webbuddy:drivers`). `buildDrivers(overrides, savedDefaults)` applies them in that order.
Saved defaults are profile-scoped; to ship one, copy the JSON into
`lib/driver-catalog.js` and cut a release.

Provider notes:

- **ChatGPT (2026 Codex UI)**: `[data-user-message-bubble="true"]` (user),
  `[data-chatgpt-assistant-response]` (assistant), `[data-response-body]` (id),
  `[data-markdown-text-style="assistant-message"]` (clean answer text, avoids the
  page's `ChatGPT said:` label). Virtualised.
- **DeepSeek**: `.ds-message` turns; `.ds-think-content` reasoning;
  `^(Found \\d+ web pages|Read \\d+ pages)` tool rows; final answer in
  `.ds-assistant-message-main-content`. Roles use `:has()`/`:not(:has())`.
  Virtual list.
- **Z.ai**: `.user-message` (text `[data-user-bubble="true"]`) and `.chat-assistant`
  turn roots; `.chat-markdown` text, `.toolCallTrace` tools, `Thought Process`
  disclosure selector. One message per assistant turn with parts. Virtualised.
- **Catalog (v0.1.2, verified on live DOMs)**: Claude, Gemini, Copilot, Perplexity,
  Mistral, Kimi, Qwen, Doubao, Yuanbao, ChatGLM, Spark, Tiangong, ERNIE, MiniMax,
  Meta AI. Turn roots are `roleSelectors`; several use build-hashed class names
  (`.NFBnd3ht`, `.container-enLQFx`, `._question-line-break_1oxyl_5`,
  `.container-h3Yzeb`, the Mistral/`.tg-md-container`/`.text-accent-on-surface` ones)
  and will drift when the provider re-ships CSS. Gemini's verified driver has
  `contentParts: []` and relies on `selectors.content`.
- **Disabled on purpose**: Grok, You.com, Hugging Face (tested, capture did not hold
  up). Poe was never verified (best-effort). Re-enable from Options once fixed.

## Build and test

```bash
python build.py            # 80 checks + dist/WebBuddy-v0.1.3.zip
python build.py --skip-tests
node tests/run.mjs         # 45 core checks
node tests/background.test.mjs  # 21 checks (mocked chrome.*)
node tests/content.test.mjs     # 14 checks (real content.js on simulated DOM)
node tests/browser-smoke.mjs    # optional headless Chrome, not in build.py
```

The build validates manifest references, HTML/CSP/wiring, DOM ids, relative imports,
service-worker scope (no page globals), JS syntax, tests, and re-opens the zip.

## Versioning checklist

When cutting a release (for example v0.2.0), update **all** of these consistently:

1. `manifest.json` -> `version`
2. `popup.html` and `options.html` -> visible `vX.Y.Z`
3. `background.js` and `popup.js` -> `generator: "WebBuddy vX.Y.Z"`
4. `README.md` -> title, badges (`version`, test count), provider notes, zip name
5. `lib/drivers.js` header comment (minor)
6. `python build.py`; confirm test count and zip name/hash
7. If the archive format changes, bump `schemaVersion` and document the migration
   (existing v2 files must be read or converted, not silently overwritten)
8. Commit + push the release branch and tag if requested

## Working agreements

- Keep provider-specific DOM details in `lib/drivers.js` (core) or
  `lib/driver-catalog.js` (everything else); do not add provider hacks to
  `content.js`, `background.js` or the UI.
- Preserve the `parts`/`content` contract above; it is what makes all providers
  consistent and export-friendly.
- User-curated artwork is authoritative: `logo_raw.png`, `icon.png`, `snapshot_*.PNG`.
  Do not overwrite or regenerate them unless the user asks. When the user updates
  `logo_raw.png`, crop the square tile to `icon.png` and re-render
  `icons/icon{16,32,48,128,256}.png` from it (Pillow LANCZOS).
- The README no longer embeds screenshots (the user is replacing them with a demo
  video); keep it that way until the user supplies one.
- Keep `LICENSE` (remote initial commit); do not remove it.
- Never commit `dist/`, `raw_images/`, `AGENTS.local.md`, dependencies or OS noise.
- Use `git status`/`git diff` review before committing; run `python build.py` first.
- Do not push to `main` directly unless the user asks; work on `feat/*` or `release/*`.
- No secrets in the repository or in driver configs.

## Known limitations and open issues

- Collapsed reasoning/tool disclosures expose only labels/summaries in the DOM until
  the user expands them; the capture cannot see hidden bodies.
- Virtualised providers keep unseen turns; a user deletion far off-screen is not
  detected (tombstone trade-off). `reconcileWindow` only tombstones turns strictly
  between two visible anchors.
- Several verified catalog selectors are build-hashed class names and will drift
  (see Driver contract); Grok / You.com / Hugging Face ship disabled for that reason.
- ChatGPT's older markup (`data-message-author-role`, `conversation-turn`) is retained
  only as a fallback; the current UI is the 2026 data-attribute DOM.
- The archive root chosen during local testing was the `WebBuddy` subfolder inside
  `Z:\A1CorpArchive`, so local files may be nested one level deeper; the extension
  supports changing the folder/subfolder in Settings.
- Local driver overrides are stored in `chrome.storage.local` under `webbuddy:drivers`
  (LevelDB `Local Extension Settings/<id>`); saved defaults under
  `webbuddy:driverDefaults`. v0.1.2 promoted the maintainer's overrides into the
  shipped defaults, so existing overrides match the shipped drivers. Neither key is
  shared between profiles or machines.
- `tests/browser-smoke.mjs` needs an unsandboxed shell and Chrome; it is excluded from
  the build pipeline.

## Next-release candidates (confirm with the user first)

- Auto-expand collapsed disclosures before capture (opt-in).
- Smarter virtualisation/deletion detection (gap heuristic).
- Markdown/HTML export variants.
- Localisation (UI/README) and store packaging polish.
- Selector fixtures for provider regression tests.

## Definition of done for a release

- `python build.py` green; tests updated where behaviour changed.
- Version references consistent (checklist above); README accurate (brand assets match
  the shipped icons; no screenshot embeds until the demo video lands).
- `git status` clean on the release branch; commit message describes the upgrade.
- Push to GitHub; report the commit, artifact name and SHA-256 to the user.
