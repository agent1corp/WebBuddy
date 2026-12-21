/*
 * WebBuddy — tiny DOM simulation used by the content-script tests.
 *
 * It implements only what WebBuddy's extractor touches: element trees,
 * attributes, class names, text content, compound CSS selectors (tag, .class,
 * #id, [attr], [attr="v"], ^=, $=, *=, ~= with optional " i" flag) and
 * descendant queries. Driver selectors deliberately use no combinators, so
 * that subset is enough to test the real content.js unmodified.
 */

export class FakeElement {
  /**
   * @param {string} tagName
   * @param {{attrs?: Record<string, string>, text?: string, children?: FakeElement[]}} [options]
   */
  constructor(tagName, options = {}) {
    this.tagName = String(tagName);
    this._attrs = new Map(Object.entries(options.attrs || {}).map(([key, value]) => [key.toLowerCase(), String(value)]));
    this._text = options.text || "";
    this.children = options.children || [];
    this.parentElement = null;
    this.style = {};
    this.dataset = {};
    this._listeners = new Map();
    this.shadowRoot = null;
    for (const child of this.children) child.parentElement = this;
  }

  get className() {
    return this._attrs.get("class") || "";
  }

  set className(value) {
    this._attrs.set("class", String(value));
  }

  get id() {
    return this._attrs.get("id") || "";
  }

  set id(value) {
    this._attrs.set("id", String(value));
  }

