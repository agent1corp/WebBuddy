# WebBuddy - agent context

This file is loaded automatically for every agent whose working directory is inside
this repository. It is the durable handoff between sessions. Read `README.md` for the
user-facing documentation and `AGENTS.local.md` (if present) for machine-specific
state. Keep the "Current state" section accurate whenever you ship a change.

## Current state

- Version: **0.1.1** (`manifest.json`)
- Branch: `feat/v0.1.1` (pushed; commit `b0f58c6`). `main` is still at v0.1.0 release `7dcedad`. Open a PR from `feat/v0.1.1` or merge when ready.
- v0.1.1 delivered: stableParts (part merge, default on) + 18 best-effort catalog drivers (21 total) + 33 manifest hosts. PR: https://github.com/agent1corp/WebBuddy/pull/new/feat/v0.1.1
- Remote: `git@github.com:agent1corp/WebBuddy.git`
- Build: `python build.py` -> **68 checks**, artifact `dist/WebBuddy-v0.1.1.zip`
  (git-ignored)
- Next milestone: **v0.2.0** (scope not defined yet; ask the user first). v0.1.1 shipped stableParts + 18 catalog drivers.

## Start-of-session checklist

1. `git status --short --branch` and `git log -1 --oneline`; ask before touching
   uncommitted work.
2. Read this file, then `README.md`; read `AGENTS.local.md` if it exists.
3. Run `python build.py` to confirm the baseline (68 checks).
4. Ask the user what v0.2.0 must contain. Do not invent scope from the backlog.
5. Create a branch: `git switch -c feat/v0.2.0` (or `release/v0.2.0`).

## Product

Manifest V3 Chrome extension that captures the user's own ChatGPT / DeepSeek / Z.ai
webchat turns into local JSON files, one deterministic file per conversation URL,
kept in sync with DOM edits, deletions and virtualised scrolling. No network calls,
no credentials, no cloud: the content script reads the rendered DOM, the service
worker reconciles and writes via the File System Access API.

## Architecture

| Path | Role |
| --- | --- |
| `manifest.json` | MV3 declaration, host permissions, icons, content scripts |
| `background.js` | Service worker: routing, reconcile orchestration, disk writes, status/badge |
| `content.js` | DOM extraction, role/parts logic, MutationObserver, SPA URL tracking |
| `lib/drivers.js` | Provider drivers (ChatGPT / DeepSeek / Z.ai), normalisation, validation |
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

## Build and test

```bash
python build.py            # 68 checks + dist/WebBuddy-v0.1.1.zip
python build.py --skip-tests
node tests/run.mjs         # 36 core checks
node tests/background.test.mjs  # 18 checks (mocked chrome.*)
node tests/content.test.mjs     # 12 checks (real content.js on simulated DOM)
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

- Keep provider-specific DOM details in `lib/drivers.js`; do not add provider hacks to
  `content.js`, `background.js` or the UI.
- Preserve the `parts`/`content` contract above; it is what makes all providers
  consistent and export-friendly.
- User-curated artwork is authoritative: `logo_raw.png`, `snapshot_*.PNG`, `icon.png`.
  Do not overwrite or regenerate them unless the user asks. `icons/icon*.png` are
  generated from `icon.png` (16/32/48/128/256, Pillow LANCZOS).
- Keep `LICENSE` (remote initial commit); do not remove it.
- Never commit `dist/`, `raw_images/`, `AGENTS.local.md`, dependencies or OS noise.
- Use `git status`/`git diff` review before committing; run `python build.py` first.
- Do not push to `main` directly unless the user asks; work on `feat/*` or `release/*`.
- No secrets in the repository or in driver configs.

## Known limitations and open issues

- Collapsed reasoning/tool disclosures expose only labels/summaries in the DOM until
  the user expands them; the capture cannot see hidden bodies.
- Virtualised providers keep unseen turns; a user deletion far off-screen is not
  detected (tombstone trade-off).
- ChatGPT's older markup (`data-message-author-role`, `conversation-turn`) is retained
  only as a fallback; the current UI is the 2026 data-attribute DOM.
- The archive root chosen during local testing was the `WebBuddy` subfolder itself, so
  local files may be nested one level deeper; the extension supports changing the
  folder/subfolder in Settings.
- `tests/browser-smoke.mjs` needs an unsandboxed shell and Chrome; it is excluded from
  the build pipeline.

## v0.2.0 candidates (confirm with the user first)

- Auto-expand collapsed disclosures before capture (opt-in).
- Smarter virtualisation/deletion detection (gap heuristic).
- Markdown/HTML export variants.
- Localisation (UI/README) and store packaging polish.
- Selector fixtures for provider regression tests.

## Definition of done for a release

- `python build.py` green; tests updated where behaviour changed.
- Version references consistent (checklist above); README/screenshots accurate.
- `git status` clean on the release branch; commit message describes the upgrade.
- Push to GitHub; report the commit, artifact name and SHA-256 to the user.
