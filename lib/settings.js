/*
 * WebBuddy — settings, driver overrides and run status.
 * Everything persistent is stored in chrome.storage.local so service worker
 * restarts never lose configuration.
 */

import { DEFAULT_FILENAME_TEMPLATE } from "./naming.js";
import { buildDrivers, normalizeDriver, validateDriver, DEFAULT_DRIVERS } from "./drivers.js";

const SETTINGS_KEY = "webbuddy:settings";
const DRIVERS_KEY = "webbuddy:drivers";
const DRIVER_DEFAULTS_KEY = "webbuddy:driverDefaults";
const STATUS_KEY = "webbuddy:status";

export const DEFAULT_SETTINGS = Object.freeze({
  /** Sub-folder inside the user-chosen archive directory ("" = directory root). */
  subfolder: "WebBuddy",
  /** Deterministic name template; must keep a {hash} token for uniqueness. */
  filenameTemplate: DEFAULT_FILENAME_TEMPLATE,
  /** Debounce between DOM mutation and extraction. */
  debounceMs: 700,
  /** Do not persist while the provider is still streaming a response. */
  skipWhileStreaming: true,
  /** Bubble removed from the page becomes a tombstone (CRUD delete). */
  markMissingAsDeleted: true,
  stableParts: true,
  /** Read the archived JSON before merging, so revisits stay in sync. */
  preferDiskOnLoad: true,
  /** Mirror every conversation into the chosen folder. */
  writeToDisk: true,
  /** Maintain a WebBuddy/index.json catalogue in the folder. */
  writeIndexFile: true,
  /** Hard cap on stored messages per conversation. */
  maxMessages: 20000,
  /** How many deleted-message tombstones to remember. */
  maxTombstones: 500
});

const MAX_SUBFOLDER_SEGMENTS = 5;
const MAX_SEGMENT_LENGTH = 48;

/**
 * Current settings, merged with defaults and clamped to valid ranges.
 * @returns {Promise<object>}
 */
export async function getSettings() {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return normalizeSettings(data[SETTINGS_KEY]);
}

/**
 * @param {object} [raw]
 * @returns {object}
 */
export function normalizeSettings(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const debounce = Number(source.debounceMs);
  const maxMessages = Number(source.maxMessages);
  const maxTombstones = Number(source.maxTombstones);

  return {
    subfolder: normalizeSubfolder(source.subfolder ?? DEFAULT_SETTINGS.subfolder),
    filenameTemplate: normalizeTemplate(source.filenameTemplate),
    debounceMs: Number.isFinite(debounce)
      ? Math.min(5000, Math.max(150, Math.round(debounce)))
      : DEFAULT_SETTINGS.debounceMs,
    skipWhileStreaming: toBoolean(source.skipWhileStreaming, DEFAULT_SETTINGS.skipWhileStreaming),
    markMissingAsDeleted: toBoolean(source.markMissingAsDeleted, DEFAULT_SETTINGS.markMissingAsDeleted),
    stableParts: toBoolean(source.stableParts, DEFAULT_SETTINGS.stableParts),
    preferDiskOnLoad: toBoolean(source.preferDiskOnLoad, DEFAULT_SETTINGS.preferDiskOnLoad),
    writeToDisk: toBoolean(source.writeToDisk, DEFAULT_SETTINGS.writeToDisk),
    writeIndexFile: toBoolean(source.writeIndexFile, DEFAULT_SETTINGS.writeIndexFile),
    maxMessages: Number.isFinite(maxMessages)
      ? Math.min(100000, Math.max(100, Math.round(maxMessages)))
      : DEFAULT_SETTINGS.maxMessages,
    maxTombstones: Number.isFinite(maxTombstones)
      ? Math.min(5000, Math.max(0, Math.round(maxTombstones)))
      : DEFAULT_SETTINGS.maxTombstones
  };
}

/**
 * Patch and persist settings.
 * @param {object} patch
 * @returns {Promise<object>} the stored settings
 */
