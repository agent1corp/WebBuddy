/*
 * WebBuddy — background service worker.
 *
 * Responsibilities:
 *  - resolve the provider driver for a hostname (single source of truth);
 *  - reconcile every DOM snapshot into the chat's working-folder history file;
 *  - open the working-folder picker when the floating folder button is clicked;
 *  - keep run status up to date.
 *
 * v0.2.0: there is no central archive and no conversation copy in
 * chrome.storage. A conversation is captured only after the user has picked a
 * working folder for it; its JSON lives in that folder as
 * .history-{host}-{slug}-{hash8}.json. The disk file is the single source of
 * truth, so edits/deletions/restores reconcile against it directly.
 *
 * MV3 service workers are ephemeral: nothing durable is kept in module scope,
 * every operation rehydrates from chrome.storage.local + IndexedDB.
 */

import { canonicalizeUrl, conversationKey, historyFileName } from "./lib/naming.js";
import { reconcile } from "./lib/reconcile.js";
import { findDriverForHost } from "./lib/drivers.js";
import {
  getDriverDefaults,
  getDriverOverrides,
  getDrivers,
  getSettings,
  getStatus,
  setStatus
} from "./lib/settings.js";
import * as archive from "./lib/archive.js";

const EMPTY_STATS = Object.freeze({
  added: 0,
  updated: 0,
  unchanged: 0,
  deleted: 0,
  restored: 0,
  skipped: 0
});

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/**
 * Serialise operations per conversation so two tabs cannot interleave writes.
 * @param {string} key
 * @param {() => Promise<any>} task
 * @returns {Promise<any>}
 */
const conversationQueues = new Map();

function enqueueConversation(key, task) {
  const previous = conversationQueues.get(key) || Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  conversationQueues.set(key, tail);
  tail.then(() => {
    if (conversationQueues.get(key) === tail) conversationQueues.delete(key);
  });
  return run;
}

/**
 * @param {number|undefined} tabId
 * @param {number} count
 * @param {"green"|"orange"|"red"} color
 */
async function setBadge(tabId, count, color) {
  if (!Number.isInteger(tabId)) return;
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
    await chrome.action.setBadgeText({ tabId, text: count > 99 ? "99+" : String(count) });
  } catch {
    /* tab may have closed — badge is cosmetic */
  }
}

/**
 * @param {number|undefined} tabId
 */
