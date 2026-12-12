<p align="center">
  <img src="logo_raw.png" alt="WebBuddy logo" width="200">
</p>

# WebBuddy v0.1.3

<p align="center">
  <a href="https://github.com/agent1corp/WebBuddy/releases"><img src="https://img.shields.io/badge/version-0.1.3-blue" alt="Version 0.1.3"></a>
  <a href="https://github.com/agent1corp/WebBuddy"><img src="https://img.shields.io/badge/manifest-MV3-brightgreen" alt="Manifest V3"></a>
  <a href="https://github.com/agent1corp/WebBuddy"><img src="https://img.shields.io/badge/Chrome-120%2B-4285F4?logo=googlechrome&logoColor=white" alt="Chrome 120+"></a>
  <a href="https://github.com/agent1corp/WebBuddy#9-build"><img src="https://img.shields.io/badge/tests-80%20passing-success" alt="80 tests passing"></a>
  <a href="https://github.com/agent1corp/WebBuddy#9-build"><img src="https://img.shields.io/badge/build-passing-success" alt="Build passing"></a>
  <a href="https://github.com/agent1corp/WebBuddy#8-privacy--permissions"><img src="https://img.shields.io/badge/archive-local%20only-blueviolet" alt="Local archive only"></a>
  <a href="https://github.com/agent1corp/WebBuddy"><img src="https://img.shields.io/badge/GitHub-agent1corp%2FWebBuddy-181717?logo=github" alt="GitHub"></a>
</p>

A Manifest V3 Chrome extension that mirrors **your own** ChatGPT / DeepSeek / Claude /
Gemini / Z.ai and 17 more chat providers into plain JSON files on your machine, and
keeps those files in sync with what the chat page actually shows - including edits,
deletions and restores.

No API keys, no cloud, no scraping server: the content script reads the rendered
DOM of a logged-in tab, the service worker diffs it against the stored conversation
and writes one deterministic JSON file per chat URL.

### What's new in v0.1.3

- **Save a provider's values as its default** - new **Save to default** button in
  *Settings -> 3 · Provider drivers*. It promotes the JSON you are editing to that
  provider's default store in your browser profile, so **Reset to default** restores
  exactly those values later (no need to re-paste them after every update).
- **Reset is per provider** - the old "Reset to defaults" is now **Reset to default**
  and only touches the selected provider; every other provider keeps its override.
- **Clear saved default** - a saved default can be dropped again, falling back to the
  driver shipped in `lib/driver-catalog.js`.
- **Three driver layers** - shipped default -> saved default -> live override, tested
  end to end (80 checks). Overrides still win over a saved default.

### What's new in v0.1.2

- **Providers verified against live DOMs** - 15 catalog drivers were re-tested on logged-in sessions and their selectors promoted into the shipped defaults, so the built-ins now match what used to live only in per-user Settings overrides: Gemini, Copilot, Perplexity, Mistral Le Chat, Kimi, Qwen, Doubao, Yuanbao, ChatGLM, Spark, Tiangong, ERNIE, MiniMax, Meta AI and Claude. **22 drivers, 37 host patterns.**
- **Claude.ai support** - new `claude.ai` host + driver.
- **Grok, You.com and Hugging Face ship disabled** - they were tested too, but capture did not hold up; the drivers are kept (visible in Options -> Drivers) so they can be fixed and re-enabled without re-authoring them. Poe stays best-effort (never verified).
- **Virtualised threads stay in sync** - `lib/reconcile.js` now anchors the rendered scroll window to the stored turns, so editing or deleting a scrolled-away turn updates the archived JSON in place instead of appending a duplicate, and scrolling no longer reorders history.
- **New brand icon** - `icon.png` and `icons/icon{16,32,48,128,256}.png` regenerated from the updated `logo_raw.png`.
- **README screenshots removed** - a demo video will replace them.

### What's new in v0.1.1