export async function saveSettings(patch) {
  const current = await getSettings();
  const next = normalizeSettings({ ...current, ...(patch || {}) });
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

/**
 * Effective drivers: shipped defaults, then saved per-provider defaults, then
 * live overrides.
 * @returns {Promise<Record<string, object>>}
 */
export async function getDrivers() {
  const [overrides, defaults] = await Promise.all([getDriverOverrides(), getDriverDefaults()]);
  return buildDrivers(overrides, defaults);
}

/**
 * @returns {Promise<Record<string, object>>}
 */
export async function getDriverOverrides() {
  const data = await chrome.storage.local.get(DRIVERS_KEY);
  const value = data[DRIVERS_KEY];
  return value && typeof value === "object" ? value : {};
}

/**
 * Per-provider defaults saved from Options ("Save to default"). They replace
 * the shipped base for that provider, so a later reset restores them.
 * @returns {Promise<Record<string, object>>}
 */
export async function getDriverDefaults() {
  const data = await chrome.storage.local.get(DRIVER_DEFAULTS_KEY);
  const value = data[DRIVER_DEFAULTS_KEY];
  return value && typeof value === "object" ? value : {};
}

/**
 * Persist one provider's current values as its default.
 * @param {string} id
 * @param {object} raw
 * @returns {Promise<object>} the stored default (with `savedAt`)
 */
export async function saveDriverDefault(id, raw) {
  const base = DEFAULT_DRIVERS[id] || {};
  const driver = normalizeDriver({ ...(raw || {}), id }, base);
  const errors = validateDriver(driver);
  if (errors.length) throw new Error(errors.join(" · "));

  const defaults = await getDriverDefaults();
  defaults[id] = { ...driver, savedAt: new Date().toISOString() };
  await chrome.storage.local.set({ [DRIVER_DEFAULTS_KEY]: defaults });
  return defaults[id];
}

/**
 * Drop a saved default and fall back to the shipped driver.
 * @param {string} id
 * @returns {Promise<void>}
 */
export async function clearDriverDefault(id) {
  const defaults = await getDriverDefaults();
  delete defaults[id];
  await chrome.storage.local.set({ [DRIVER_DEFAULTS_KEY]: defaults });
}

/**
 * Persist a driver override for one provider. Fields missing from `raw` are
 * inherited from the provider's effective default (saved default, else shipped).
 * @param {string} id
 * @param {object} raw
 * @returns {Promise<object>} the stored driver
 */
export async function saveDriver(id, raw) {
  const defaults = await getDriverDefaults();
  const base = defaults[id] || DEFAULT_DRIVERS[id] || {};
  const driver = normalizeDriver({ ...(raw || {}), id }, base);
  const errors = validateDriver(driver);
  if (errors.length) throw new Error(errors.join(" · "));

  const overrides = await getDriverOverrides();
  overrides[id] = driver;
  await chrome.storage.local.set({ [DRIVERS_KEY]: overrides });
  return driver;
}

/**
 * Drop the override and return to the built-in driver.
 * @param {string} id
 */
export async function resetDriver(id) {
  const overrides = await getDriverOverrides();
  delete overrides[id];
  await chrome.storage.local.set({ [DRIVERS_KEY]: overrides });
}

/**
 * @returns {Promise<object>}
 */
export async function getStatus() {
  const data = await chrome.storage.local.get(STATUS_KEY);
  const value = data[STATUS_KEY];
  return value && typeof value === "object" ? value : {};
}

/**
 * Merge a partial status update.
 * @param {object} patch
 * @returns {Promise<object>}
 */
export async function setStatus(patch) {
  const current = await getStatus();
  const next = { ...current, ...(patch || {}) };
  await chrome.storage.local.set({ [STATUS_KEY]: next });
  return next;
}

/**
 * Sanitise a sub-folder path ("WebBuddy/chats" -> "WebBuddy/chats").
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeSubfolder(value) {
  const segments = String(value ?? "")
    .split(/[\\/]+/)
    .map((segment) => segment.trim())
    .filter(Boolean)
    .filter((segment) => segment !== "." && segment !== "..")
    .map((segment) => segment.replace(/[<>:"|?*\u0000-\u001f]/g, "").replace(/[. ]+$/g, ""))
    .filter(Boolean)
    .slice(0, MAX_SUBFOLDER_SEGMENTS)
    .map((segment) => segment.slice(0, MAX_SEGMENT_LENGTH));

  return segments.join("/");
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeTemplate(value) {
  const template = String(value ?? "").trim();
  return template || DEFAULT_FILENAME_TEMPLATE;
}

/**
 * @param {unknown} value
 * @param {boolean} fallback
 * @returns {boolean}
 */
function toBoolean(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") return value === "true" || value === "1" || value === "on";
  return !!value;
}
