/*
 * WebBuddy — durable archive on the user's machine via the File System Access
 * API (no network, no downloads folder, no elevated permissions).
 *
 * The directory handle chosen in Options is a structured-cloneable object, so
 * it is persisted in IndexedDB and shared by every extension context: the
 * options page stores it, the service worker writes the JSON files.
 *
 * Permission notes:
 *  - `requestPermission()` needs a user gesture and therefore only runs from an
 *    extension page (options). The service worker can only *query* permission;
 *    when it is not granted it raises ArchivePermissionError so the popup can
 *    ask the user to re-authorise.
 *  - Chrome keeps the grant across restarts; a prompt appears only after the
 *    user revokes access or clears the profile.
 */

import { isSafeArchiveName } from "./naming.js";

const DB_NAME = "webbuddy-fs";
const DB_VERSION = 1;
const STORE = "handles";
const ROOT_KEY = "root";
const PERMISSION_MODE = { mode: "readwrite" };

/** Thrown when a folder is connected but write permission is missing. */
export class ArchivePermissionError extends Error {
  constructor(permission) {
    super("WebBuddy needs permission to write to the archive folder. Open Settings and re-authorise it.");
    this.name = "ArchivePermissionError";
    this.code = "NEEDS_PERMISSION";
    this.permission = permission || "prompt";
  }
}

/** Thrown when no archive folder has been connected yet. */
export class ArchiveMissingError extends Error {
  constructor() {
    super("No archive folder is connected. Open Settings and choose one.");
    this.name = "ArchiveMissingError";
    this.code = "NO_ARCHIVE";
  }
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
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB is unavailable"));
    request.onblocked = () => reject(new Error("IndexedDB is blocked by another WebBuddy window"));
  });
}

/**
 * @param {string} key
 * @returns {Promise<any>}
 */
async function idbGet(key) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const request = tx.objectStore(STORE).get(key);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error || new Error("IndexedDB read failed"));
    });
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
 * The stored archive directory handle, if any.
 * @returns {Promise<FileSystemDirectoryHandle|null>}
 */
export async function getRootHandle() {
  return idbGet(ROOT_KEY);
}

/**
 * Persist the directory handle chosen by the user.
 * @param {FileSystemDirectoryHandle} handle
 */
export async function setRootHandle(handle) {
  if (!handle || typeof handle.getFileHandle !== "function") {
    throw new Error("setRootHandle expects a FileSystemDirectoryHandle");
  }
  await idbSet(ROOT_KEY, handle);
}

/** Forget the archive folder (files already written stay on disk). */
export async function clearRootHandle() {
  await idbDelete(ROOT_KEY);
}

/**
 * @param {FileSystemDirectoryHandle} handle
 * @returns {Promise<string>} "granted" | "denied" | "prompt" | "unknown"
 */
export async function queryPermissionState(handle) {
  if (!handle || typeof handle.queryPermission !== "function") return "unknown";
  try {
    return await handle.queryPermission(PERMISSION_MODE);
  } catch {
    return "unknown";
  }
}

/**
 * Ask for write permission. Must be called from an extension page (user gesture).
 * @returns {Promise<string>} resulting permission state
 */
export async function requestWritePermission() {
  const handle = await getRootHandle();
  if (!handle) throw new ArchiveMissingError();
  if (typeof handle.requestPermission !== "function") {
    throw new Error("This browser does not support File System Access handles");
  }
  return handle.requestPermission(PERMISSION_MODE);
}

/**
 * Connection summary for the popup and options page.
 * @returns {Promise<{connected: boolean, name: string|null, permission: string, error: string|null}>}
 */
export async function getRootInfo() {
  try {
    const handle = await getRootHandle();
    if (!handle) return { connected: false, name: null, permission: "none", error: null };
    const permission = await queryPermissionState(handle);
    return { connected: true, name: handle.name, permission, error: null };
  } catch (error) {
    return { connected: false, name: null, permission: "error", error: String(error?.message || error) };
  }
}

/**
 * Service-worker side guard: the folder exists and is writable right now.
 * @returns {Promise<FileSystemDirectoryHandle>}
 */
async function requireWritableRoot() {
  const handle = await getRootHandle();
  if (!handle) throw new ArchiveMissingError();
  const permission = await queryPermissionState(handle);
  if (permission !== "granted") throw new ArchivePermissionError(permission);
  return handle;
}

/**
 * Resolve (and optionally create) the archive sub-folder.
 * @param {FileSystemDirectoryHandle} root
 * @param {string} subfolder
 * @param {boolean} create
 * @returns {Promise<FileSystemDirectoryHandle|null>}
 */