- **Stable conversation structure** - captured `thinking`/`tool`/`tool_result` parts are merged, not replaced, so collapsing a disclosure or scrolling a virtualised turn out of view no longer rewrites the stored JSON. New toggle: Settings -> *Keep captured thinking/tool parts stable* (default on).
- **21 provider drivers** - the three live-validated built-ins (ChatGPT, DeepSeek, Z.ai) plus 18 best-effort drivers (Gemini, Copilot, Perplexity, Mistral, Grok, Poe, You.com, Hugging Face, Kimi, Qwen, Doubao, Yuanbao, ChatGLM, Spark, Tiangong, ERNIE, MiniMax, Meta AI). The new ones are enabled by default but were authored from public markup and are not live-verified - use Options -> Drivers -> *Test on open tab* to confirm match counts on each site.
- **`snapshotSignature` now includes `parts`** so a parts-only change is never mis-deduplicated.

### What's new in v0.1.0

- **ChatGPT 2026 driver** - targets `data-user-message-bubble` /
  `data-chatgpt-assistant-response` / `data-response-body` and stores the answer
  text without the page's `ChatGPT said:` label.
- **DeepSeek thinking mode** - reasoning blocks, search/read tool rows and the final
  answer are captured as one turn: `thinking`, `tool`, `text` parts.
- **Z.ai structured turns** - one message per `.chat-assistant` turn with
  `thinking` / `tool` / `text` parts instead of one message per markdown block.
- **Typed parts everywhere** - `parts` carries the full timeline; `content` is the
  readable answer only (no `[thinking]` labels or 2-newline mixing).
- **Virtualised threads** - off-screen turns are retained for ChatGPT, DeepSeek and
  Z.ai instead of being tombstoned.
- **Selector maintenance tools** - per-role/content-part match counts in the driver
  tester, plus a read-only "Dump page DOM" diagnostic.

### Brand assets

| File | Purpose |
| --- | --- |
| `logo_raw.png` | Full logo lockup used above (transparent) |
| `icon.png` | Square icon source cropped from the lockup, rendered to `icons/icon{16,32,48,128,256}.png` for Chrome |

---

## 1. What it does

| Requirement | Implementation |
| --- | --- |
| Log user query + assistant reply bubbles | `content.js` extracts role/content per turn using a provider driver; `background.js` persists them |
| Sync with DOM CRUD | `lib/reconcile.js` diffs every snapshot: **create / update / delete / restore**, with stable message ids |
| File name derived from the chat URL | `lib/naming.js` canonicalises the URL and derives a deterministic file name + conversation id |
| Provider drivers, fully configurable | `lib/drivers.js` (core three) + `lib/driver-catalog.js` (19 more) ship 22 drivers; every selector/role rule is editable in Options |
| Autonomous build | `build.py` (wrappers `build.ps1`, `build.sh`) validates, tests and packages the zip |

### How a conversation flows

```
 chat tab (logged in)
 +- content.js
     | MutationObserver + debounce (150-5000 ms)
     | driver selectors -> [{role, text, rawId, index, parts?}]
     | skip while the provider is still streaming
     v
 background service worker
     | 1. canonicalise URL ................ lib/naming.js
     | 2. load previous state ............. chrome.storage + archived JSON (if readable)
     | 3. reconcile CRUD diff ............. lib/reconcile.js
     | 4. write working copy .............. chrome.storage.local
     | 5. write archive file .............. <folder>/<subfolder>/<url-derived>.json
     | 6. refresh index.json .............. optional catalogue
     v
 your disk
```

---

## 2. Install and first run

1. `chrome://extensions` -> enable **Developer mode**.
2. **Load unpacked** -> select this folder (the one containing `manifest.json`).
3. Click the WebBuddy icon -> **Settings**.
4. **Choose folder...** and pick where the JSON archive should live. Chrome asks once
   for read/write access; WebBuddy stores the folder handle (IndexedDB) so it can
   write later without prompting you again.
5. Open a supported chat, send a message, then check the folder. The toolbar badge
   shows how many bubbles are currently captured for that tab.

Folder access is a browser permission. If it is ever revoked (or after switching
profiles), the popup shows **needs permission** and Settings -> **Re-authorise**
restores it. Files already written are never deleted by disconnecting.

