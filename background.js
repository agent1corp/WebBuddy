/*
 * WebBuddy — background service worker.
 *
 * Responsibilities:
 *  - resolve the provider driver for a hostname (single source of truth);
 *  - reconcile every DOM snapshot into the stored conversation (CRUD deltas);
 *  - mirror the conversation into <archive folder>/<subfolder>/<url-derived>.json;
 *  - keep the folder catalogue (index.json) and run status up to date.
 *
 * MV3 service workers are ephemeral: nothing durable is kept in module scope,
 * every operation rehydrates from chrome.storage.local + IndexedDB.
 */

import { archiveFileName, canonicalizeUrl, conversationKey, isSafeArchiveName } from "./lib/naming.js";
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
import * as store from "./lib/store.js";

const INDEX_FILENAME = "index.json";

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
 * Pick the fresher of two conversation copies.
 * @param {object|null} left
 * @param {object|null} right
 * @returns {object|null}
 */
function newerConversation(left, right) {
  if (!left) return right || null;
  if (!right) return left;
  const leftTime = Date.parse(left.updatedAt || "") || 0;
  const rightTime = Date.parse(right.updatedAt || "") || 0;
  return rightTime > leftTime ? right : left;
}

/**
 * Write the folder catalogue (index.json) from the local index.
 * @param {string} subfolder
 * @returns {Promise<{ok: boolean, error?: string, skipped?: boolean}>}
 */
