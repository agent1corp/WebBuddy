/*
 * WebBuddy — provider drivers.
 *
 * A driver is pure configuration: which DOM nodes are messages, where the role
 * and the text live, how to recognise a streaming response. Nothing in this
 * file talks to chrome.* so it is shared by the service worker, the options
 * page and the Node test suite.
 *
 * Three core drivers live here (ChatGPT, DeepSeek, Z.ai); every other provider
 * ships in ./driver-catalog.js. As of v0.1.2 the catalog carries the selectors
 * that were verified against logged-in live DOMs, so the built-in defaults match
 * what the driver editor used to store as per-user overrides. Every field can
 * still be overridden from Options → Drivers, because provider DOMs are not APIs
 * and change without notice.
 */

export const DRIVER_SCHEMA_VERSION = 1;

import { EXTRA_DRIVERS } from "./driver-catalog.js";

export const DEFAULT_DRIVERS = {
  chatgpt: {
    id: "chatgpt",
    label: "ChatGPT",
    enabled: true,
    hosts: ["chatgpt.com", "www.chatgpt.com"],
    selectors: {
      /*
       * 2026 ChatGPT (Codex-based web UI) dropped the old data-message-author-role
       * / conversation-turn markup. Roles are now explicit attributes:
       *   [data-user-message-bubble]        user prompt bubble
       *   [data-chatgpt-assistant-response] assistant response wrapper
       *   [data-response-body="<uuid>"]     per-response body (stable id)
       */
      message: [
        '[data-user-message-bubble="true"]',
        "[data-chatgpt-assistant-response]",
        "[data-response-body]",
        'article[data-testid^="conversation-turn"]',
        "[data-message-author-role]"
      ],
      role: ['[data-user-message-bubble="true"]', "[data-chatgpt-assistant-response]"],
      roleAttribute: null,
      roleValues: {
        user: "user",
        human: "user",
        assistant: "assistant",
        ai: "assistant",
        system: "system"
      },
      id: ["[data-response-body]"],
      idAttribute: "data-response-body",
      content: [],
      exclude: ['[data-message-author-role="system"]'],
      title: ["h1", '[data-testid="conversation-title"]']
    },
    roleSelectors: {
      user: ['[data-user-message-bubble="true"]'],
      assistant: ["[data-chatgpt-assistant-response]", "[data-response-body]"]
    },
    contentParts: [
      { selector: '[data-markdown-text-style="assistant-message"]', type: "text" },
      { selector: "[data-turn-disclosure-button]", type: "thinking" }
    ],
    roleMarkers: [],
    streaming: [
      'button[data-testid="stop-button"]',
      'button[aria-label*="stop" i]',
      'button[aria-label*="Stop" i]'
    ],
    roleFallback: "unknown",
    virtualized: true,
    debounceMs: null
  },

  deepseek: {
    id: "deepseek",
    label: "DeepSeek",
    enabled: true,
    hosts: ["chat.deepseek.com"],
    selectors: {
      message: [".ds-message", "div[data-message-id]", '[data-testid*="message"]'],
      role: ["[data-role]"],
      roleAttribute: "data-role",
      roleValues: {
        user: "user",
        human: "user",
        assistant: "assistant",
        ai: "assistant",
        system: "system"
      },
      id: ["[data-message-id]"],
      idAttribute: "data-message-id",
      content: [".ds-markdown", ".markdown", '[class*="markdown"]', '[class*="content"]'],
      exclude: ['[data-role="system"]'],
      title: ["h1", '[class*="title"]']
    },
    /*
     * DeepSeek's turn structure (2026): the assistant .ds-message contains the
     * reasoning blocks (.ds-think-content), search/read summary rows and the
     * final answer (.ds-assistant-message-main-content). The old content
     * selector matched the first .ds-markdown - inside the reasoning - which is
     * why the final answer used to be missing.
     */
    contentParts: [
      { selector: ".ds-think-content", type: "thinking" },
      { pattern: "^(Found \\d+ web pages|Read \\d+ pages)", type: "tool" },
      { selector: ".ds-assistant-message-main-content", type: "text" }
    ],
    roleSelectors: {
      user: [".ds-message:not(:has(.ds-think-content)):not(:has(.ds-assistant-message-main-content))"],
      assistant: [".ds-message:has(.ds-think-content)", ".ds-message:has(.ds-assistant-message-main-content)"]
    },
    roleMarkers: [
      { pattern: "user|question|human", flags: "i", role: "user" },
      { pattern: "assistant|answer|reply|bot", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="stop" i]', '[class*="stop-generat" i]'],
    roleFallback: "alternate",
    virtualized: true,
    debounceMs: null
  },

  zai: {
    id: "zai",
    label: "Z.ai",
    enabled: true,
    hosts: ["zchat.z.ai", "chat.z.ai"],
    selectors: {
      message: [
        ".user-message",
        ".chat-markdown",
        "[data-message-id]",
        "div[data-role]",
        ".chat-message",
        '[class*="message-item"]',
        '[class*="chat-item"]'
      ],
      role: ["[data-role]"],
      roleAttribute: "data-role",
      roleValues: {
        user: "user",
        human: "user",
        assistant: "assistant",
        ai: "assistant",
        system: "system"
      },
      id: [],
      idAttribute: "id",
      content: ['[data-user-bubble="true"]', ".markdown-body", ".markdown", '[class*="markdown"]', '[class*="content"]'],
      exclude: ['[data-role="system"]'],
      title: ["h1", '[class*="title"]']
    },
    /*
     * Z.ai renders user and assistant turns with different markup and no
     * shared role attribute: the query lives in .user-message/.chat-user
     * (text node [data-user-bubble="true"]), the answer is a .chat-assistant
     * turn containing several .chat-markdown blocks, tool traces and a
     * "Thought Process" disclosure. Declaring the turn roots keeps one
     * message per turn instead of one per text block.
     */
    roleSelectors: {
      user: [".user-message", ".chat-user", '[data-user-bubble="true"]'],
      assistant: [".chat-assistant"]
    },
    /*
     * Everything visible inside a turn, in DOM order. The Thought Process
     * block and tool traces are captured as typed parts so the assistant turn
     * keeps its full reasoning/tool context instead of only the final prose.
     */
    contentParts: [
      { selector: 'div[class*="not-prose"][class*="w-7"]:not(.toolCallTrace)', type: "thinking" },
      { selector: ".toolCallTrace", type: "tool" },
      { selector: ".chat-markdown", type: "text" }
    ],
    roleMarkers: [
      { pattern: "user|question|human", flags: "i", role: "user" },
      { pattern: "assistant|answer|reply|bot", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="stop" i]', '[class*="generating" i]'],
    roleFallback: "unknown",
    virtualized: true,
    debounceMs: null
  },
  ...EXTRA_DRIVERS
};

/** Allowed fallback strategies when a role cannot be inferred from the DOM. */
export const ROLE_FALLBACKS = Object.freeze(["alternate", "unknown"]);
export const KNOWN_ROLES = Object.freeze(["user", "assistant", "system"]);
export const CONTENT_PART_TYPES = Object.freeze(["text", "thinking", "tool", "tool_result"]);

/**
 * Coerce a value into a de-duplicated list of non-empty strings.
 * @param {unknown} value
 * @returns {string[]}
 */
export function asStringList(value) {
  const raw = Array.isArray(value) ? value : value == null ? [] : [value];
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

/**
 * @param {unknown} value
 * @returns {string|null}
 */
function asOptionalString(value) {
  if (value == null) return null;
  const trimmed = String(value).trim();
  return trimmed || null;
}

/**
 * Normalise a host list: strip protocol/path, lowercase, de-duplicate.
 * @param {unknown} hosts
 * @returns {string[]}
 */
export function normalizeHosts(hosts) {
  return asStringList(hosts)
    .map((host) =>
      host
        .replace(/^[a-z]+:\/\//i, "")
        .replace(/\/.*$/, "")
        .replace(/:\d+$/, "")
        .toLowerCase()
    )
    .filter((host) => /^[a-z0-9.-]+$/.test(host));
}

/**
 * @param {unknown} values
 * @param {object} base
 * @returns {Record<string, string>}
 */
function normalizeRoleValues(values, base = {}) {
  const merged = { ...(base || {}), ...(values && typeof values === "object" ? values : {}) };
  const out = {};
  for (const [value, role] of Object.entries(merged)) {
    const key = String(value).trim().toLowerCase();
    const target = String(role || "").trim().toLowerCase();
    if (!key || !KNOWN_ROLES.includes(target)) continue;
    out[key] = target;
  }
  return out;
}

/**
 * @param {unknown} markers
 * @param {object} base
 * @returns {Array<{pattern: string, flags: string, role: string}>}
 */
function normalizeRoleMarkers(markers, base = []) {
  const source = Array.isArray(markers) ? markers : markers == null ? base : [markers];
  const out = [];
  for (const marker of Array.isArray(source) ? source : []) {
    if (!marker || typeof marker !== "object") continue;
    const pattern = String(marker.pattern || "").trim();
    const role = String(marker.role || "").trim().toLowerCase();
    if (!pattern || !KNOWN_ROLES.includes(role)) continue;
    const flags = String(marker.flags || "i").replace(/[^gimsuy]/g, "");
    out.push({ pattern, flags, role });
  }
  return out;
}

/**
 * Per-role selectors. When a provider renders user and assistant turns with
 * different markup, listing both sides here is far more reliable than guessing
 * a role from position.
 *
 * @param {unknown} roleSelectors
 * @param {unknown} base
 * @returns {{user: string[], assistant: string[]}}
 */
function normalizeRoleSelectors(roleSelectors, base) {
  const source = roleSelectors && typeof roleSelectors === "object" ? roleSelectors : base && typeof base === "object" ? base : {};
  return {
    user: asStringList(source.user),
    assistant: asStringList(source.assistant)
  };
}

/**
 * Ordered content blocks inside one message/turn. A part declares either a CSS
 * selector or a text pattern (regex) plus a semantic type, so a multi-block
 * assistant turn is stored as a single message with structured parts.
 *
 * @param {unknown} parts
 * @param {unknown} base
 * @returns {Array<{selector?: string, pattern?: string, type: string}>}
 */
function normalizeContentParts(parts, base = []) {
  const source = Array.isArray(parts) ? parts : parts == null ? base : [parts];
  const out = [];
  for (const part of Array.isArray(source) ? source : []) {
    if (!part || typeof part !== "object") continue;
    const selector = String(part.selector || "").trim();
    const pattern = String(part.pattern || "").trim();
    const type = String(part.type || "text").trim().toLowerCase();
    if ((!selector && !pattern) || !CONTENT_PART_TYPES.includes(type)) continue;
    if (pattern) {
      try {
        new RegExp(pattern);
      } catch {
        continue;
      }
    }
    out.push(pattern ? { pattern, type } : { selector, type });
  }
  return out;
}

/**
 * Merge an override on top of a base driver and coerce every field.
 * Works both for `normalizeDriver(raw)` and for a full re-normalisation of a
 * previously saved driver.
 *
 * @param {object} [raw]
 * @param {object} [base]
 * @returns {object}
 */
export function normalizeDriver(raw = {}, base = {}) {
  const source = raw && typeof raw === "object" ? raw : {};
  const fallback = base && typeof base === "object" ? base : {};
  const baseSelectors = fallback.selectors || {};
  const rawSelectors = source.selectors && typeof source.selectors === "object" ? source.selectors : {};

  const id = String(source.id || fallback.id || "").trim().toLowerCase();
  const label = String(source.label || fallback.label || id || "Provider").trim();

  return {
    id,
    label,
    enabled: source.enabled === undefined ? fallback.enabled !== false : !!source.enabled,
    hosts: normalizeHosts(source.hosts !== undefined ? source.hosts : fallback.hosts),
    selectors: {
      message: asStringList(rawSelectors.message !== undefined ? rawSelectors.message : baseSelectors.message),
      role: asStringList(rawSelectors.role !== undefined ? rawSelectors.role : baseSelectors.role),
      roleAttribute: asOptionalString(
        rawSelectors.roleAttribute !== undefined ? rawSelectors.roleAttribute : baseSelectors.roleAttribute
      ),
      roleValues: normalizeRoleValues(
        rawSelectors.roleValues !== undefined ? rawSelectors.roleValues : baseSelectors.roleValues,
        baseSelectors.roleValues
      ),
      id: asStringList(rawSelectors.id !== undefined ? rawSelectors.id : baseSelectors.id),
      idAttribute: asOptionalString(
        rawSelectors.idAttribute !== undefined ? rawSelectors.idAttribute : baseSelectors.idAttribute
      ),
      content: asStringList(rawSelectors.content !== undefined ? rawSelectors.content : baseSelectors.content),
      exclude: asStringList(rawSelectors.exclude !== undefined ? rawSelectors.exclude : baseSelectors.exclude),
      title: asStringList(rawSelectors.title !== undefined ? rawSelectors.title : baseSelectors.title)
    },
    roleMarkers: normalizeRoleMarkers(
      source.roleMarkers !== undefined ? source.roleMarkers : fallback.roleMarkers,
      fallback.roleMarkers
    ),
    roleSelectors: normalizeRoleSelectors(
      source.roleSelectors !== undefined ? source.roleSelectors : fallback.roleSelectors,
      fallback.roleSelectors
    ),
    contentParts: normalizeContentParts(
      source.contentParts !== undefined ? source.contentParts : fallback.contentParts,
      fallback.contentParts
    ),
    virtualized: source.virtualized === undefined ? fallback.virtualized === true : source.virtualized === true,
    streaming: asStringList(source.streaming !== undefined ? source.streaming : fallback.streaming),
    roleFallback: ROLE_FALLBACKS.includes(String(source.roleFallback || fallback.roleFallback || "").toLowerCase())
      ? String(source.roleFallback || fallback.roleFallback).toLowerCase()
      : "unknown",
    debounceMs: normalizeDebounce(source.debounceMs !== undefined ? source.debounceMs : fallback.debounceMs)
  };
}

/**
 * @param {unknown} value
 * @returns {number|null}
 */
function normalizeDebounce(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const rounded = Math.round(number);
  if (rounded < 150 || rounded > 10000) return null;
  return rounded;
}

/**
 * Validate a normalized driver. Returns a list of human readable problems.
 * @param {object} driver
 * @returns {string[]}
 */
export function validateDriver(driver) {
  const errors = [];
  if (!driver || typeof driver !== "object") return ["driver must be an object"];

  if (!/^[a-z0-9][a-z0-9_-]*$/.test(String(driver.id || ""))) {
    errors.push('id must match ^[a-z0-9][a-z0-9_-]*$');
  }
  if (!driver.hosts || !driver.hosts.length) errors.push("hosts must list at least one hostname");
  if (!driver.selectors || !driver.selectors.message || !driver.selectors.message.length) {
    errors.push("selectors.message must contain at least one CSS selector");
  }
  if (!ROLE_FALLBACKS.includes(driver.roleFallback)) {
    errors.push(`roleFallback must be one of ${ROLE_FALLBACKS.join(", ")}`);
  }
  for (const marker of driver.roleMarkers || []) {
    try {
      new RegExp(marker.pattern, marker.flags || "i");
    } catch (error) {
      errors.push(`roleMarkers pattern is invalid (${marker.pattern}): ${error.message}`);
    }
  }
  const roleSelectors = driver.roleSelectors || { user: [], assistant: [] };
  for (const [role, selectors] of Object.entries(roleSelectors)) {
    if (!Array.isArray(selectors)) {
      errors.push(`roleSelectors.${role} must be an array of CSS selectors`);
      continue;
    }
    if (role !== "user" && role !== "assistant") {
      errors.push(`roleSelectors has unsupported role "${role}"`);
    }
    for (const selector of selectors) {
      if (typeof selector !== "string" || !selector.trim()) {
        errors.push(`roleSelectors.${role} must contain non-empty CSS selectors`);
      }
    }
  }
  const overlap = (roleSelectors.user || []).filter((selector) => (roleSelectors.assistant || []).includes(selector));
  if (overlap.length) {
    errors.push(`roleSelectors: ${overlap.join(", ")} appears in both user and assistant (user wins)`);
  }

  const contentParts = driver.contentParts || [];
  if (!Array.isArray(contentParts)) {
    errors.push("contentParts must be an array of {selector, type}");
  } else {
    for (const part of contentParts) {
      if (!part || (typeof part.selector !== "string" && typeof part.pattern !== "string")) {
        errors.push("contentParts entries need a selector or a pattern");
        continue;
      }
      if (part.pattern) {
        try {
          new RegExp(part.pattern);
        } catch (error) {
          errors.push(`contentParts pattern is invalid (${part.pattern}): ${error.message}`);
        }
      }
      if (!CONTENT_PART_TYPES.includes(part.type)) {
        errors.push(`contentParts type must be one of ${CONTENT_PART_TYPES.join(", ")}`);
      }
    }
  }
  if (driver.virtualized !== undefined && typeof driver.virtualized !== "boolean") {
    errors.push("virtualized must be a boolean");
  }
  for (const selector of [
    ...(driver.selectors?.message || []),
    ...(driver.selectors?.role || []),
    ...(driver.selectors?.id || []),
    ...(driver.selectors?.content || []),
    ...(driver.selectors?.exclude || []),
    ...(driver.selectors?.title || []),
    ...(driver.streaming || [])
  ]) {
    if (typeof selector !== "string" || !selector.trim()) errors.push("selectors must be non-empty strings");
  }
  return errors;
}

/**
 * Build the effective driver map in three layers:
 *
 *   1. shipped defaults (`DEFAULT_DRIVERS`, i.e. this file + driver-catalog.js);
 *   2. per-provider saved defaults ("Save to default" in Options) - they replace
 *      the shipped base for that provider, so "Reset to default" restores them;
 *   3. live overrides ("Save driver"), which still win over both.
 *
 * Custom providers are only usable once their host is added to the manifest,
 * but they are kept so the configuration survives manifest edits.
 *
 * @param {Record<string, object>} [overrides] live per-provider overrides
 * @param {Record<string, object>} [savedDefaults] per-provider saved defaults
 * @returns {Record<string, object>}
 */
export function buildDrivers(overrides = {}, savedDefaults = {}) {
  const out = {};
  const source = overrides && typeof overrides === "object" ? overrides : {};
  const saved = savedDefaults && typeof savedDefaults === "object" ? savedDefaults : {};

  const bases = { ...DEFAULT_DRIVERS };
  for (const [id, raw] of Object.entries(saved)) {
    if (!raw || typeof raw !== "object") continue;
    const normalized = normalizeDriver({ ...raw, id }, DEFAULT_DRIVERS[id] || {});
    if (normalized.id && normalized.hosts.length) bases[normalized.id] = normalized;
  }

  for (const [id, base] of Object.entries(bases)) {
    const normalized = normalizeDriver(source[id] || {}, base);
    normalized.id = id;
    out[id] = normalized;
  }

  for (const [id, raw] of Object.entries(source)) {
    if (out[id] || !raw || typeof raw !== "object") continue;
    const custom = normalizeDriver({ ...raw, id }, {});
    if (custom.id && custom.hosts.length) out[custom.id] = custom;
  }

  return out;
}

/**
 * Find the driver responsible for a hostname.
 * @param {Record<string, object>} drivers
 * @param {string} hostname
 * @returns {object|null}
 */
export function findDriverForHost(drivers, hostname) {
  const host = String(hostname || "").toLowerCase();
  if (!host) return null;
  for (const driver of Object.values(drivers || {})) {
    if (!driver || driver.enabled === false) continue;
    if ((driver.hosts || []).some((candidate) => host === candidate || host.endsWith(`.${candidate}`))) {
      return driver;
    }
  }
  return null;
}

/**
 * Match patterns for chrome.tabs.query / chrome.scripting.
 * @param {object} driver
 * @returns {string[]}
 */
export function driverHostPatterns(driver) {
  return (driver?.hosts || []).map((host) => `*://${host}/*`);
}