Supported origins - 22 providers, 37 host patterns (exact list in `manifest.json`):

| Provider | Hosts | Status |
| --- | --- | --- |
| ChatGPT | `chatgpt.com`, `www.chatgpt.com` | validated |
| DeepSeek | `chat.deepseek.com` | validated |
| Z.ai | `zchat.z.ai`, `chat.z.ai` | validated |
| Claude | `claude.ai` | verified in v0.1.2 |
| Gemini | `gemini.google.com` | verified in v0.1.2 |
| Copilot | `copilot.microsoft.com`, `copilot.com` | verified in v0.1.2 |
| Perplexity | `perplexity.ai`, `www.perplexity.ai` | verified in v0.1.2 |
| Mistral Le Chat | `chat.mistral.ai` | verified in v0.1.2 |
| Kimi | `kimi.moonshot.cn`, `kimi.com`, `www.kimi.com` | verified in v0.1.2 |
| Qwen | `tongyi.aliyun.com`, `chat.qwen.ai` | verified in v0.1.2 |
| Doubao | `doubao.com`, `www.doubao.com` | verified in v0.1.2 |
| Yuanbao | `yuanbao.tencent.com` | verified in v0.1.2 |
| ChatGLM | `chatglm.cn` | verified in v0.1.2 |
| Spark | `xinghuo.xfyun.cn` | verified in v0.1.2 |
| Tiangong | `tiangong.cn`, `www.tiangong.cn` | verified in v0.1.2 |
| ERNIE | `yiyan.baidu.com`, `wenxin.baidu.com` | verified in v0.1.2 |
| MiniMax | `minimaxi.com`, `chat.minimaxi.com`, `agent.minimax.cn` | verified in v0.1.2 |
| Meta AI | `meta.ai`, `www.meta.ai` | verified in v0.1.2 |
| Grok | `grok.com`, `www.grok.com` | disabled by default |
| You.com | `you.com`, `www.you.com` | disabled by default |
| Hugging Face | `huggingface.co` | disabled by default |
| Poe | `poe.com` | best-effort |

Re-check any provider with **Options -> Drivers -> Test on open tab**; nothing is saved
until you press Save, and **Reset** returns the built-in driver.

---

## 3. File names: derived from the chat URL

The canonical URL drops the fragment, trailing slashes and tracking parameters
(`utm_*`, `gclid`, `ref`, ...), and sorts the remaining query parameters. The file
name is a pure function of that URL, so **revisiting a chat always targets the same
file** - no duplicates, no new files per visit.

Default template:

```
{host}-{slug}-{hash8}.json
```

| Chat URL | Canonical URL | Archive file |
| --- | --- | --- |
| `https://chatgpt.com/c/68b0f3a1-2c4d?utm_source=x#bottom` | `https://chatgpt.com/c/68b0f3a1-2c4d` | `chatgpt.com-c-68b0f3a1-2c4d-3e9a71c2.json` |
| `https://chat.deepseek.com/a/chat/s/ff19aa` | same | `chat.deepseek.com-a-chat-s-ff19aa-7c05e1d4.json` |
| `https://zchat.z.ai/c/8f7a6b5c` | same | `zchat.z.ai-c-8f7a6b5c-b2410d9e.json` |

Tokens: `{provider}` `{host}` `{slug}` `{path}` `{hash}` `{hash8}` `{hash16}`.
A hash token is appended automatically when a template omits one, which guarantees
one file per conversation. Names are sanitised for Windows/macOS (`<>:"/\|?*`,
reserved device names, trailing dots) and capped at 120 characters.

On revisit, the previous archive is read first (`preferDiskOnLoad`) and reconciled
against the page, so a cleared browser profile or a moved storage entry does not
lose history: the on-disk JSON is the durable source of truth.

---

## 4. Data model

One file = one conversation. `schemaVersion: 2`:

```json
{
  "schemaVersion": 2,
  "id": "chatgpt:3f6c3a5b9d21e807",
  "provider": "chatgpt",
  "providerLabel": "ChatGPT",
  "title": "Understanding MV3 service workers",
  "url": "https://chatgpt.com/c/68b0f3a1-2c4d?model=gpt-5#bottom",
  "canonicalUrl": "https://chatgpt.com/c/68b0f3a1-2c4d",
  "filename": "chatgpt.com-c-68b0f3a1-2c4d-3e9a71c2.json",
  "createdAt": "2025-01-04T10:00:00.000Z",
  "updatedAt": "2025-01-04T10:03:12.000Z",
  "messageCount": 2,
  "messages": [
    {
      "id": "user-8f2a1c0d",
      "role": "user",
      "content": "Why does my MV3 service worker die?",
      "index": 0,
      "hash": "8f2a1c0d",
      "createdAt": "2025-01-04T10:00:00.000Z",
      "updatedAt": "2025-01-04T10:00:00.000Z"
    },
    {
      "id": "assistant-1b7e44a9",
      "role": "assistant",
      "content": "Because Chrome terminates idle workers after ~30 seconds ...",
      "index": 1,
      "hash": "1b7e44a9",
      "createdAt": "2025-01-04T10:00:04.000Z",
      "updatedAt": "2025-01-04T10:00:04.000Z",
      "parts": [
        { "type": "thinking", "text": "Thought Process" },
        { "type": "tool", "text": "Wrote 1 files" },
        { "type": "text", "text": "Because Chrome terminates idle workers after ~30 seconds ..." }
      ]
    }
  ],
  "tombstones": [],
  "lastChange": { "at": "2025-01-04T10:03:12.000Z", "added": 0, "updated": 0, "unchanged": 2, "deleted": 0, "restored": 0, "skipped": 0 }
}
```

- `messages` - live conversation, ordered as rendered. `id` is the provider DOM id
  when available, otherwise a deterministic `role-hash[-occurrence]` id.
- `parts` - optional structured timeline of a turn (`text`, `thinking`, `tool`,
  `tool_result`) in DOM order. `content` is the readable answer: only the `text`
  parts joined with blank lines. Thinking/tool blocks are preserved in `parts`
  alone, so the answer is not polluted by labels or reasoning text.
- `editedAt` - present when the bubble text changed in place (same slot, same role).
  A change inside `parts` (new reasoning/tool block) also counts as an edit.
- `tombstones` - bubbles that disappeared from the page (`{id, role, hash, deletedAt}`).
  Capped by `maxTombstones` (default 500). A tombstoned bubble that reappears is
  **restored** with its original `createdAt`, which is what makes virtualised chat
  lists safe.
- `lastChange` - the diff produced by the most recent snapshot.

`<subfolder>/index.json` is a catalogue of every archived conversation
(`filename`, `provider`, `title`, `url`, `messageCount`, `updatedAt`), rewritten
after each successful file write. Disable it in Settings if you prefer a bare folder.

---

## 5. Sync semantics (CRUD)

`lib/reconcile.js` matches every observed bubble in this order:

1. provider-native DOM id (`data-message-id`, configurable) - strongest identity;
2. same role + same content hash - unchanged message, possibly moved;
3. same slot (index + role) - how an **edit** keeps its identity;
4. deterministic content-derived id;
5. tombstone with the same id - **restore**.

| DOM event | Archive effect |
| --- | --- |
| New bubble appears | appended, `createdAt` set |
| Bubble text edited | `content` replaced, `editedAt` + `updatedAt` set, id preserved |
| Bubble removed | removed from `messages`, recorded in `tombstones` |
| Bubble reappears (scrolling / virtualization) | restored, original `createdAt` |
| Streaming answer | snapshot deferred until the stop button disappears (20 s safety cap) |
| Assistant answer regenerated | same slot - treated as an edit, not a duplicate |
| Unknown/system role | skipped - never guessed |

Only `user` and `assistant` bubbles are archived. A DOM state with no recognisable
bubbles never creates an empty archive entry.