async function resolveDirectory(root, subfolder, create) {
  const segments = String(subfolder || "")
    .split("/")
    .map((segment) => segment.trim())
    .filter(Boolean);

  let directory = root;
  for (const segment of segments) {
    if (segment === "." || segment === ".." || /[<>:"/\\|?*\u0000-\u001f]/.test(segment)) {
      throw new Error(`Unsafe folder segment: ${segment}`);
    }
    try {
      directory = await directory.getDirectoryHandle(segment, { create });
    } catch (error) {
      if (error?.name === "NotFoundError" && !create) return null;
      throw error;
    }
  }
  return directory;
}

/**
 * @param {string} subfolder
 * @param {string} filename
 * @returns {string}
 */
export function archivePath(subfolder, filename) {
  return [String(subfolder || "").trim(), filename].filter(Boolean).join("/");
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
 * Write (or replace) a conversation file atomically-ish: Chrome's
 * createWritable() writes to a temporary file and swaps it in on close().
 *
 * @param {string} filename
 * @param {object} data
 * @param {{subfolder?: string, pretty?: boolean}} [options]
 * @returns {Promise<{filename: string, path: string, bytes: number, mode: string}>}
 */
export async function writeJsonFile(filename, data, options = {}) {
  if (!isSafeArchiveName(filename)) throw new Error(`Refusing to write unsafe file name: ${filename}`);
  const subfolder = options.subfolder || "";
  const payload = JSON.stringify(data, null, options.pretty === false ? 0 : 2);

  return enqueue(`${subfolder}/${filename}`, async () => {
    const root = await requireWritableRoot();
    const directory = await resolveDirectory(root, subfolder, true);
    const fileHandle = await directory.getFileHandle(filename, { create: true });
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
      path: archivePath(subfolder, filename),
      bytes: payload.length,
      mode: "disk"
    };
  });
}

/**
 * @param {string} filename
 * @param {{subfolder?: string}} [options]
 * @returns {Promise<{data: object, filename: string, path: string, text: string}|null>}
 */
export async function readJsonFile(filename, options = {}) {
  if (!isSafeArchiveName(filename)) return null;
  const subfolder = options.subfolder || "";
  const root = await requireReadableRoot();
  const directory = await resolveDirectory(root, subfolder, false);
  if (!directory) return null;

  let fileHandle;
  try {
    fileHandle = await directory.getFileHandle(filename);
  } catch (error) {
    if (error?.name === "NotFoundError") return null;
    throw error;
  }

  const file = await fileHandle.getFile();
  const text = await file.text();
  if (!text.trim()) return null;

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Archive file ${filename} is not valid JSON`);
  }

  return { data, filename, path: archivePath(subfolder, filename), text };
}

/**
 * @returns {Promise<FileSystemDirectoryHandle>}
 */
async function requireReadableRoot() {
  const handle = await getRootHandle();
  if (!handle) throw new ArchiveMissingError();
  const permission = await queryPermissionState(handle);
  if (permission === "denied") throw new ArchivePermissionError(permission);
  return handle;
}

/**
 * @param {string} filename
 * @param {{subfolder?: string}} [options]
 * @returns {Promise<boolean>} true when a file was removed
 */
export async function deleteFile(filename, options = {}) {
  if (!isSafeArchiveName(filename)) return false;
  const subfolder = options.subfolder || "";
  const root = await getRootHandle();
  if (!root) return false;
  const directory = await resolveDirectory(root, subfolder, false);
  if (!directory) return false;
  try {
    await directory.removeEntry(filename);
    return true;
  } catch (error) {
    if (error?.name === "NotFoundError") return false;
    throw error;
  }
}

/**
 * List every .json file in the archive sub-folder (used by the options page to
 * verify that revisits map to existing files).
 *
 * @param {{subfolder?: string}} [options]
 * @returns {Promise<Array<{name: string, size: number, lastModified: number}>>}
 */
export async function listJsonFiles(options = {}) {
  const subfolder = options.subfolder || "";
  const root = await requireReadableRoot();
  const directory = await resolveDirectory(root, subfolder, false);
  if (!directory) return [];

  const files = [];
  for await (const [name, handle] of directory.entries()) {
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
 * Round-trip probe used by "Test write" in Options.
 * @param {{subfolder?: string}} [options]
 * @returns {Promise<{ok: boolean, path: string, folder: string}>}
 */
export async function writeProbe(options = {}) {
  const subfolder = options.subfolder || "";
  const filename = ".webbuddy-write-test.json";
  const root = await requireWritableRoot();
  const directory = await resolveDirectory(root, subfolder, true);
  const fileHandle = await directory.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(JSON.stringify({ ok: true, at: new Date().toISOString() }));
  await writable.close();
  const folder = directory.name || subfolder || root.name;
  await directory.removeEntry(filename).catch(() => {});
  return { ok: true, path: archivePath(subfolder, filename), folder };
}
