/*
 * WebBuddy — per-conversation working folders via the File System Access API.
 *
 * There is no central archive. Each conversation gets its own directory handle,
 * chosen by the user from the floating folder button on the chat page. The
 * handle is a structured-cloneable object, so it is persisted in IndexedDB
 * and shared by every extension context. Chrome only hands the handle to the
 * extension that picked it; the service worker reads/writes the history file
 * through that handle.
 *
 * Permission notes:
 *  - `requestPermission()` needs a user gesture and therefore only runs from an
 *    extension page (the working-folder picker). The service worker can only
 *    *query* permission; when it is not granted it raises
 *    WorkspacePermissionError so the page can ask for re-authorisation.
 *  - Chrome keeps the grant across restarts; a prompt appears only after the
 *    user revokes access or clears the profile.
 */

import { isSafeArchiveName } from "./naming.js";

const DB_NAME = "webbuddy-fs";
const DB_VERSION = 2;
const STORE = "workspaces";
const PERMISSION_MODE = { mode: "readwrite" };

/*
 * Node tests (and any context without IndexedDB) fall back to an in-memory
 * registry. Chrome always has IndexedDB, so a real profile is durable.
 */
const memoryRecords = new Map();

/** Thrown when a working folder is connected but write permission is missing. */
export class WorkspacePermissionError extends Error {
  constructor(permission) {
    super("WebBuddy needs permission to write to this chat's working folder. Open the folder picker and re-authorise it.");
    this.name = "WorkspacePermissionError";
    this.code = "NEEDS_PERMISSION";
    this.permission = permission || "prompt";
  }
}

/** Thrown when this conversation has no working folder yet. */
export class WorkspaceMissingError extends Error {
  constructor() {
    super("No working folder is selected for this chat. Click the floating folder button and choose one.");
    this.name = "WorkspaceMissingError";
    this.code = "NO_WORKSPACE";
  }
}

/**
 * @returns {boolean}
 */
function hasIndexedDb() {
  return typeof indexedDB !== "undefined";
}

/**
 * @returns {Promise<IDBDatabase>}
 */
function openDatabase() {
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      const stores = db.objectStoreNames;
      if (typeof stores.contains === "function" && !stores.contains(STORE)) {
        db.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB is unavailable"));
    request.onblocked = () => reject(new Error("IndexedDB is blocked by another WebBuddy window"));
  });
}

/**
 * @param {IDBRequest} request
 * @returns {Promise<any>}
 */
function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed"));
  });
}

/**
 * @param {string} key
 * @returns {Promise<any>}
 */
async function idbGet(key) {
  const db = await openDatabase();
  try {
    const tx = db.transaction(STORE, "readonly");
    return (await requestResult(tx.objectStore(STORE).get(key))) ?? null;
  } finally {
    db.close();
  }
}

/**
 * @param {string} key
 * @param {any} value
 */
async function idbSet(key, value) {
  const db = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB write failed"));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
    });
  } finally {
    db.close();
  }
}

/**
 * @param {string} key
 */
async function idbDelete(key) {
  const db = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB delete failed"));
    });
  } finally {
    db.close();
  }
}

/**
 * @returns {Promise<Array<any>>}
 */
async function idbList() {
  const db = await openDatabase();
  try {
    const tx = db.transaction(STORE, "readonly");
    return (await requestResult(tx.objectStore(STORE).getAll())) || [];
  } finally {
    db.close();
  }
}

/**
 * @param {unknown} value
 * @param {string} [fallback]
 * @returns {string}
 */