async function clearBadge(tabId) {
  if (!Number.isInteger(tabId)) return;
  try {
    await chrome.action.setBadgeText({ tabId, text: "" });
  } catch {
    /* tab may have closed — badge is cosmetic */
  }
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function describeError(error) {
  if (!error) return "Unknown error";
  const code = error.code || error.name;
  const message = error.message || String(error);
  return code && code !== "Error" ? `${message} [${code}]` : message;
}

/**
 * Conversation id + history file name + workspace state for a page.
 * @param {string} provider
 * @param {string} rawUrl
 * @returns {Promise<{conversationId: string, filename: string, workspace: object|null}>}
 */
async function workspaceStateFor(provider, rawUrl) {
  const canonicalUrl = canonicalizeUrl(rawUrl);
  if (!provider || !canonicalUrl) {
    return { conversationId: "", filename: "", workspace: null };
  }
  const id = conversationKey(provider, canonicalUrl);
  const filename = historyFileName(provider, canonicalUrl);
  const workspace = await archive.getWorkspaceInfo(id);
  return { conversationId: id, filename, workspace };
}

/**
 * @param {string} id
 * @returns {Promise<object|null>}
 */
async function readConversation(id) {
  if (!id) return null;
  const record = await archive.getWorkspaceRecord(id);
  if (!record) return null;
  const copy = await archive.readHistoryFile(id, record.filename);
  return copy?.data || null;
}

/* ------------------------------------------------------------------ */
/* conversation sync                                                   */
/* ------------------------------------------------------------------ */

/**
 * @param {object} payload
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<object>}
 */
async function handleSnapshot(payload, sender) {
  if (!payload || !Array.isArray(payload.messages)) throw new Error("Malformed snapshot payload");

  const provider = String(payload.provider || "").trim().toLowerCase();
  if (!provider) throw new Error("Snapshot is missing a provider id");

  const canonicalUrl = canonicalizeUrl(payload.url);
  if (!canonicalUrl) throw new Error("Snapshot is missing a valid conversation URL");

  const settings = await getSettings();
  const drivers = await getDrivers();
  const driver = Object.values(drivers).find((candidate) => candidate.id === provider) || null;
  // Virtualised chats only render the turns near the viewport. Treating the
  // rest as "deleted" would tombstone half the conversation on every scroll,
  // so those drivers keep previously captured turns instead.
  const markMissingAsDeleted = settings.markMissingAsDeleted && !(driver && driver.virtualized);
  const id = conversationKey(provider, canonicalUrl);
  const filename = historyFileName(provider, canonicalUrl);

  return enqueueConversation(id, async () => {
    const workspace = await archive.getWorkspaceInfo(id);

    // v0.2.0: no working folder -> no capture at all.
    if (!workspace.selected) {
      await setStatus({ lastError: null, lastProvider: provider, lastUrl: canonicalUrl });
      return {
        count: 0,
        stats: { ...EMPTY_STATS },
        changed: false,
        filename,
        file: null,
        mode: "idle",
        workspace,
        disk: { ok: false, skipped: true, reason: "no-workspace", path: null, error: null }
      };
    }

    if (workspace.permission !== "granted") {
      const error = "Folder access needs re-authorisation";
      await setStatus({ lastWriteOk: false, lastError: error, lastProvider: provider, lastUrl: canonicalUrl });
      return {
        count: 0,
        stats: { ...EMPTY_STATS },
        changed: false,
        filename,
        file: null,
        mode: "permission",
        workspace,
        disk: { ok: false, skipped: true, reason: "needs-permission", path: filename, error }
      };
    }

    const now = new Date().toISOString();

    // The .history file in the working folder is the durable source of truth.
    let diskCopy = null;
    try {
      diskCopy = await archive.readHistoryFile(id, filename);
    } catch (error) {
      throw new Error(`Cannot read ${filename} in the working folder: ${describeError(error)}`);
    }
    const base = diskCopy?.data || null;

    const result = reconcile({
      previous: Array.isArray(base?.messages) ? base.messages : [],
      tombstones: Array.isArray(base?.tombstones) ? base.tombstones : [],
      incoming: payload.messages,
      options: {
        matchByIndex: true,
        matchByContent: true,
        markMissingAsDeleted,
        stableParts: settings.stableParts !== false,
        maxTombstones: settings.maxTombstones
      },
      now
    });

    let messages = result.messages;
    if (messages.length > settings.maxMessages) {
      messages = messages
        .slice(messages.length - settings.maxMessages)
        .map((message, index) => ({ ...message, index }));
    }

    // A page that rendered no recognisable bubbles must not create an empty
    // history file; if we already have one, keep it untouched.
    if (!messages.length && !base) {
      return {
        count: 0,
        stats: result.stats,
        changed: false,
        filename,
        file: null,
        mode: "disk",
        workspace,
        disk: { ok: false, skipped: true, reason: "no-messages", path: null, error: null }
      };
    }

    const title = String(payload.title || base?.title || "Untitled conversation").trim() || "Untitled conversation";
    const titleChanged = title !== (base?.title || "");
    const baseMessages = Array.isArray(base?.messages) ? base.messages.length : -1;
    const dirty = result.changed || titleChanged || !base || messages.length !== baseMessages;

    const conversation = {
      schemaVersion: 2,
      id,
      provider,
      providerLabel: String(payload.providerLabel || provider),
      title,
      url: String(payload.url || ""),
      canonicalUrl,
      filename,
      createdAt: base?.createdAt || now,
      updatedAt: dirty ? now : base?.updatedAt || now,
      messageCount: messages.length,
      messages,
      tombstones: result.tombstones,
      lastChange: { at: now, ...result.stats }
    };

    let written = null;
    if (dirty) {
      written = await archive.writeHistoryFile(id, filename, conversation);
      await archive.updateWorkspaceMeta(id, {
        provider,
        providerLabel: conversation.providerLabel,
        url: conversation.url,
        canonicalUrl,
        title,
        filename,
        messageCount: messages.length,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt
      });
    }

    const statusPatch = {
      lastWriteFile: filename,
      lastWriteOk: true,
      lastWriteSkipped: !dirty,
      lastError: null,
      lastProvider: provider,
      lastUrl: canonicalUrl
    };
    if (dirty) statusPatch.lastWriteAt = now;
    await setStatus(statusPatch);

    await setBadge(sender?.tab?.id, messages.length, "green");

    return {
      count: messages.length,
      stats: result.stats,
      changed: dirty,
      filename,
      file: written ? written.path : filename,
      mode: "disk",
      workspace,
      disk: dirty
        ? { ok: true, skipped: false, reason: "written", path: filename, error: null }
        : { ok: true, skipped: true, reason: "unchanged", path: filename, error: null }
    };
  });
}

/**
 * @param {{id?: string}} message
 * @returns {Promise<object>}
 */
async function handleDelete(message) {
  const id = String(message.id || "");
  if (!id) throw new Error("Missing conversation id");

  const record = await archive.getWorkspaceRecord(id);
  let removedFile = false;
  if (record?.filename) {
    try {
      removedFile = await archive.deleteHistoryFile(id, record.filename);
    } catch {
      removedFile = false;
    }
  }
  await archive.removeWorkspace(id);

  // v0.1.x kept a browser copy; clear it for the same conversation if present,
  // without touching history files the user still has in an old archive folder.
  try {
    await chrome.storage.local.remove(`webbuddy:conversation:${id}`);
  } catch {
    /* storage cleanup is best-effort */
  }

  return { deleted: true, removedFile };
}

/* ------------------------------------------------------------------ */
/* routing                                                             */
/* ------------------------------------------------------------------ */

const routes = {
  async WEBBUDDY_PING() {
    return { pong: true, at: new Date().toISOString() };
  },

  /** Driver + settings handshake for the content script. */
  async WEBBUDDY_CONFIG(message) {
    const [drivers, settings] = await Promise.all([getDrivers(), getSettings()]);
    const driver = findDriverForHost(drivers, message.host);
    const state = driver
      ? await workspaceStateFor(driver.id, message.url)
      : { conversationId: "", filename: "", workspace: null };
    return { driver, settings, providers: Object.keys(drivers), ...state };
  },

  /** Current working-folder state after an SPA URL change or folder selection. */
  async WEBBUDDY_WORKSPACE_STATE(message) {
    return workspaceStateFor(String(message.provider || ""), message.url);
  },

  /** Floating folder button -> open the picker window for this conversation. */
  async WEBBUDDY_OPEN_WORKSPACE_PICKER(message) {
    const provider = String(message.provider || "").trim();
    const canonicalUrl = canonicalizeUrl(message.url);
    if (!provider || !canonicalUrl) throw new Error("Cannot open the folder picker for this page");

    const params = new URLSearchParams({
      provider,
      providerLabel: String(message.providerLabel || provider),
      url: String(message.url || ""),
      title: String(message.title || "")
    });
    const target = chrome.runtime.getURL(`working-folder.html?${params.toString()}`);
    let opened = false;
    if (chrome.windows?.create) {
      try {
        await chrome.windows.create({ url: target, type: "popup", width: 460, height: 480 });
        opened = true;
      } catch {
        opened = false;
      }
    }
    if (!opened && chrome.tabs?.create) {
      await chrome.tabs.create({ url: target });
      opened = true;
    }
    if (!opened) throw new Error("This browser cannot open the working-folder picker");
    return { opened: true, conversationId: conversationKey(provider, canonicalUrl) };
  },

  async WEBBUDDY_SNAPSHOT(message, sender) {
    return handleSnapshot(message.payload, sender);
  },

  async WEBBUDDY_CLEAR_BADGE(_message, sender) {
    await clearBadge(sender?.tab?.id);
    return { cleared: true };
  },

  async WEBBUDDY_LIST() {
    return { conversations: await archive.listWorkspaces() };
  },

  async WEBBUDDY_GET(message) {
    return { conversation: await readConversation(String(message.id || "")) };
  },

  async WEBBUDDY_GET_BY_URL(message) {
    const canonicalUrl = canonicalizeUrl(message.url);
    if (!canonicalUrl) return { conversation: null };
    const id = conversationKey(String(message.provider || ""), canonicalUrl);
    return { conversation: await readConversation(id) };
  },

  /** Full conversations for the popup's export bundle. */
  async WEBBUDDY_EXPORT() {
    const workspaces = await archive.listWorkspaces();
    const conversations = [];
    for (const workspace of workspaces) {
      try {
        const conversation = await readConversation(workspace.id);
        if (conversation) conversations.push(conversation);
      } catch {
        /* unreadable/unauthorised workspace: skip it in the export */
      }
    }
    return { conversations };
  },

  async WEBBUDDY_DELETE(message) {
    return handleDelete(message);
  },

  async WEBBUDDY_STATUS() {
    const [workspaces, status] = await Promise.all([archive.listWorkspaces(), getStatus()]);
    return { workspaces: workspaces.length, status };
  },

  async WEBBUDDY_DRIVER_OVERRIDES() {
    const [overrides, defaults] = await Promise.all([getDriverOverrides(), getDriverDefaults()]);
    return { overrides, defaults };
  }
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const route = message && routes[message.type];
  if (!route) {
    sendResponse({ ok: false, error: `Unknown WebBuddy message: ${message?.type}` });
    return false;
  }

  Promise.resolve()
    .then(() => route(message, sender))
    .then((result) => sendResponse({ ok: true, ...(result || {}) }))
    .catch((error) =>
      sendResponse({
        ok: false,
        error: describeError(error),
        code: error?.code || error?.name || "ERROR"
      })
    );

  return true; // keep the channel open for the async response
});

chrome.runtime.onInstalled.addListener(async () => {
  // Materialise defaults so Options never shows an empty form.
  await getSettings();
});
