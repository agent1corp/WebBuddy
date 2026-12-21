# WebBuddy - agent context

This file is loaded automatically for every agent whose working directory is inside
this repository. It is the durable handoff between sessions. Read `README.md` for the
user-facing documentation and `AGENTS.local.md` (if present) for machine-specific
state. Keep the "Current state" section accurate whenever you ship a change.

## Current state

- Version: **0.2.0** (`manifest.json`) on local branch `feat/v0.2.0` (not pushed). The
  earlier v0.2.0 push (tag + branch) was rolled back on 2026-12-21 because the README demo
  video was not ready yet. The 13 clips in `12月21日/` are now combined into
  `demo/WebBuddy-v0.2.0-demo.mp4` and linked from the READMEs; re-tag and re-push next.
  `main` remains at `63fda89` (v0.1.3 + docs).
- v0.2.0 changes: the Archive folder section is removed. Chat history now lives only in a
  per-conversation working folder chosen from a floating folder button on the chat page
  (blue = none, green = active, amber = needs permission). Nothing is captured on a chat
  until a folder is chosen. Files are `.history-{host}-{slug}-{hash8}.json`; there is no
  central archive, no `index.json`, and no conversation copy in `chrome.storage.local`
  (only settings, drivers, status and a small metadata index of chosen folders remain).
  The README is rewritten for end users, `README_CN.md` added, license switched to GPL-3.0.
  The floating folder button is draggable; its position is stored per host in
  `chrome.storage.local` under `webbuddy:folderButtonPosition:<host>` and clamped to the
  viewport on resize. The READMEs link the combined demo video
  (`demo/WebBuddy-v0.2.0-demo.mp4`) through a clickable poster image.
- Release line: the latest *published* tag is **v0.1.3** (`307d7a8`), with **v0.1.2**
  (`325043f`) and **v0.1.1** (`72dfebb`) behind it. v0.2.0 exists locally on
  `feat/v0.2.0` only and should be re-tagged after the README demo video is added. The old
  WebBuddy v0.2.0-v0.5.2 line was deleted and replaced by the separate **WebBuddyPlus**
  repo; this new v0.2.0 is the base WebBuddy line, not Plus.
- v0.1.2 delivered: 22 drivers / 37 host patterns; live-verified selectors promoted from
  overrides. Grok, You.com and Hugging Face ship `disabled`; Poe stays `best-effort`.
- v0.1.3 delivered: driver defaults in the UI (*Save to default*, *Reset to default*,
  *Clear saved default*), resolution shipped default -> saved default -> live override.
- Remote: `git@github.com:agent1corp/WebBuddy.git` (do not push without asking)
- Build: `python build.py` -> **86 checks**, artifact `dist/WebBuddy-v0.2.0.zip`
  (git-ignored)
- Next milestone: finish and release **v0.2.0** after the README demo video; then
  **v0.2.1 / v0.3.0** (scope not defined; ask the user first).

## Start-of-session checklist

1. `git status --short --branch` and `git log -1 --oneline`; ask before touching
   uncommitted work.
2. Read this file, then `README.md`; read `AGENTS.local.md` if it exists.
3. Run `python build.py` to confirm the baseline (86 checks).
4. Ask the user what the next release must contain. Do not invent scope from the backlog.
5. Create a branch: `git switch -c feat/v0.2.1` (or `release/v0.2.1`).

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
| `background.js` | Service worker: routing, workspace-gated reconcile, history writes, picker window, status/badge |
| `content.js` | DOM extraction, role/parts logic, MutationObserver, SPA URL tracking, floating folder button |
| `lib/drivers.js` | Core drivers (ChatGPT / DeepSeek / Z.ai), normalisation, validation |
| `lib/driver-catalog.js` | The other 19 drivers with `status: verified / disabled / best-effort` |
| `lib/naming.js` | Canonical URL, conversation key, deterministic `.history-{host}-{slug}-{hash8}.json` |
| `lib/reconcile.js` | Pure CRUD diff, tombstones, content parts |
| `lib/settings.js` | Settings, driver overrides, run status |
| `lib/archive.js` | Per-conversation working-folder handles in IndexedDB, history file writes/reads, permissions |
| `popup.html/js` | Working-folder status, conversation list, export |
| `working-folder.html/js` | Per-chat folder picker opened by the floating button (choose / re-authorise / remove) |
| `options.html/js` | Sync settings, driver editor, dry-run tester, DOM dump |
| `tests/` | Node tests + DOM simulation; `browser-smoke.mjs` is optional |
| `build.py` | Manifest/HTML/import/syntax validation, tests, deterministic zip |

