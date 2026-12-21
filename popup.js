/*
 * WebBuddy — popup.
 * Shows the working folders chosen for conversations and the local history
 * index. The history itself lives only in each chat's working folder; this
 * page reads it through the service worker.
 */

const els = {
  pill: document.getElementById("pill"),
  status: document.getElementById("status"),
  list: document.getElementById("list"),
  count: document.getElementById("count"),
  settings: document.getElementById("settings"),
  export: document.getElementById("export"),
  refresh: document.getElementById("refresh")
};

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/**
 * @param {string} iso
 * @returns {string}
 */
function formatTime(iso) {
  const date = new Date(iso || "");
  return Number.isNaN(date.getTime()) ? "unknown time" : timeFormat.format(date);
}

/**
 * @param {string} rawUrl
 * @returns {string}
 */
function hostOf(rawUrl) {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return "unknown host";
  }
}

/**
 * @param {object} item
 * @returns {HTMLLIElement}
 */
function renderItem(item) {
  const li = document.createElement("li");

  const main = document.createElement("div");
  main.className = "row-main";

  const title = document.createElement("span");
  title.className = "row-title";
  title.textContent = item.title || item.url || "Untitled conversation";

  const meta = document.createElement("span");
  meta.className = "row-meta";
  const folder = item.folder ? ` · folder ${item.folder}` : "";
  const permission = item.permission && item.permission !== "granted" ? " · needs permission" : "";
  meta.textContent = `${hostOf(item.url)} · ${item.messageCount ?? 0} messages · ${formatTime(item.updatedAt)}${folder}${permission}`;

  main.append(title, meta);

  const actions = document.createElement("div");
  actions.className = "row-actions";

  const open = document.createElement("button");
  open.type = "button";
  open.className = "ghost small";
  open.textContent = "Open";
  open.addEventListener("click", () => {
    if (item.url) chrome.tabs.create({ url: item.url });
  });

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "danger small";
  remove.textContent = "Delete";
  remove.addEventListener("click", async () => {
    const label = item.title || item.url || "this conversation";
    if (
      !confirm(
        `Delete the local history for "${label}"?\n\nThe .history JSON file in its working folder will be removed, and WebBuddy will forget the folder.`
      )
    ) {
      return;
    }
    remove.disabled = true;
    const response = await chrome.runtime.sendMessage({ type: "WEBBUDDY_DELETE", id: item.id });
    if (!response?.ok) console.warn("[WebBuddy] delete failed:", response?.error);
    await refresh();
  });

  actions.append(open, remove);
  li.append(main, actions);
  return li;
}

/**
 * @param {{workspaces: number, status: object}} info
 */
function renderStatus(info) {
  const workspaces = Number(info?.workspaces) || 0;
  const status = info?.status || {};
  const ready = workspaces > 0;

  els.pill.textContent = ready ? `${workspaces} working folder${workspaces === 1 ? "" : "s"}` : "inactive";
  els.pill.className = `pill ${ready ? "ok" : ""}`;

  if (!ready) {
    els.status.textContent =
      "No working folder yet — open a supported chat and click the floating folder button on the page.";
    return;
  }

  const last =
    status.lastWriteAt && status.lastWriteOk
      ? `last write ${formatTime(status.lastWriteAt)} → ${status.lastWriteFile}`
      : status.lastError
        ? `last error: ${status.lastError}`
        : "waiting for the first chat snapshot";
  els.status.textContent = `${workspaces} working folder${workspaces === 1 ? "" : "s"} · ${last}`;
}

async function refresh() {
  try {
    const [info, list] = await Promise.all([
      chrome.runtime.sendMessage({ type: "WEBBUDDY_STATUS" }),
      chrome.runtime.sendMessage({ type: "WEBBUDDY_LIST" })
    ]);

    if (!info?.ok) throw new Error(info?.error || "Could not read WebBuddy status");
    if (!list?.ok) throw new Error(list?.error || "Could not list conversations");

    renderStatus(info);
    const conversations = list.conversations || [];
    els.count.textContent = conversations.length ? `${conversations.length}` : "";
    els.list.replaceChildren();

    if (!conversations.length) {
      const empty = document.createElement("li");
      empty.className = "empty";
      empty.textContent =
        "No histories yet. Open ChatGPT, DeepSeek, Claude, Gemini or another supported chat, click the floating folder button, and choose a working folder.";
      els.list.append(empty);
      return;
    }

    for (const item of conversations.slice(0, 40)) els.list.append(renderItem(item));
  } catch (error) {
    els.pill.textContent = "error";
    els.pill.className = "pill err";
    els.status.textContent = String(error?.message || error);
  }
}

async function exportAll() {
  const response = await chrome.runtime.sendMessage({ type: "WEBBUDDY_EXPORT" });
  if (!response?.ok) {
    els.status.textContent = response?.error || "Export failed.";
    return;
  }
  const conversations = response.conversations || [];
  if (!conversations.length) {
    els.status.textContent = "Nothing to export yet.";
    return;
  }

  const payload = {
    schemaVersion: 2,
    generator: "WebBuddy v0.2.0",
    exportedAt: new Date().toISOString(),
    count: conversations.length,
    conversations
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

  try {
    await chrome.downloads.download({ url, filename: `WebBuddy/webuddy-export-${stamp}.json`, saveAs: true });
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}

els.refresh.addEventListener("click", () => void refresh());
els.settings.addEventListener("click", () => chrome.runtime.openOptionsPage());
els.export.addEventListener("click", () => void exportAll());

void refresh();