function text(value, fallback = "") {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

/**
 * @param {unknown} value
 * @param {number} [fallback]
 * @returns {number}
 */
function count(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : fallback;
}

/**
 * @param {object} record
 * @returns {object}
 */
function publicRecord(record) {
  if (!record) return null;
  const { handle: _handle, ...rest } = record;
  return rest;
}

/**
 * @param {object} record
 * @returns {Promise<string>}
 */
async function permissionOf(record) {
  if (!record?.handle || typeof record.handle.queryPermission !== "function") return "unknown";
  try {
    return await record.handle.queryPermission(PERMISSION_MODE);
  } catch {
    return "unknown";
  }
}

/**
 * Full workspace record (including its directory handle) for a conversation.
 * @param {string} id
 * @returns {Promise<object|null>}
 */
export async function getWorkspaceRecord(id) {
  if (!id) return null;
  if (!hasIndexedDb()) return memoryRecords.get(id) || null;
  return idbGet(id);
}

/**
 * @param {string} id
 * @param {FileSystemDirectoryHandle} handle
 * @param {object} [meta]
 * @returns {Promise<object>} public workspace record
 */
export async function setWorkspace(id, handle, meta = {}) {
  if (!id) throw new Error("setWorkspace requires a conversation id");
  if (!handle || typeof handle.getFileHandle !== "function" || typeof handle.getDirectoryHandle !== "function") {
    throw new Error("setWorkspace expects a FileSystemDirectoryHandle");
  }
  const base = (await getWorkspaceRecord(id)) || {};
  const record = {
    id,
    handle,
    name: text(handle.name, text(base.name)),
    provider: text(meta.provider, text(base.provider)),
    providerLabel: text(meta.providerLabel, text(base.providerLabel)),
    url: text(meta.url, text(base.url)),
    canonicalUrl: text(meta.canonicalUrl, text(base.canonicalUrl)),
    title: text(meta.title, text(base.title)),
    filename: text(meta.filename, text(base.filename)),
    messageCount: count(meta.messageCount, count(base.messageCount)),
    updatedAt: text(meta.updatedAt, text(base.updatedAt)),
    createdAt: text(meta.createdAt, text(base.createdAt))
  };
  if (!hasIndexedDb()) memoryRecords.set(id, record);
  else await idbSet(id, record);
  return publicRecord(record);
}

/**
 * Update the lightweight metadata (never the conversation history) stored with
 * a workspace handle.
 * @param {string} id
 * @param {object} meta
 * @returns {Promise<object|null>} public workspace record
 */
export async function updateWorkspaceMeta(id, meta = {}) {
  const record = await getWorkspaceRecord(id);
  if (!record) return null;
  const next = {
    ...record,
    title: text(meta.title, text(record.title)),
    provider: text(meta.provider, text(record.provider)),
    providerLabel: text(meta.providerLabel, text(record.providerLabel)),
    url: text(meta.url, text(record.url)),
    canonicalUrl: text(meta.canonicalUrl, text(record.canonicalUrl)),
    filename: text(meta.filename, text(record.filename)),
    messageCount: count(meta.messageCount, count(record.messageCount)),
    updatedAt: text(meta.updatedAt, text(record.updatedAt)),
    createdAt: text(meta.createdAt, text(record.createdAt))
  };
  if (!hasIndexedDb()) memoryRecords.set(id, next);
  else await idbSet(id, next);
  return publicRecord(next);
}

/**
 * Forget a conversation's working folder. The history file already on disk is
 * left untouched.
 * @param {string} id
 */
export async function removeWorkspace(id) {
  if (!id) return;
  if (!hasIndexedDb()) memoryRecords.delete(id);
  else await idbDelete(id);
}

/**
 * Status for the floating button and the working-folder picker.
 * @param {string} id
 * @returns {Promise<{selected: boolean, conversationId: string, name: string|null, folder: string|null, permission: string, filename: string|null, title: string}>}
 */
export async function getWorkspaceInfo(id) {
  const record = await getWorkspaceRecord(id);
  if (!record) {
    return {
      selected: false,
      conversationId: id || "",
      name: null,
      folder: null,
      permission: "none",
      filename: null,
      title: ""
    };
  }
  return {
    selected: true,
    conversationId: id,
    name: record.name,
    folder: record.name,
    permission: await permissionOf(record),
    filename: record.filename,
    title: record.title
  };
}

/**
 * All chosen workspaces (metadata only, no directory handles), newest first.
 * @returns {Promise<Array<object>>}
 */
export async function listWorkspaces() {
  const records = hasIndexedDb() ? await idbList() : [...memoryRecords.values()];
  const list = [];
  for (const record of records) {
    if (!record || !record.id) continue;
    list.push({
      ...publicRecord(record),
      folder: record.name,
      permission: await permissionOf(record)
    });
  }
  return list.sort((left, right) => (Date.parse(right.updatedAt || "") || 0) - (Date.parse(left.updatedAt || "") || 0));
}

/**
 * Ask for write permission. Must be called from an extension page (user gesture).
 * @param {string} id
 * @returns {Promise<string>} resulting permission state
 */
export async function requestWorkspacePermission(id) {
  const record = await getWorkspaceRecord(id);
  if (!record) throw new WorkspaceMissingError();
  if (typeof record.handle.requestPermission !== "function") {
    throw new Error("This browser does not support File System Access handles");
  }
  return record.handle.requestPermission(PERMISSION_MODE);
}

/**
 * Service-worker side guard: this chat has a working folder, and it is writable.
 * @param {string} id
 * @returns {Promise<object>}
 */
async function requireWritableWorkspace(id) {
  const record = await getWorkspaceRecord(id);
  if (!record) throw new WorkspaceMissingError();
  const permission = await permissionOf(record);
  if (permission !== "granted") throw new WorkspacePermissionError(permission);
  return record;
}

/* Per-file write queue: identical conversations from two tabs must not race. */
const queues = new Map();

/**
 * @param {string} key
 * @param {() => Promise<any>} task
 * @returns {Promise<any>}
 */
function enqueue(key, task) {
  const previous = queues.get(key) || Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  queues.set(key, tail);
  tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

/**
 * Write (or replace) a conversation's history file in its working folder.
 * Chrome's createWritable() writes to a temporary file and swaps it in on close().
 *
 * @param {string} id
 * @param {string} filename
 * @param {object} data
 * @param {{pretty?: boolean}} [options]
 * @returns {Promise<{filename: string, path: string, bytes: number, mode: string, folder: string}>}
 */
export async function writeHistoryFile(id, filename, data, options = {}) {
  if (!isSafeArchiveName(filename)) throw new Error(`Refusing to write unsafe file name: ${filename}`);
  const payload = JSON.stringify(data, null, options.pretty === false ? 0 : 2);

  return enqueue(`${id}/${filename}`, async () => {
    const record = await requireWritableWorkspace(id);
    const fileHandle = await record.handle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(payload);
      await writable.close();
    } catch (error) {
      try {
        await writable.abort();
      } catch {
        /* ignore abort failures */
      }
      throw error;
    }
    return {
      filename,
      path: filename,
      bytes: payload.length,
      mode: "disk",
      folder: record.name
    };
  });
}

/**
 * @param {string} id
 * @param {string} filename
 * @returns {Promise<{data: object, filename: string, path: string, text: string, folder: string}|null>}
 */
export async function readHistoryFile(id, filename) {
  if (!isSafeArchiveName(filename)) return null;
  const record = await requireWritableWorkspace(id);
  let fileHandle;
  try {
    fileHandle = await record.handle.getFileHandle(filename);
  } catch (error) {
    if (error?.name === "NotFoundError") return null;
    throw error;
  }

  const file = await fileHandle.getFile();
  const contents = await file.text();
  if (!contents.trim()) return null;

  let data;
  try {
    data = JSON.parse(contents);
  } catch {
    throw new Error(`History file ${filename} is not valid JSON`);
  }

  return { data, filename, path: filename, text: contents, folder: record.name };
}

/**
 * @param {string} id
 * @param {string} filename
 * @returns {Promise<boolean>} true when a file was removed
 */
export async function deleteHistoryFile(id, filename) {
  if (!isSafeArchiveName(filename)) return false;
  const record = await requireWritableWorkspace(id);
  try {
    await record.handle.removeEntry(filename);
    return true;
  } catch (error) {
    if (error?.name === "NotFoundError") return false;
    throw error;
  }
}

/**
 * List the JSON files inside one conversation's working folder.
 * @param {string} id
 * @returns {Promise<Array<{name: string, size: number, lastModified: number}>>}
 */
export async function listHistoryFiles(id) {
  const record = await requireWritableWorkspace(id);
  const files = [];
  for await (const [name, handle] of record.handle.entries()) {
    if (handle.kind !== "file" || !name.toLowerCase().endsWith(".json")) continue;
    try {
      const file = await handle.getFile();
      files.push({ name, size: file.size, lastModified: file.lastModified });
    } catch {
      files.push({ name, size: 0, lastModified: 0 });
    }
  }
  return files.sort((a, b) => b.lastModified - a.lastModified);
}

/**
 * Round-trip probe used by the working-folder picker.
 * @param {string} id
 * @returns {Promise<{ok: boolean, path: string, folder: string}>}
 */
export async function writeProbe(id) {
  const filename = ".webbuddy-write-test.json";
  const record = await requireWritableWorkspace(id);
  const fileHandle = await record.handle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(JSON.stringify({ ok: true, at: new Date().toISOString() }));
  await writable.close();
  await record.handle.removeEntry(filename).catch(() => {});
  return { ok: true, path: filename, folder: record.name };
}