## Data contract (schemaVersion 2)

One JSON file per conversation, stored directly in that conversation's chosen working
folder as `.history-{host}-{slug}-{hash8}.json`. The folder handle is keyed by
`conversationKey(provider, canonicalUrl)` in IndexedDB; a small metadata record
(title/url/count/filename, no messages) sits beside it. The disk file is the single
source of truth - there is no conversation copy in `chrome.storage.local`.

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
python build.py            # 86 checks + dist/WebBuddy-v0.2.0.zip
python build.py --skip-tests
node tests/run.mjs         # 45 core checks
node tests/background.test.mjs  # 24 checks (mocked chrome.* + fake working folder)
node tests/content.test.mjs     # 17 checks (real content.js on simulated DOM)
node tests/browser-smoke.mjs    # optional headless Chrome, not in build.py
```

The build validates manifest references, HTML/CSP/wiring, DOM ids, relative imports,
service-worker scope (no page globals), JS syntax, tests, and re-opens the zip.

## Versioning checklist

When cutting a release (for example v0.2.0), update **all** of these consistently:

1. `manifest.json` -> `version` and the user-facing description
2. `popup.html`, `options.html` and `working-folder.html` -> visible `vX.Y.Z`
3. `popup.js` -> `generator: "WebBuddy vX.Y.Z"` (the service worker no longer builds
   an index file, so `background.js` has no generator string)
4. `README.md` and `README_CN.md` -> title, badges, version notes, license, zip name
5. `lib/drivers.js` header comment (minor)
6. `python build.py`; confirm test count and zip name/hash
7. If the archive format changes, bump `schemaVersion` and document the migration
   (existing v2 files must be read or converted, not silently overwritten)
8. Commit + push the release branch and tag only if the user asks

## Working agreements

- v0.2.0 storage is deliberate: chat history lives only in each conversation's chosen
  working folder. Do not reintroduce a central archive folder, `index.json`, or a
  conversation copy in `chrome.storage.local`. Browsers keep settings/drivers/status and
  the small folder metadata index only.
- The floating folder button is the only WebBuddy UI on a chat before a folder is chosen.
  Keep it small, fixed and non-blocking; it must stay draggable, remember its position per
  host, and clamp to the viewport on resize. Capture must stay off until a folder is
  selected.
- Probe the floating button/host shadow DOM through `tests/dom-sim.mjs`.
- Keep provider-specific DOM details in `lib/drivers.js` (core) or
  `lib/driver-catalog.js` (everything else); do not add provider hacks to
  `content.js`, `background.js` or the UI.
- Preserve the `parts`/`content` contract above; it is what makes all providers
  consistent and export-friendly.
- User-curated artwork is authoritative: `logo_raw.png`, `icon.png`, `snapshot_*.PNG`.
  Do not overwrite or regenerate them unless the user asks. When the user updates
  `logo_raw.png`, crop the square tile to `icon.png` and re-render
  `icons/icon{16,32,48,128,256}.png` from it (Pillow LANCZOS).
- The READMEs embed no screenshots; the demo video is a clickable poster image linking to
  `demo/WebBuddy-v0.2.0-demo.mp4`. GitHub strips raw `<video>` tags from READMEs, so keep
  the poster-link pattern. The raw clips in `12月21日/` are git-ignored; keep `demo/` out
  of the extension zip (build.py excludes both).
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
- v0.2.0 does not migrate v0.1.x data. Old archive folders and their files are left
  untouched but no longer used; conversations that existed only in
  `chrome.storage.local` (`webbuddy:conversation:*`) are not imported. Choose a working
  folder on each chat to capture it under v0.2.0.
- Working-folder handles live in IndexedDB (`webbuddy-fs`, store `workspaces`). Clearing
  the browser profile, reinstalling under a new extension id, or revoking the grant
  means choosing/re-authorising the folder again; the `.history` files on disk are kept.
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