**Virtualised chats.** Drivers can set `"virtualized": true` (all three built-ins
do). Those pages render only the turns near the viewport; treating the rest as
deleted would tombstone half the conversation on every scroll. For such drivers
missing turns are kept instead of being recorded as deletions. Trade-off: a turn
deleted far outside the rendered window is not detected as a deletion.

---

## 6. Drivers

A driver is configuration, not code. The three core drivers live in
`lib/drivers.js` (ChatGPT, DeepSeek, Z.ai) and the rest in `lib/driver-catalog.js`
(19 providers, 19 entries with `status`); the Options page merges your overrides on
top of the built-ins. Since v0.1.2 the defaults carry the selectors verified on live
sessions, so the shipped rules are what a fresh profile starts from.

A provider's configuration resolves in three layers:

1. **shipped default** - `lib/drivers.js` / `lib/driver-catalog.js`;
2. **saved default** - *Save to default* in Options (`chrome.storage.local` key
   `webbuddy:driverDefaults`); it replaces the shipped base for that provider only;
3. **live override** - *Save driver* (`webbuddy:drivers`), which still wins over both.

*Reset to default* clears just the selected provider's live override, so it lands on
the saved default or, when none was saved, on the shipped driver. *Clear saved
default* drops the saved baseline itself. Saved defaults stay in your browser profile:
to make them part of a release, copy the JSON into `lib/driver-catalog.js`.

```jsonc
{
  "id": "zai",
  "label": "Z.ai",
  "enabled": true,
  "hosts": ["zchat.z.ai", "chat.z.ai"],
  "selectors": {
    "message": [".user-message", ".chat-markdown", "[data-message-id]", "div[data-role]"],
    "role": ["[data-role]"],
    "roleAttribute": "data-role",
    "roleValues": { "user": "user", "assistant": "assistant", "system": "system" },
    "id": [],
    "idAttribute": "id",
    "content": ["[data-user-bubble=\"true\"]", ".markdown-body", ".markdown"],
    "exclude": ["[data-role=\"system\"]"],
    "title": ["h1"]
  },
  "roleSelectors": {
    "user": [".user-message", ".chat-user", "[data-user-bubble=\"true\"]"],
    "assistant": [".chat-assistant"]
  },
  "contentParts": [
    { "selector": "div[class*=\"not-prose\"][class*=\"w-7\"]:not(.toolCallTrace)", "type": "thinking" },
    { "selector": ".toolCallTrace", "type": "tool" },
    { "selector": ".chat-markdown", "type": "text" }
  ],
  "roleMarkers": [{ "pattern": "user|human", "flags": "i", "role": "user" }],
  "streaming": ["button[aria-label*=\"stop\" i]"],
  "roleFallback": "unknown",
  "virtualized": false,
  "debounceMs": null
}
```

| Field | Meaning |
| --- | --- |
| `selectors.message` | Ordered candidate selectors. The first selector that yields valid bubbles wins; nested matches are reduced to the outermost element. |
| `selectors.role` / `roleAttribute` | Where the role lives. Attribute values are normalised through `roleValues`; an explicit unknown role is skipped. |
| `selectors.id` / `idAttribute` | Provider-native message id (best identity for edits/regenerations). |
| `selectors.content` | Where the bubble text lives; falls back to the message node's own text. |
| `selectors.exclude` | Nodes (or subtrees) to ignore, e.g. system notices. |
| `selectors.title` | Conversation title source; falls back to `document.title`. |
| `roleMarkers` | Regexes over `data-testid` / `aria-label` / `class` for providers without role attributes. |
| `roleSelectors` | Per-role selectors (`{"user": [...], "assistant": [...]}`). When present, both sides are collected in one document-ordered pass and the matching selector decides the role. Essential when user and assistant markup differ. |
| `contentParts` | Ordered blocks collected inside one message/turn (`text`, `thinking`, `tool`, `tool_result`). Each entry is `{selector, type}` or `{pattern, type}` for tool rows without stable class names. Keeps a multi-block assistant turn as a single message with structured `parts`. |
| `virtualized` | The provider renders only part of the thread. Disables "missing = deleted" for this provider. |
| `streaming` | Selectors that exist **only** while the answer is streaming. |
| `roleFallback` | `alternate` (even = user) or `unknown` (skip) when no role signal exists. |
| `debounceMs` | Per-provider override of the scan debounce. |

