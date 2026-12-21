/*
 * WebBuddy — URL canonicalisation, conversation identity and archive file naming.
 *
 * Design rules:
 *  - The canonical URL is the conversation identity. It must be stable across
 *    revisits, so hashes are dropped and tracking query parameters are pruned.
 *  - The archive file name is a pure function of (provider, canonical URL).
 *    Same chat URL -> same file name -> same file on disk on every revisit.
 *  - This module is pure (no chrome.* APIs) so it can run under Node tests.
 */

/**
 * v0.2.0: each chat stores its history in its own working folder as
 * .history-{host}-{slug}-{hash8}.json.
 */
export const HISTORY_FILENAME_TEMPLATE = ".history-{host}-{slug}-{hash8}.json";

/** Kept as an alias for older imports; the shipped name is the history name. */
export const DEFAULT_FILENAME_TEMPLATE = HISTORY_FILENAME_TEMPLATE;

/** Query parameters that never identify a conversation. */
const TRACKING_PARAM =
  /^(utm_[a-z0-9_]+|gclid|dclid|fbclid|msclkid|mc_cid|mc_eid|igshid|ref|referrer|source|si)$/i;

/** Names that Windows refuses to use as a file stem. */
const WINDOWS_RESERVED = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`)
]);

/**
 * FNV-1a 32-bit hash rendered as 8 hex characters.
 * @param {string} value
 * @param {number} [seed]
 * @returns {string}
 */
export function hashString(value, seed = 0x811c9dc5) {
  const text = String(value);
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * 128-bit-ish hash (two independent FNV streams) as 16 hex characters.
 * @param {string} value
 * @returns {string}
 */
export function hash128(value) {
  return hashString(value) + hashString(value, 0x9747b28c);
}

/**
 * Normalise a webchat URL into a stable conversation identifier.
 * Returns an empty string when the input is not an absolute http(s) URL.
 *
 * @param {string} input
 * @returns {string}
 */
export function canonicalizeUrl(input) {
  let url;
  try {
    url = new URL(String(input || ""));
  } catch {
    return "";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";

  url.hash = "";
  const host = url.hostname.toLowerCase();
  const pathname = url.pathname.replace(/\/+$/, "");

  const params = [];
  for (const [key, value] of url.searchParams) {
    if (TRACKING_PARAM.test(key)) continue;
    params.push([key, value]);
  }
  params.sort((a, b) => a[0].localeCompare(b[0]));

  const search = params.length
    ? `?${params.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("&")}`
    : "";

  return `${url.protocol}//${host}${pathname}${search}`;
}

/**
 * Storage key and identity for a conversation.
 * @param {string} provider
 * @param {string} canonicalUrl
 * @returns {string}
 */
export function conversationKey(provider, canonicalUrl) {
  return `${provider}:${hash128(canonicalUrl)}`;
}

/**
 * Human readable path fragment for a conversation URL.
 * "/a/chat/s/8f7a..." -> "a-chat-s-8f7a"; "/" -> "home".
 * @param {string} canonicalUrl
 * @returns {string}
 */
export function urlPathSlug(canonicalUrl) {
  let pathname = "";
  try {
    pathname = new URL(canonicalUrl).pathname;
  } catch {
    return "home";
  }
  const segments = pathname
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .map((segment) =>
      segment
        .replace(/[^a-zA-Z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .toLowerCase()
    )
    .filter(Boolean);

  if (!segments.length) return "home";
  const slug = segments.join("-");
  // Keep the tail of long paths (usually the conversation id lives there).
  return slug.length <= 64 ? slug : slug.slice(slug.length - 64).replace(/^-+/, "");
}

/**
 * Deterministic archive file name for a conversation URL.
 *
 * Supported tokens: {provider} {host} {path} {slug} {hash} {hash8} {hash16}
 * A hash token is mandatory for uniqueness; if the template omits one it is
 * appended automatically.
 *
 * @param {string} provider
 * @param {string} rawUrl
 * @param {string} [template]
 * @returns {string}
 */
export function archiveFileName(provider, rawUrl, template = DEFAULT_FILENAME_TEMPLATE) {
  const canonical = canonicalizeUrl(rawUrl);
  if (!canonical) {
    throw new Error("WebBuddy cannot derive a file name from an invalid conversation URL");
  }

  const url = new URL(canonical);
  const fullHash = hash128(canonical);
  const slug = urlPathSlug(canonical);
  const safeProvider = sanitizeToken(provider) || "provider";

  const values = {
    provider: safeProvider,
    host: sanitizeToken(url.hostname),
    path: slug,
    slug,
    hash: fullHash,
    hash8: fullHash.slice(0, 8),
    hash16: fullHash
  };

  let source = String(template || DEFAULT_FILENAME_TEMPLATE).trim() || DEFAULT_FILENAME_TEMPLATE;
  if (!/\{(hash|hash8|hash16)\}/i.test(source)) {
    source = /\.json$/i.test(source)
      ? source.replace(/\.json$/i, "-{hash8}.json")
      : `${source}-{hash8}.json`;
  }

  let name = source.replace(/\{([a-z0-9_]+)\}/gi, (_, token) => values[token.toLowerCase()] ?? "");

  name = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[\u00a0\s]+/g, " ")
    .replace(/_{2,}/g, "_")
    .trim()
    .replace(/[. ]+$/g, "");

  if (!name) name = `webbuddy-${values.hash8}`;
  if (!/\.json$/i.test(name)) name = `${name}.json`;

  const stem = name.slice(0, -".json".length);
  const safeStem = stem.length > 110 ? `${stem.slice(0, 110).replace(/[-_. ]+$/g, "")}-${values.hash8}` : stem;
  const finalStem = WINDOWS_RESERVED.has(safeStem.toLowerCase()) ? `_${safeStem}` : safeStem;

  return `${finalStem}.json`;
}

/**
 * Deterministic history file name stored inside a conversation's working folder.
 * @param {string} provider
 * @param {string} rawUrl
 * @param {string} [template]
 * @returns {string}
 */
export function historyFileName(provider, rawUrl, template = HISTORY_FILENAME_TEMPLATE) {
  return archiveFileName(provider, rawUrl, template);
}

/**
 * Guard used before touching the filesystem.
 * @param {string} name
 * @returns {boolean}
 */
export function isSafeArchiveName(name) {
  if (typeof name !== "string" || !name) return false;
  if (name.includes("/") || name.includes("\\") || name.includes("..")) return false;
  if (!/^[A-Za-z0-9_.][A-Za-z0-9._ -]*\.json$/i.test(name)) return false;
  return name.length <= 120;
}

/**
 * @param {string} value
 * @returns {string}
 */
function sanitizeToken(value) {
  return String(value || "")
    .replace(/[^a-zA-Z0-9.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
