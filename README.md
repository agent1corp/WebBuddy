<p align="center">
  <img src="logo_raw.png" alt="WebBuddy logo" width="200">
</p>

# WebBuddy v0.2.0

<p align="center">
  <a href="https://github.com/agent1corp/WebBuddy/releases"><img src="https://img.shields.io/badge/version-0.2.0-blue" alt="Version 0.2.0"></a>
  <a href="https://github.com/agent1corp/WebBuddy/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-blueviolet" alt="GNU GPL v3.0"></a>
  <a href="https://github.com/agent1corp/WebBuddy"><img src="https://img.shields.io/badge/Chrome-120%2B-4285F4?logo=googlechrome&logoColor=white" alt="Chrome 120+"></a>
  <a href="https://github.com/agent1corp/WebBuddy"><img src="https://img.shields.io/badge/GitHub-agent1corp%2FWebBuddy-181717?logo=github" alt="GitHub"></a>
</p>

<p align="center">English | <a href="README_CN.md">简体中文</a></p>

WebBuddy saves your own chat conversations as plain JSON files on your computer.

It works with the chat pages you already have open: the extension reads the visible
conversation and keeps a local file in sync with it. No API keys, no cloud account and
no server. Each chat stores its history in a working folder that you choose.

## Demo

<p align="center">
  <a href="https://raw.githubusercontent.com/agent1corp/WebBuddy/main/demo/WebBuddy-v0.2.0-demo.mp4">
    <img src="demo/WebBuddy-v0.2.0-demo.gif" alt="WebBuddy v0.2.0 demo (animated GIF)" width="640">
  </a>
</p>

<p align="center"><a href="https://raw.githubusercontent.com/agent1corp/WebBuddy/main/demo/WebBuddy-v0.2.0-demo.mp4">▶ Full-quality MP4 (1:32)</a></p>

### What's new in v0.2.0

- **One working folder per chat.** Open a supported chat and click the floating folder
  button on the page to choose where that chat's history goes. There is no central
  archive folder anymore.
- **Inactive until you choose.** WebBuddy does not capture anything on a chat page until
  you pick a working folder for that conversation. The floating folder button is the
  only thing it adds to the page before then.
- **Move the button out of the way.** Drag the floating folder button anywhere inside the
  window; WebBuddy remembers its position for that chat site, so it does not have to
  cover the page's send button in a narrow window.
- **New file name.** History is saved as
  `.history-{host}-{slug}-{hash8}.json` - one deterministic file per conversation. The
  leading dot makes it a hidden file on macOS/Linux.
- **Chat history is no longer kept in browser storage.** The file in your working folder
  is the history. Only settings, provider drivers and a small folder index stay in the
  browser profile.
- **Simpler Settings.** The Archive folder section and its options are gone.
- **Chinese README** and the **GNU GPL v3.0** license.

### Updating from v0.1.x

- Your old archive folder and its files are left untouched. v0.2.0 simply does not use a
  central archive anymore.
- Old conversations that were only in WebBuddy's browser storage are not migrated. Choose
  a working folder on each chat you want to keep capturing.
- To stop using a working folder, click the floating folder button and choose **Remove**.
  The history file already on disk stays where it is.

## Install

1. Download the latest release zip from the
   [releases page](https://github.com/agent1corp/WebBuddy/releases) and unzip it (or use
   the repository folder).
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the folder that contains `manifest.json`.
4. Open a supported chat, for example ChatGPT, DeepSeek or Claude. For a brand-new chat,
   send the first message first so the page gets its own conversation URL.
5. Click the floating 📁 **Choose working folder** button at the bottom-right of the chat.
6. Choose a folder for this conversation. WebBuddy starts saving its history there.

## How to use it

- **The floating folder button** shows the current state:
  - blue **Choose working folder** - no folder is selected, so nothing is captured;
  - green **folder name** - active and saving;
  - amber **folder name** - Chrome needs permission again; click the button and choose
    **Re-authorise**.
- **Move it.** Drag the floating button to another position inside the window; WebBuddy
  remembers that position for this site. A click without dragging still opens the picker.
- **One file per chat.** Revisiting a conversation updates the same file instead of
  creating duplicates. Edits, deletions and restored turns are written back to that file.
- **Change the folder** by clicking the button and choosing another folder. New writes go
  to the new folder. **Remove** forgets the folder; the file on disk is kept.
- **Several chats can use the same folder.** Each file name includes the chat URL hash, so
  they cannot collide.
- **Popup.** The WebBuddy popup lists the chats that have a working folder. From there you
  can open a chat, delete its history file, export all captured conversations as one JSON
  file, or open Settings.

Each history file contains the conversation title, chat URL, messages with timestamps,
the structured thinking/tool parts, and deletion tombstones. This makes the file readable
now and easy to process later.

### What is captured

- Your messages and the assistant's replies, as rendered in the page.
- The visible thinking, tool and tool-result blocks as a separate ordered timeline.
- The conversation title and URL.

Attachments, images, audio, hidden messages, detailed tool output that is not rendered,
and collapsed reasoning bodies are not captured. If you need collapsed details, expand
them in the page before WebBuddy saves.

Virtualised chats only render turns near the viewport. WebBuddy keeps previously captured
turns instead of treating them as deleted, so scrolling does not erase history. The
trade-off is that a deletion far outside the rendered part of the page is not detected.

## Supported providers

| Status | Providers |
| --- | --- |
| Validated | ChatGPT, DeepSeek, Z.ai |
| Verified | Claude, Gemini, Copilot, Perplexity, Mistral Le Chat, Kimi, Qwen, Doubao, Yuanbao, ChatGLM, Spark, Tiangong, ERNIE, MiniMax, Meta AI |
| Best effort | Poe |
| Disabled | Grok, You.com, Hugging Face |

## Settings

- **Sync behaviour** - how quickly WebBuddy reacts to page changes, whether it waits for a
  streamed answer to finish, whether removed bubbles become deletions, and whether thinking
  and tool parts stay stable when a disclosure is collapsed or scrolled away.
- **Provider drivers** - advanced selector rules for each chat site. Use **Test on open
  tab** to check a provider without saving. This is the place to fix a site after it
  changes its page design.
- **Conversation histories** - shows how many chats have a working folder and keeps the
  DOM diagnostic for troubleshooting.

## Privacy and permissions

- WebBuddy performs no network requests of its own and collects no cookies or tokens.
- It reads only text already rendered in your logged-in tab.
- Captured chats can contain sensitive information. The history files live only in the
  folders you choose; keep those folders private and encrypt them at rest if needed.
- Folder access is a browser permission. If Chrome ever revokes it, click the floating
  folder button and choose **Re-authorise**.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| No floating folder button | Make sure the extension is loaded, reload the supported chat tab, and check that the provider is not disabled. |
| Nothing is being saved | Choose a working folder first. If it was already chosen, click the button and re-authorise it. |
| The popup says **needs permission** | Click the floating folder button on that chat and choose **Re-authorise**. |
| Thinking or tool sections are missing | The site exposes only labels until the disclosure is expanded. Expand it in the page before saving. |
| A provider stopped capturing | The site changed its page design. Open Settings -> Provider drivers and use **Test on open tab**. |
| Old archive files are not updating | v0.2.0 writes to each chat's working folder, not to the old archive folder. Choose a working folder for that chat. |

## License

WebBuddy is distributed under the **GNU General Public License v3.0**. See
[LICENSE](LICENSE) for the full text.