`selectors.message` candidates are tried in order and the **first selector that yields
bubbles wins** - so a broad selector early in the list can hide the other role. When a
provider renders the two sides differently, declare them in `roleSelectors` instead;
that path bypasses the first-match rule and role inference entirely.

### Provider notes

**Verified catalog (v0.1.2).** Each of these drivers was authored/confirmed against
the logged-in live DOM and its `roleSelectors` are what the archived capture used:

| Provider | User turn root | Assistant turn root |
| --- | --- | --- |
| Claude | `[data-testid="user-message"]` | `.font-claude-message` / `[data-testid="assistant-message"]` |
| Gemini | `[class="query-text-line ng-star-inserted"]` | `[id*="model-response-message-contentr_"]` |
| Copilot | `.fai-UserMessage__message` | `.NFBnd3ht` |
| Perplexity | `[data-message-bubble="right"]` | `.prose` |
| Mistral Le Chat | `[class="rich-text-editor wrap-anywhere select-text ProseMirror"]` | `[class="markdown-container-style max-w-none ..."]` |
| Kimi | `.user-content__text` | `.chat-content-item-assistant` |
| Qwen | `.qwen-chat-message-user` | `.qwen-chat-message-assistant` |
| Doubao | `.container-enLQFx` | `[class="container-h3Yzeb selectionHighlight-f4ZXOr"]` |
| Yuanbao | `.hyc-content-text` | `[class*="ybc-"]` / `.agent-chat__speech-text--box` |
| ChatGLM | `.user-message-item` | `.part-bubble` |
| Spark | `[class*="userMessage"]` | `[class*="assistantMessage"]` |
| Tiangong | `[data-testid="chat-user-message-card"]` | `.tg-md-container` |
| ERNIE | `._question-line-break_1oxyl_5` | `.ai-entry` |
| MiniMax | `[data-testid="user-message-text"]` | `.desktop-text-chat-body` |
| Meta AI | `.text-accent-on-surface` | `[data-testid="assistant-message"]` |

Some of those are **build-hashed class names** (`._question-line-break_1oxyl_5`,
`.NFBnd3ht`, `.container-enLQFx`, `.container-h3Yzeb`, the Mistral/Tiangong/Meta
helpers) and will break when the provider re-ships its CSS. That is expected: the
editor + tester is the maintenance path, and every one of these is one selector away
from being fixed in Settings without a release.

**ChatGPT** uses a 2026 Codex-style DOM with no `data-message-author-role` and no
`conversation-turn` testids. Roles are explicit attributes:

- `[data-user-message-bubble="true"]` - user prompt bubble
- `[data-chatgpt-assistant-response]` - assistant response wrapper
- `[data-response-body="<uuid>"]` - per-response body / stable id
- `[data-markdown-text-style="assistant-message"]` - the answer text only

The driver uses `roleSelectors` for both sides, `idAttribute: "data-response-body"`,
`virtualized: true`, and a `contentParts` text selector pointing at the markdown
block. That last part matters: the wrapper also contains the UI labels
(`ChatGPT said:`, the model name), so reading the wrapper would prefix every answer
with them. Extracting the markdown node keeps `content` clean.

**DeepSeek** renders each turn as `.ds-message`. The assistant turn contains
`.ds-think-content` reasoning blocks, search/read summary rows ("Found 18 web pages",
"Read 2 pages") and the final answer in `.ds-assistant-message-main-content`. The old
driver read the first `.ds-markdown` inside the turn - which is the reasoning - so the
actual answer was missing. The driver now uses:

```json
"contentParts": [
  { "selector": ".ds-think-content", "type": "thinking" },
  { "pattern": "^(Found \\d+ web pages|Read \\d+ pages)", "type": "tool" },
  { "selector": ".ds-assistant-message-main-content", "type": "text" }
]
```