  append(...nodes) {
    for (const node of nodes) {
      if (!node) continue;
      node.parentElement = this;
      this.children.push(node);
    }
  }

  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
  }

  addEventListener(type, listener) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(listener);
  }

  dispatch(type, event = {}) {
    for (const listener of this._listeners.get(type) || []) listener({ type, target: this, ...event });
  }

  click() {
    this.dispatch("click");
  }

  attachShadow() {
    this.shadowRoot = new FakeElement("shadow-root");
    return this.shadowRoot;
  }

  getBoundingClientRect() {
    const left = parseFloat(this.style.left) || 0;
    const top = parseFloat(this.style.top) || 0;
    return { left, top, width: 100, height: 32, right: left + 100, bottom: top + 32 };
  }

  setPointerCapture() {}

  releasePointerCapture() {}

  getAttribute(name) {
    const key = String(name).toLowerCase();
    return this._attrs.has(key) ? this._attrs.get(key) : null;
  }

  setAttribute(name, value) {
    this._attrs.set(String(name).toLowerCase(), String(value));
  }

  setText(value) {
    this._text = String(value);
    return this;
  }

  get textContent() {
    return [this._text, ...this.children.map((child) => child.textContent)].filter(Boolean).join("\n");
  }

  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }

  get innerText() {
    return this.textContent;
  }

  get descendants() {
    const out = [];
    for (const child of this.children) {
      out.push(child);
      out.push(...child.descendants);
    }
    return out;
  }

  matches(selector) {
    return matchesSelector(this, selector);
  }

  querySelectorAll(selector) {
    return this.descendants.filter((element) => matchesSelector(element, selector));
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

/**
 * @param {string} selector
 * @returns {string[]}
 */
function splitSelectors(selector) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const char of String(selector)) {
    if (char === "[") depth += 1;
    else if (char === "]") depth = Math.max(0, depth - 1);
    if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

/**
 * @param {FakeElement} element
 * @param {string} selector
 * @returns {boolean}
 */
export function matchesSelector(element, selector) {
  return splitSelectors(selector).some((compound) => matchesCompound(element, compound));
}

/**
 * @param {FakeElement} element
 * @param {string} compound
 * @returns {boolean}
 */
function matchesCompound(element, compound) {
  let rest = compound.trim();

  const tag = /^([a-zA-Z][\w-]*|\*)/.exec(rest);
  if (tag) {
    if (tag[1] !== "*" && element.tagName.toLowerCase() !== tag[1].toLowerCase()) return false;
    rest = rest.slice(tag[0].length);
  }

  while (rest.length) {
    rest = rest.replace(/^\s+/, "");
    if (!rest.length) break;

    if (rest[0] === ".") {
      const match = /^\.([\w-]+)/.exec(rest);
      if (!match) return false;
      if (!element.className.split(/\s+/).includes(match[1])) return false;
      rest = rest.slice(match[0].length);
      continue;
    }

    if (rest[0] === "#") {
      const match = /^#([\w-]+)/.exec(rest);
      if (!match) return false;
      if (element.getAttribute("id") !== match[1]) return false;
      rest = rest.slice(match[0].length);
      continue;
    }

    if (rest[0] === "[") {
      const match = /^\[\s*([\w-]+)\s*(?:([\^$*~]?=)\s*"([^"]*)"\s*([iIsS])?\s*)?\]/.exec(rest);
      if (!match) return false;
      const [, name, operator, value, flag] = match;
      let actual = element.getAttribute(name);
      if (actual == null) return false;
      let expected = value ?? "";
      if (operator) {
        if (flag && flag.toLowerCase() === "i") {
          actual = actual.toLowerCase();
          expected = expected.toLowerCase();
        }
        if (operator === "=" && actual !== expected) return false;
        if (operator === "^=" && !actual.startsWith(expected)) return false;
        if (operator === "$=" && !actual.endsWith(expected)) return false;
        if (operator === "*=" && !actual.includes(expected)) return false;
        if (operator === "~=" && !actual.split(/\s+/).includes(expected)) return false;
      }
      rest = rest.slice(match[0].length);
      continue;
    }

    if (rest.startsWith(":not(") || rest.startsWith(":has(")) {
      const isHas = rest.startsWith(":has(");
      const open = rest.indexOf("(");
      const close = findClosingParen(rest, open);
      if (close === -1) return false;
      const inner = rest.slice(open + 1, close).trim();
      const innerMatches = element.querySelectorAll(inner).length > 0;
      if (isHas && !innerMatches) return false;
      if (!isHas && matchesCompound(element, inner)) return false;
      rest = rest.slice(close + 1);
      continue;
    }

    return false;
  }

  return true;
}

/**
 * @param {string} text
 * @param {number} openIndex index of "("
 * @returns {number}
 */
function findClosingParen(text, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    if (text[index] === "(") depth += 1;
    else if (text[index] === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/**
 * @param {string} tagName
 * @param {{attrs?: Record<string, string>, text?: string, children?: FakeElement[]}} [options]
 * @returns {FakeElement}
 */
export function el(tagName, options) {
  return new FakeElement(tagName, options);
}

/**
 * @param {{title?: string, elements?: FakeElement[]}} [options]
 * @returns {object}
 */
export function createDocument(options = {}) {
  const body = new FakeElement("body", { children: options.elements || [] });
  const html = new FakeElement("html", { children: [body] });

  return {
    title: options.title || "Test conversation",
    documentElement: html,
    body,
    createElement(tagName) {
      return new FakeElement(tagName);
    },
    querySelectorAll(selector) {
      return html.querySelectorAll(selector);
    },
    querySelector(selector) {
      return html.querySelector(selector);
    }
  };
}

/**
 * Install browser globals and load the real content.js in the current context.
 *
 * @param {{document: object, driver: object, settings: object, href: string, workspace?: object|null}} scenario
 * @returns {Promise<{sent: Array<object>, trigger: () => void, listener: Function|null, cleanup: () => void}>}
 */
export async function loadContentScript(scenario) {
  const href = scenario.href || "https://chatgpt.com/c/test";
  const hostname = new URL(href).hostname;
  let workspace =
    scenario.workspace === undefined
      ? { selected: true, name: "Workspace", permission: "granted", folder: "Workspace" }
      : scenario.workspace;
  const sent = [];
  const observers = [];
  const intervals = new Set();
  const localStore = new Map(Object.entries(scenario.storage || {}));
  const state = { sent, listener: null, observers, storageListener: null };

  globalThis.document = scenario.document;
  globalThis.location = { href, hostname, origin: new URL(href).origin };
  globalThis.window = { addEventListener() {}, innerWidth: 1024, innerHeight: 768 };
  globalThis.__webbuddyContentLoaded = false;

  globalThis.MutationObserver = class {
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe() {}
    disconnect() {}
  };

  const nativeSetInterval = globalThis.setInterval;
  globalThis.setInterval = (callback, delay) => {
    const id = nativeSetInterval(callback, delay);
    intervals.add(id);
    return id;
  };

  globalThis.chrome = {
    runtime: {
      async sendMessage(message) {
        sent.push(message);
        if (message.type === "WEBBUDDY_CONFIG") {
          return { ok: true, driver: scenario.driver, settings: scenario.settings, workspace };
        }
        if (message.type === "WEBBUDDY_WORKSPACE_STATE") {
          return { ok: true, workspace };
        }
        if (message.type === "WEBBUDDY_SNAPSHOT") {
          return { ok: true, count: message.payload.messages.length };
        }
        return { ok: true };
      },
      onMessage: {
        addListener(listener) {
          state.listener = listener;
        }
      }
    },
    storage: {
      local: {
        async get(keys) {
          const result = {};
          if (keys == null) {
            for (const [key, value] of localStore) result[key] = structuredClone(value);
            return result;
          }
          if (typeof keys === "string") {
            if (localStore.has(keys)) result[keys] = structuredClone(localStore.get(keys));
            return result;
          }
          if (Array.isArray(keys)) {
            for (const key of keys) if (localStore.has(key)) result[key] = structuredClone(localStore.get(key));
            return result;
          }
          for (const [key, fallback] of Object.entries(keys)) {
            result[key] = localStore.has(key) ? structuredClone(localStore.get(key)) : fallback;
          }
          return result;
        },
        async set(items) {
          for (const [key, value] of Object.entries(items)) localStore.set(key, structuredClone(value));
        },
        async remove(keys) {
          for (const key of Array.isArray(keys) ? keys : [keys]) localStore.delete(key);
        }
      },
      onChanged: {
        addListener(listener) {
          state.storageListener = listener;
        }
      }
    }
  };

  const { readFileSync } = await import("node:fs");
  const { runInThisContext } = await import("node:vm");
  const source = readFileSync(new URL("../content.js", import.meta.url), "utf8");
  runInThisContext(source, { filename: "content.js" });

  await sleep(60);

  return {
    sent,
    get listener() {
      return state.listener;
    },
    trigger() {
      for (const observer of observers) observer.callback();
    },
    setWorkspace(next) {
      workspace = next;
    },
    storageChanged(changes) {
      if (state.storageListener) state.storageListener(changes, "local");
    },
    storage: localStore,
    cleanup() {
      for (const id of intervals) clearInterval(id);
      intervals.clear();
    }
  };
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