async function syncIndexFile(subfolder) {
  try {
    const conversations = await store.listConversations();
    await archive.writeJsonFile(
      INDEX_FILENAME,
      {
        schemaVersion: 2,
        generator: "WebBuddy v0.1.3",
        generatedAt: new Date().toISOString(),
        count: conversations.length,
        conversations: conversations.map((item) => ({
          filename: item.filename,
          provider: item.provider,
          title: item.title,
          url: item.url,
          messageCount: item.messageCount,
          updatedAt: item.updatedAt
        }))
      },
      { subfolder }
    );
    return { ok: true };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

/* ------------------------------------------------------------------ */
/* conversation sync                                                   */
/* ------------------------------------------------------------------ */

/**
 * Decide whether the archived file on disk is out of date.
 *
 * A conversation can be newer than its file even when the latest snapshot
 * changed nothing: e.g. the folder permission was revoked, a write failed, or
 * the file was edited externally. Comparing the timestamps (and the message
 * count as a cheap structural check) lets the next snapshot repair the file.
 *
 * @param {{data?: object}|null} diskCopy result of archive.readJsonFile
 * @param {object} conversation the conversation about to be written
 * @returns {boolean}
 */
export function isArchiveStale(diskCopy, conversation) {
  if (!diskCopy || !diskCopy.data) return true;

  const diskTime = Date.parse(diskCopy.data.updatedAt || "") || 0;
  const conversationTime = Date.parse(conversation?.updatedAt || "") || 0;
  if (diskTime < conversationTime) return true;

  const diskMessages = Array.isArray(diskCopy.data.messages) ? diskCopy.data.messages.length : -1;
  const memoryMessages = Array.isArray(conversation?.messages) ? conversation.messages.length : 0;
  return diskMessages !== memoryMessages;
}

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
  const filename = archiveFileName(provider, canonicalUrl, settings.filenameTemplate);

  return enqueueConversation(id, async () => {
    const [stored, rootInfo] = await Promise.all([store.getConversation(id), archive.getRootInfo()]);
    const now = new Date().toISOString();

    let base = stored;
    let diskCopy = null;

    if (settings.preferDiskOnLoad && rootInfo.connected && rootInfo.permission === "granted") {
      try {
        diskCopy = await archive.readJsonFile(filename, { subfolder: settings.subfolder });
      } catch {
        diskCopy = null; // unreadable/corrupt file: fall back to the stored copy
      }
      if (diskCopy?.data) base = newerConversation(base, diskCopy.data);
    }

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
    // archive entry; if we already have one, keep it untouched.
    if (!messages.length && !base) {
      return {
        count: 0,
        stats: result.stats,
        changed: false,
        filename,
        file: null,
        mode: "browser",
        disk: { ok: false, skipped: true, reason: "no-messages", path: null, error: null }
      };
    }

    const title = String(payload.title || base?.title || "Untitled conversation").trim() || "Untitled conversation";
    const titleChanged = title !== (base?.title || "");
    const dirty = result.changed || titleChanged || !stored;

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

    if (dirty) await store.saveConversation(conversation);

    let disk = { ok: false, skipped: true, reason: "not-connected", path: null, error: null };

    if (settings.writeToDisk && rootInfo.connected) {
      if (rootInfo.permission !== "granted") {
        disk = {
          ok: false,
          skipped: false,
          reason: "needs-permission",
          path: archive.archivePath(settings.subfolder, filename),
          error: "Folder access needs re-authorisation"
        };
      } else if (dirty || isArchiveStale(diskCopy, conversation)) {
        try {
          const written = await archive.writeJsonFile(filename, conversation, { subfolder: settings.subfolder });
          disk = { ok: true, skipped: false, reason: "written", path: written.path, error: null };
          if (settings.writeIndexFile) await syncIndexFile(settings.subfolder);
        } catch (error) {
          disk = {
            ok: false,
            skipped: false,
            reason: "write-failed",
            path: archive.archivePath(settings.subfolder, filename),
            error: describeError(error)
          };
        }
      } else {
        disk = {
          ok: true,
          skipped: true,
          reason: "unchanged",
          path: archive.archivePath(settings.subfolder, filename),
          error: null
        };
      }
    }

    await setStatus({
      lastWriteAt: now,
      lastWriteFile: filename,
      lastWriteOk: disk.ok,
      lastWriteSkipped: !!disk.skipped,
      lastError: disk.error,
      lastProvider: provider,
      lastUrl: canonicalUrl
    });

    const diskReady = settings.writeToDisk && rootInfo.connected && rootInfo.permission === "granted";
    await setBadge(sender?.tab?.id, messages.length, diskReady && !disk.ok ? "orange" : "green");

    return {
      count: messages.length,
      stats: result.stats,
      changed: dirty,
      filename,
      file: disk.path,
      mode: diskReady ? "disk" : "browser",
      disk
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

  const conversation = await store.getConversation(id);
  await store.deleteConversation(id);

  let removedFile = false;
  if (conversation?.filename && isSafeArchiveName(conversation.filename)) {
    const settings = await getSettings();
    try {
      removedFile = await archive.deleteFile(conversation.filename, { subfolder: settings.subfolder });
      if (settings.writeIndexFile) await syncIndexFile(settings.subfolder);
    } catch {
      removedFile = false;
    }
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
    return { driver, settings, providers: Object.keys(drivers) };
  },

  async WEBBUDDY_SNAPSHOT(message, sender) {
    return handleSnapshot(message.payload, sender);
  },

  async WEBBUDDY_LIST() {
    return { conversations: await store.listConversations() };
  },

  async WEBBUDDY_GET(message) {
    return { conversation: await store.getConversation(String(message.id || "")) };
  },

  async WEBBUDDY_GET_BY_URL(message) {
    const canonicalUrl = canonicalizeUrl(message.url);
    if (!canonicalUrl) return { conversation: null };
    const id = await store.findConversationIdByUrl(String(message.provider || ""), canonicalUrl);
    return { conversation: id ? await store.getConversation(id) : null };
  },

  async WEBBUDDY_DELETE(message) {
    return handleDelete(message);
  },

  async WEBBUDDY_ARCHIVE_STATUS() {
    const [root, status, stats] = await Promise.all([archive.getRootInfo(), getStatus(), store.storageStats()]);
    return { archive: root, status, stats };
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