The `pattern` form captures tool rows whose class names are build hashes. Roles are
explicit too: assistant turns are `.ds-message:has(.ds-think-content)` or
`.ds-message:has(.ds-assistant-message-main-content)`, everything else is a user
turn. DeepSeek also uses a virtual list, so `virtualized: true`.

**Z.ai** renders the query in `.user-message` (text in `[data-user-bubble="true"]`)
and each answer as a `.chat-assistant` turn containing several `.chat-markdown`
blocks, `.toolCallTrace` summaries and a "Thought Process" disclosure. Declaring the
turn roots plus `contentParts` produces **one message per turn** with its thinking,
tool summaries and all text segments in order - instead of one message per text
block. Collapsed disclosures only expose their labels ("Thought Process", "Wrote 1
files"); expand them in the page before the snapshot if you need the detailed body.

Selectors are unofficial and drift with provider releases: treat the shipped ones as a
maintained starting point, not a contract. **Options -> Drivers -> Test on open tab**
dry-runs the editor's (even unsaved) driver against a matching logged-in tab and
reports: bubbles found, which selector won, role/content-part match counts and a
preview. Nothing is saved by testing. Use that whenever a provider ships a redesign.
Drivers marked `disabled` in `lib/driver-catalog.js` were tested and switched off;
flip `enabled` in Options once their DOM is fixed.

Custom providers can be stored, but their host must also be added to
`host_permissions` + `content_scripts.matches` in `manifest.json` before Chrome will
inject the content script there.

---

## 7. Settings

| Setting | Default | Notes |
| --- | --- | --- |
| Archive sub-folder | `WebBuddy` | Created inside the chosen folder; nested paths allowed |
| File name template | `{host}-{slug}-{hash8}.json` | Hash auto-appended if missing |
| Debounce | `700 ms` | Clamped to 150-5000 |
| Wait until streaming finishes | on | 20 s cap prevents a stuck stop-button from blocking capture |
| Removed bubbles = deletions | on | Off keeps off-screen bubbles appended; virtualised drivers force off |
| Keep captured thinking/tool parts stable | on | Merge (never drop) `thinking`/`tool` parts across collapse/scroll; text parts always follow the current answer |
| Read archived JSON before merging | on | Makes revisits resilient to cleared storage |
| Mirror to folder | on | Off = browser storage only |
| Maintain `index.json` | on | Folder catalogue |
| `maxMessages` / `maxTombstones` | 20000 / 500 | File-size safety valves |

---

## 8. Privacy & permissions

- **`storage` / `unlimitedStorage`** - working copy + index in the extension profile.
- **`downloads`** - popup "Export all" bundle and the diagnostic DOM dump.
- **`scripting`** - used only by the explicit **Dump page DOM (diagnostic)** button,
  which captures the live DOM of a provider tab into a local JSON file for selector
  maintenance. It never runs on its own.
- **Host permissions** - the 37 chat host patterns listed above (22 providers); the
  content script is injected nowhere else.

WebBuddy performs no network requests of its own, collects no cookies/tokens, and
only reads text already rendered in your tab. Attachments, images, audio, tool calls
beyond their rendered summaries, hidden messages and unrendered history are not
captured. Captured chats are as sensitive as the conversations themselves: keep the
archive folder private and encrypt it at rest if needed.

---

## 9. Build

```bash
python build.py            # full pipeline
python build.py --skip-tests
python build.py --skip-lint
```

Windows: `.\build.ps1` - macOS/Linux: `./build.sh`

The pipeline (exit code 0 only if everything passes):

1. **manifest** - MV3, numeric version, `type: module` service worker;
2. **references** - every file the manifest points at exists and is non-empty;
3. **html / wiring** - script/style references resolve, no inline scripts (CSP),
   `getElementById` ids exist in the page, every relative `import` resolves, and the
   service worker does not touch page-only globals;
4. **js syntax** - each `.js` parsed as an ES module by Node (stdin, no temp files);
5. **tests** - `tests/run.mjs`, `tests/background.test.mjs`, `tests/content.test.mjs`;
6. **package** - clean zip `dist/WebBuddy-v0.1.3.zip`, re-opened and verified,
   `dist/build.json` with SHA-256.

Current suite: 45 core + 21 background + 14 content = **80 checks**, including a DOM
simulation (`tests/dom-sim.mjs`) that runs the unmodified `content.js`.

```bash
node tests/run.mjs                # naming + reconcile + driver normalisation
node tests/background.test.mjs    # service worker + storage, mocked chrome.*
node tests/content.test.mjs       # content script on a simulated DOM
node tests/browser-smoke.mjs      # optional: real headless Chrome (not in build.py)
```

`browser-smoke.mjs` launches headless Chrome with the extension loaded, checks the
options/popup pages for runtime errors and round-trips storage through the MV3
service worker. It needs an unsandboxed shell and Chrome 120+; set `CHROME_BIN` if
Chrome is not in the default location.

---

## 10. Project layout

```
manifest.json          MV3 declaration (permissions, content scripts, popup/options)
background.js          service worker: routing, reconcile orchestration, disk writes
content.js             DOM extraction, mutation observation, SPA URL tracking
popup.html/.js         archive health + conversation list + export
options.html/.js       folder picker, settings, driver editor, dry-run tester, DOM dump
ui.css                 shared UI
lib/naming.js          canonical URL, conversation keys, deterministic file names
lib/reconcile.js       CRUD diff + content parts (pure)
lib/drivers.js         core provider drivers + normalisation/validation (pure)
lib/driver-catalog.js  the other 19 provider drivers (verified / disabled / best-effort)
lib/settings.js        settings, driver overrides, run status
lib/store.js           chrome.storage.local conversations + index (serialised)
lib/archive.js         File System Access writes/reads, IndexedDB handle, permissions
tests/                 Node test suites + DOM simulation
build.py/.ps1/.sh      autonomous build
```

---

## 11. Troubleshooting

| Symptom | Fix |
| --- | --- |
| Badge stays empty on a chat page | Reload the tab after installing/updating; check Options -> Drivers -> **Test on open tab** |
| `0 message(s) recognised` | The provider changed its DOM: update `selectors` / `roleSelectors` / `contentParts` in Options |
| Roles are swapped | Add `roleAttribute`/`roleMarkers` or `roleSelectors`; set `roleFallback` to `unknown` to avoid alternation guesses |
| One answer is split into several messages | Use `roleSelectors` on the turn wrapper (`.chat-assistant`) instead of the text blocks, plus `contentParts` |
| Thinking/tool sections missing | The provider only renders them when expanded, and only their labels otherwise. Expand the disclosure in the page before the snapshot |
| Popup says **needs permission** | Settings -> **Re-authorise** (folder grant was revoked) |
| File missing on disk but popup lists the chat | Folder disconnected or permission denied; reconnect, the next snapshot rewrites the file |
| File not updating | A streaming selector is stuck (20 s cap applies) or the bubbles are not rendered (virtualised). Check `lastError` in the popup |
| Old file name after changing the template | Names are deterministic; existing files are not renamed. Revert the template or move files manually |

---

## 12. Limitations / roadmap

- Attachments, images, audio, detailed tool output (beyond rendered summaries) and
  collapsed reasoning bodies are not captured; text content is.
- Virtualised lists are handled by not tombstoning absent turns, but a conversation
  that was never rendered in this browser cannot be reconstructed from the DOM.
- Provider selectors are unofficial and will drift - several verified ones depend on
  build-hashed class names. The driver editor + dry-run tester are the maintenance
  path; Grok, You.com and Hugging Face ship disabled until their DOM is fixed.
- One file per conversation, no cross-file history merge; no encryption.
- Chrome only (File System Access API), Chrome 120+.
- Ideas: auto-expand disclosures before capture, Markdown/HTML output variants,
  encryption at rest, multi-account folder separation, optional attachment download.
