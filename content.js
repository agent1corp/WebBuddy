/*
 * WebBuddy — content script.
 *
 * Reads the rendered chat and reports each distinct state to the service
 * worker. It never writes files and never stores anything itself; all durable
 * work happens in the background (single writer, no duplicate files).
 *
 * The driver (selectors, role detection, streaming detection) comes from the
 * background, which merges built-in defaults with the user's overrides.
 */

(() => {
  "use strict";

  if (globalThis.__webbuddyContentLoaded) return;
  globalThis.__webbuddyContentLoaded = true;

  const HOSTNAME = location.hostname;
  const ROLE_NAMES = new Set(["user", "assistant", "system"]);
  const ROLE_FALLBACKS = new Set(["alternate", "unknown"]);
  const CONTENT_PART_TYPES = new Set(["text", "thinking", "tool", "tool_result"]);

  /** @type {ReturnType<typeof normalizeDriverConfig>|null} */
  let driver = null;
  let settings = { debounceMs: 700, skipWhileStreaming: true };
  let workspace = null;

  let debounceTimer = 0;
  let lastSignature = "";
  let lastHref = location.href;
  let observer = null;
  let urlPoll = 0;
  let streamingSince = 0;
  let folderButton = null;
  let folderHost = null;
  let folderDrag = null;
  let folderPosition = null;
  let suppressFolderClick = false;

  /* ---------------------------------------------------------------- */
  /* plumbing                                                          */
  /* ---------------------------------------------------------------- */

  /**
   * @param {object} message
   * @returns {Promise<object>}
   */
  async function send(message) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    }
  }

  /**
   * @param {unknown} value
   * @returns {string[]}
   */
  function asList(value) {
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
   * Defensive normalisation: the background already normalises drivers, but a
   * dry run from the options page may carry a hand-edited object.
   * @param {object} raw
   * @returns {object}
   */
  function normalizeDriverConfig(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const selectors = source.selectors && typeof source.selectors === "object" ? source.selectors : {};
    const fallback = String(source.roleFallback || "").toLowerCase();

    return {
      id: String(source.id || "").trim(),
      label: String(source.label || source.id || "provider"),
      selectors: {
        message: asList(selectors.message),
        role: asList(selectors.role),
        roleAttribute: selectors.roleAttribute ? String(selectors.roleAttribute) : null,
        roleValues: selectors.roleValues && typeof selectors.roleValues === "object" ? selectors.roleValues : {},
        id: asList(selectors.id),
        idAttribute: selectors.idAttribute ? String(selectors.idAttribute) : null,
        content: asList(selectors.content),
        exclude: asList(selectors.exclude),
        title: asList(selectors.title)
      },
      roleMarkers: Array.isArray(source.roleMarkers)
        ? source.roleMarkers.filter((marker) => marker && marker.pattern && ROLE_NAMES.has(marker.role))
        : [],
      roleSelectors: {
        user: asList(source.roleSelectors?.user),
        assistant: asList(source.roleSelectors?.assistant)
      },
      contentParts: Array.isArray(source.contentParts)
        ? source.contentParts
            .filter(
              (part) =>
                part &&
                CONTENT_PART_TYPES.has(part.type) &&
                ((typeof part.selector === "string" && part.selector.trim()) || (typeof part.pattern === "string" && part.pattern.trim()))
            )
            .map((part) => {
              const pattern = String(part.pattern || "").trim();
              if (pattern) {
                try {
                  new RegExp(pattern);
                } catch {
                  return null;
                }
                return { pattern, type: part.type };
              }
              return { selector: String(part.selector).trim(), type: part.type };
            })
            .filter(Boolean)
        : [],
      virtualized: source.virtualized === true,
      streaming: asList(source.streaming),
      roleFallback: ROLE_FALLBACKS.has(fallback) ? fallback : "unknown"
    };
  }

  /**
   * @param {object} raw
   * @returns {{debounceMs: number, skipWhileStreaming: boolean}}
   */
  function normalizeLocalSettings(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const debounce = Number(source.debounceMs);
    return {
      debounceMs: Number.isFinite(debounce) ? Math.min(5000, Math.max(150, Math.round(debounce))) : 700,
      skipWhileStreaming: source.skipWhileStreaming !== false
    };
  }

  /**
   * @param {string} text
   * @returns {string}
   */
  function cleanText(text) {
    return String(text ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  /**
   * @param {ParentNode} root
   * @param {string} selector
   * @returns {Element[]}
   */
  function queryAll(root, selector) {
    try {
      return Array.from(root.querySelectorAll(selector));
    } catch {
      return [];
    }
  }

  /* ---------------------------------------------------------------- */
  /* extraction                                                        */
  /* ---------------------------------------------------------------- */

  /**
   * Visible text of one message bubble, preferring the driver's content nodes.
   * @param {Element} node
   * @returns {string}
   */
  function contentOf(node) {
    for (const selector of driver.selectors.content) {
      let candidate = null;
      try {
        candidate = node.matches(selector) ? node : node.querySelector(selector);
      } catch {
        candidate = null;
      }
      if (!candidate) continue;
      const text = cleanText(candidate.innerText ?? candidate.textContent ?? "");
      if (text) return text;
    }
    return cleanText(node.innerText ?? node.textContent ?? "");
  }

  /**
   * Provider-native message id when the DOM exposes one.
   * @param {Element} node
   * @returns {string}
   */
  function idOf(node) {
    const attribute = driver.selectors.idAttribute;
    if (attribute) {
      const own = node.getAttribute(attribute);
      if (own) return own;
      for (const selector of driver.selectors.id) {
        const element = node.querySelector(selector);
        if (!element) continue;
        const value = element.getAttribute(attribute);
        if (value) return value;
      }
    }
    for (const fallback of ["data-message-id", "data-turn-id", "data-id"]) {
      const value = node.getAttribute(fallback);
      if (value) return value;
    }
    return "";
  }

  /**
   * @param {string} value
   * @returns {string} "user" | "assistant" | "system" | ""
   */
  function mapRoleValue(value) {
    const key = String(value || "").trim().toLowerCase();
    if (!key) return "";
    const mapped = driver.selectors.roleValues[key];
    if (mapped && ROLE_NAMES.has(mapped)) return mapped;
    if (key.includes("user") || key.includes("human")) return "user";
    if (key.includes("assistant") || key === "ai" || key.includes("bot")) return "assistant";
    if (key.includes("system") || key.includes("tool")) return "system";
    return "";
  }

  /**
   * @param {Element} node
   * @param {number} position candidate index, used by the alternate fallback
   * @returns {"user"|"assistant"|"system"|"unknown"}
   */
  function roleOf(node, position) {
    const attribute = driver.selectors.roleAttribute;

    if (attribute) {
      let value = node.getAttribute(attribute);
      if (!value) {
        for (const selector of driver.selectors.role) {
          const element = node.querySelector(selector);
          if (!element) continue;
          value = element.getAttribute(attribute) || element.getAttribute("data-role") || element.getAttribute("role");
          if (value) break;
        }
      }
      if (value) {
        const mapped = mapRoleValue(value);
        // An explicit but unknown role is never guessed at.
        return mapped || "unknown";
      }
    }

    const marker = [
      node.getAttribute("data-testid"),
      node.getAttribute("aria-label"),
      typeof node.className === "string" ? node.className : ""
    ]
      .filter(Boolean)
      .join(" ");

    for (const rule of driver.roleMarkers) {
      try {
        if (new RegExp(rule.pattern, rule.flags || "i").test(marker)) return rule.role;
      } catch {
        /* invalid pattern in a hand-edited driver */
      }
    }

    if (driver.roleFallback === "alternate") return position % 2 === 0 ? "user" : "assistant";
    return "unknown";
  }

  /**
   * @param {Element} node
   * @returns {boolean}
   */
  function isExcluded(node) {
    for (const selector of driver.selectors.exclude) {
      try {
        if (node.matches(selector) || node.querySelector(selector)) return true;
      } catch {
        /* ignore invalid selector */
      }
    }
    return false;
  }

  /**
   * Keep only the outermost selected nodes (provider selectors are often
   * nested: article > [data-message-id] > ...).
   * @param {Element} node
   * @param {Set<Element>} selected
   * @returns {boolean}
   */
  function hasSelectedAncestor(node, selected) {
    let parent = node.parentElement;
    while (parent) {
      if (selected.has(parent)) return true;
      parent = parent.parentElement;
    }
    return false;
  }

  /**
   * A single giant "message" means the selector matched a wrapper, not turns.
   * @param {Array<{text: string}>} messages
   * @returns {boolean}
   */
  function looksLikeWrapper(messages) {
    return messages.length === 1 && messages[0].text.length > 12000;
  }

  /**
   * @param {Element} node
   * @param {string} selector
   * @returns {boolean}
   */
  function matchesSelector(node, selector) {
    try {
      return node.matches(selector);
    } catch {
      return false;
    }
  }

  /**
   * @param {Element} node
   * @param {string[]} selectors
   * @returns {boolean}
   */
  function matchesAny(node, selectors) {
    return selectors.some((selector) => matchesSelector(node, selector));
  }

  /**
   * Count how many nodes each selector matches (diagnostics only).
   * @param {string[]} selectors
   * @returns {Record<string, number>}
   */
  function countMatches(selectors) {
    const counts = {};
    for (const selector of selectors) counts[selector] = queryAll(document, selector).length;
    return counts;
  }

  /**
   * Collect the typed content blocks of one message/turn in DOM order.
   * Parts can be declared as CSS selectors or as text patterns (regex): the
   * latter is how provider-specific tool rows without stable class names are
   * captured ("Found 18 web pages", "Read 2 pages"). Returns null when the
   * driver does not use parts or none are rendered.
   *
   * @param {Element} node
   * @returns {Array<{type: string, text: string}>|null}
   */
  function extractParts(node) {
    const definitions = driver.contentParts;
    if (!definitions.length) return null;

    const descendants = Array.from(node.querySelectorAll("*"));
    if (!descendants.length) return null;

    const order = new Map(descendants.map((element, index) => [element, index]));
    const matched = new Map();

    const selectorDefinitions = definitions.filter((definition) => definition.selector);
    if (selectorDefinitions.length) {
      let found = [];
      try {
        found = Array.from(node.querySelectorAll(selectorDefinitions.map((definition) => definition.selector).join(", ")));
      } catch {
        found = [];
      }
      for (const element of found) {
        const definition = selectorDefinitions.find((candidate) => matchesSelector(element, candidate.selector));
        if (definition) matched.set(element, definition.type);
      }
    }

    // Text-pattern parts: keep the outermost matching element so a summary row
    // keeps its preview text instead of collapsing to a nested label span.
    for (const definition of definitions.filter((candidate) => candidate.pattern)) {
      let pattern;
      try {
        pattern = new RegExp(definition.pattern);
      } catch {
        continue;
      }
      for (const element of descendants) {
        if (matched.has(element)) continue;
        const value = cleanText(element.innerText ?? element.textContent ?? "");
        if (!value || !pattern.test(value)) continue;
        const parent = element.parentElement;
        if (parent && parent !== node) {
          const parentValue = cleanText(parent.innerText ?? parent.textContent ?? "");
          if (parentValue && pattern.test(parentValue)) continue;
        }
        matched.set(element, definition.type);
      }
    }

    const candidates = Array.from(matched.keys()).sort((left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0));
    const selected = new Set(candidates);
    const parts = [];
    for (const element of candidates) {
      if (hasSelectedAncestor(element, selected)) continue;
      const text = cleanText(element.innerText ?? element.textContent ?? "");
      if (!text) continue;
      parts.push({ type: matched.get(element), text });
    }
    return parts.length ? parts : null;
  }

  /**
   * Flatten parts into the message content field. Non-text parts are labelled
   * so the JSON stays self-describing.
   *
   * @param {Array<{type: string, text: string}>} parts
   * @returns {string}
   */
  function partsToText(parts) {
    return parts.map((part) => (part.type === "text" ? part.text : `[${part.type}] ${part.text}`)).join("\n\n");
  }

  /* ---------------------------------------------------------------- */
  /* working-folder button                                             */
  /* ---------------------------------------------------------------- */

  /**
   * @returns {boolean}
   */
  function workspaceReady() {
    return Boolean(workspace && workspace.selected && workspace.permission === "granted");
  }

  function updateFolderButton() {
    if (!folderButton) return;
    const selected = Boolean(workspace?.selected);
    const granted = workspaceReady();
    if (selected) {
      folderButton.textContent = `📁 ${workspace.name || "Working folder"}`;
      folderButton.title = granted
        ? `Working folder: ${workspace.name}. Click to change; drag to move.`
        : `Working folder: ${workspace.name}. Permission is needed — click to re-authorise; drag to move.`;
    } else {
      folderButton.textContent = "📁 Choose working folder";
      folderButton.title = "Choose this chat's working folder. Drag to move. WebBuddy stays inactive until you do.";
    }
    folderButton.dataset.state = selected ? (granted ? "ready" : "permission") : "idle";
    folderButton.setAttribute("aria-label", folderButton.title);
  }

  /** Position is remembered per chat site. */
  function folderPositionKey() {
    return `webbuddy:folderButtonPosition:${HOSTNAME}`;
  }

  /**
   * Keep the floating button inside the viewport, even after a window resize or
   * a narrow chat window where the page's send button may be nearby.
   * @param {number} left
   * @param {number} top
   * @returns {{left: number, top: number}}
   */
  function clampFolderPosition(left, top) {
    let width = 0;
    let height = 0;
    try {
      const rect = folderHost?.getBoundingClientRect?.();
      width = Number(rect?.width) || 0;
      height = Number(rect?.height) || 0;
    } catch {
      width = 0;
      height = 0;
    }
    width = width || Number(folderHost?.offsetWidth) || 0;
    height = height || Number(folderHost?.offsetHeight) || 0;
    const viewportWidth = Number(window.innerWidth) || 0;
    const viewportHeight = Number(window.innerHeight) || 0;
    return {
      left: Math.min(Math.max(0, Number(left) || 0), Math.max(0, viewportWidth - width)),
      top: Math.min(Math.max(0, Number(top) || 0), Math.max(0, viewportHeight - height))
    };
  }

  /**
   * @param {number} left
   * @param {number} top
   * @returns {{left: number, top: number}|null}
   */
  function applyFolderPosition(left, top) {
    if (!folderHost) return null;
    const next = clampFolderPosition(left, top);
    folderPosition = next;
    folderHost.style.left = `${next.left}px`;
    folderHost.style.top = `${next.top}px`;
    folderHost.style.right = "auto";
    folderHost.style.bottom = "auto";
    return next;
  }

  async function restoreFolderPosition() {
    try {
      const key = folderPositionKey();
      const data = await chrome.storage?.local?.get?.(key);
      const saved = data?.[key];
      if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
        applyFolderPosition(saved.left, saved.top);
      }
    } catch {
      /* keep the default bottom-right corner */
    }
  }

  async function saveFolderPosition() {
    if (!folderPosition) return;
    try {
      await chrome.storage?.local?.set?.({ [folderPositionKey()]: folderPosition });
    } catch {
      /* position is a convenience; never block the picker on storage */
    }
  }

  /**
   * @param {PointerEvent} event
   */
  function startFolderDrag(event) {
    if (!folderButton || !folderHost) return;
    if (event.button !== undefined && event.button !== 0) return;
    let rect = { left: 0, top: 0 };
    try {
      rect = folderHost.getBoundingClientRect?.() || rect;
    } catch {
      /* keep the origin at 0,0 */
    }
    folderDrag = {
      pointerId: event.pointerId,
      startX: Number(event.clientX) || 0,
      startY: Number(event.clientY) || 0,
      originLeft: Number(rect.left) || 0,
      originTop: Number(rect.top) || 0,
      moved: false
    };
    folderButton.dataset.dragging = "true";
    try {
      folderButton.setPointerCapture?.(event.pointerId);
    } catch {
      /* pointer capture is optional */
    }
  }

  /**
   * @param {PointerEvent} event
   */
  function moveFolderDrag(event) {
    if (!folderDrag || event.pointerId !== folderDrag.pointerId) return;
    const dx = (Number(event.clientX) || 0) - folderDrag.startX;
    const dy = (Number(event.clientY) || 0) - folderDrag.startY;
    if (!folderDrag.moved && Math.hypot(dx, dy) < 5) return;
    folderDrag.moved = true;
    event.preventDefault?.();
    applyFolderPosition(folderDrag.originLeft + dx, folderDrag.originTop + dy);
  }

  /**
   * @param {PointerEvent} event
   */
  function endFolderDrag(event) {
    if (!folderDrag || event.pointerId !== folderDrag.pointerId) return;
    const moved = folderDrag.moved;
    folderDrag = null;
    if (folderButton) {
      folderButton.dataset.dragging = "false";
      try {
        folderButton.releasePointerCapture?.(event.pointerId);
      } catch {
        /* pointer capture is optional */
      }
    }
    if (moved) {
      suppressFolderClick = true;
      setTimeout(() => {
        suppressFolderClick = false;
      }, 350);
      void saveFolderPosition();
    }
  }

  /**
   * Small floating button, isolated in a shadow root so page CSS cannot move
   * or hide it. It is the only WebBuddy UI shown before a folder is chosen.
   * Drag it anywhere inside the viewport; the position is remembered per site.
   */
  function ensureFolderButton() {
    if (folderButton || typeof document.createElement !== "function") {
      updateFolderButton();
      return;
    }
    try {
      folderDrag = null;
      folderHost = document.createElement("div");
      folderHost.id = "webbuddy-folder-host";
      folderHost.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;pointer-events:none;";
      const root = typeof folderHost.attachShadow === "function" ? folderHost.attachShadow({ mode: "open" }) : folderHost;

      const style = document.createElement("style");
      style.textContent = `
        .webbuddy-folder-button {
          all: unset;
          pointer-events: auto;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          max-width: 190px;
          padding: 9px 13px;
          border-radius: 999px;
          background: #2563eb;
          color: #fff;
          font: 13px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
          box-shadow: 0 2px 10px rgba(0, 0, 0, .28);
          cursor: grab;
          opacity: .9;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          touch-action: none;
          user-select: none;
          -webkit-user-select: none;
        }
        .webbuddy-folder-button:hover { opacity: 1; }
        .webbuddy-folder-button[data-dragging="true"] { cursor: grabbing; }
        .webbuddy-folder-button[data-state="ready"] { background: #15803d; }
        .webbuddy-folder-button[data-state="permission"] { background: #b45309; }
      `;

      folderButton = document.createElement("button");
      folderButton.type = "button";
      folderButton.className = "webbuddy-folder-button";
      folderButton.addEventListener("click", (event) => {
        if (suppressFolderClick) {
          suppressFolderClick = false;
          event.preventDefault?.();
          return;
        }
        if (!driver) return;
        void send({
          type: "WEBBUDDY_OPEN_WORKSPACE_PICKER",
          provider: driver.id,
          providerLabel: driver.label,
          url: location.href,
          title: pageTitle()
        });
      });
      folderButton.addEventListener("pointerdown", startFolderDrag);
      folderButton.addEventListener("pointermove", moveFolderDrag);
      folderButton.addEventListener("pointerup", endFolderDrag);
      folderButton.addEventListener("pointercancel", endFolderDrag);

      root.append(style, folderButton);
      document.body.append(folderHost);
      updateFolderButton();
      void restoreFolderPosition();
    } catch {
      /* UI injection is best-effort; capture still works after the picker page */
      folderButton = null;
      folderHost = null;
      folderDrag = null;
    }
  }

  function removeFolderButton() {
    try {
      folderHost?.remove();
    } catch {
      /* the host may have been removed with the page */
    }
    folderHost = null;
    folderButton = null;
    folderDrag = null;
    suppressFolderClick = false;
  }

  /**
   * @param {Element} node
   * @param {string} role
   * @param {number} index
   * @returns {object|null}
   */
  function buildMessage(node, role, index) {
    const parts = extractParts(node);
    let text = "";
    if (parts) {
      const textParts = parts.filter((part) => part.type === "text");
      // content is the readable answer; thinking/tool stay in `parts` only.
      text = textParts.length ? textParts.map((part) => part.text).join("\n\n") : partsToText(parts);
    } else {
      text = contentOf(node);
    }
    if (!text) return null;
    const message = {
      role,
      text,
      rawId: idOf(node),
      index
    };
    if (parts) message.parts = parts;
    return message;
  }

  /**
   * @param {object} diagnostics
   * @returns {Array<object>}
   */
  function extractByRoleSelectors(diagnostics) {
    const userSelectors = driver.roleSelectors.user;
    const assistantSelectors = driver.roleSelectors.assistant;
    if (!userSelectors.length && !assistantSelectors.length) return [];

    const combined = [...userSelectors, ...assistantSelectors].join(", ");
    const found = queryAll(document, combined);
    if (!found.length) return [];

    const selected = new Set(found);
    const nodes = found.filter((node) => !hasSelectedAncestor(node, selected));

    diagnostics.roleSelectors = {
      user: countMatches(userSelectors),
      assistant: countMatches(assistantSelectors)
    };

    const messages = [];
    for (const node of nodes) {
      const role = matchesAny(node, userSelectors)
        ? "user"
        : matchesAny(node, assistantSelectors)
          ? "assistant"
          : "";
      if (!role) {
        diagnostics.skipped += 1;
        continue;
      }
      if (isExcluded(node)) {
        diagnostics.skipped += 1;
        continue;
      }
      const message = buildMessage(node, role, messages.length);
      if (!message) {
        diagnostics.skipped += 1;
        continue;
      }
      messages.push(message);
    }

    if (messages.length) {
      diagnostics.selector = "roleSelectors";
      diagnostics.candidates = nodes.length;
      diagnostics.messages = messages.length;
    }
    return messages;
  }

  /**
   * @returns {{messages: Array<object>, diagnostics: object}}
   */
  function extract() {
    const diagnostics = { selector: null, candidates: 0, messages: 0, skipped: 0, selectors: {}, roleSelectors: null, wrapperRejected: false };

    const byRole = extractByRoleSelectors(diagnostics);
    if (byRole.length) return { messages: byRole, diagnostics };

    let fallback = null;

    for (const selector of driver.selectors.message) {
      const found = queryAll(document, selector);
      diagnostics.selectors[selector] = found.length;
      if (!found.length) continue;

      const selected = new Set(found);
      const nodes = found.filter((node) => !hasSelectedAncestor(node, selected));
      if (!nodes.length) continue;

      diagnostics.skipped = 0;
      const messages = extractFromNodes(nodes, diagnostics);
      if (!messages.length) continue;

      if (looksLikeWrapper(messages)) {
        // Keep the widest candidate as a last resort: a single very long
        // message is legitimate, so never drop data because of the guard.
        diagnostics.wrapperRejected = true;
        if (!fallback) {
          fallback = { messages, selector, skipped: diagnostics.skipped, candidates: nodes.length };
        }
        continue;
      }

      diagnostics.selector = selector;
      diagnostics.candidates = nodes.length;
      diagnostics.messages = messages.length;
      return { messages, diagnostics };
    }

    if (fallback) {
      diagnostics.selector = fallback.selector;
      diagnostics.candidates = fallback.candidates;
      diagnostics.skipped = fallback.skipped;
      diagnostics.messages = fallback.messages.length;
      return { messages: fallback.messages, diagnostics };
    }

    diagnostics.messages = 0;
    return { messages: [], diagnostics };
  }

  /**
   * @param {Element[]} nodes
   * @param {object} diagnostics
   * @returns {Array<object>}
   */
  function extractFromNodes(nodes, diagnostics) {
    const messages = [];
    nodes.forEach((node) => {
      if (isExcluded(node)) {
        diagnostics.skipped += 1;
        return;
      }
      // Alternate-role fallback counts accepted bubbles, not raw candidates,
      // so an excluded notice cannot flip the user/assistant parity.
      const role = roleOf(node, messages.length);
      if (role !== "user" && role !== "assistant") {
        diagnostics.skipped += 1;
        return;
      }
      const message = buildMessage(node, role, messages.length);
      if (!message) {
        diagnostics.skipped += 1;
        return;
      }
      messages.push(message);
    });
    return messages;
  }

  /**
   * Conversation title, preferring the provider's own title node.
   * @returns {string}
   */
  function pageTitle() {
    for (const selector of driver.selectors.title) {
      const element = document.querySelector(selector);
      if (!element) continue;
      const text = cleanText(element.textContent || "");
      if (text && text.length <= 200) return text;
    }
    return cleanText(document.title) || "Untitled conversation";
  }

  /**
   * @returns {boolean}
   */
  function isStreaming() {
    for (const selector of driver.streaming) {
      try {
        if (document.querySelector(selector)) return true;
      } catch {
        /* ignore invalid selector */
      }
    }
    return false;
  }

  /* ---------------------------------------------------------------- */
  /* sync loop                                                         */
  /* ---------------------------------------------------------------- */

  /**
   * @param {Array<object>} messages
   * @returns {string}
   */
  function signatureOf(messages) {
    return JSON.stringify([
      location.href,
      pageTitle(),
      messages.map((message) => [
        message.rawId,
        message.role,
        message.text,
        message.parts ? message.parts.map((part) => `${part.type}:${part.text}`).join("|") : ""
      ])
    ]);
  }

  /**
   * @param {number} [delay]
   */
  function schedule(delay) {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      void snapshot(false);
    }, Number.isFinite(delay) ? delay : settings.debounceMs);
  }

  /**
   * @param {boolean} force
   */
  async function snapshot(force) {
    if (!driver || !workspaceReady()) return;

    if (location.href !== lastHref) {
      lastHref = location.href;
      lastSignature = "";
    }

    const { messages } = extract();
    if (!messages.length) return;

    const signature = signatureOf(messages);
    if (!force && signature === lastSignature) return;

    // Never persist a half-streamed answer; wait for the stop button to go away.
    // A misconfigured/never-clearing streaming selector must not block capture
    // forever, so give it a bounded grace period and then save what we see.
    if (settings.skipWhileStreaming && isStreaming()) {
      if (!streamingSince) streamingSince = Date.now();
      if (Date.now() - streamingSince < 20000) {
        schedule(Math.max(900, settings.debounceMs));
        return;
      }
    }
    streamingSince = 0;

    lastSignature = signature;

    const response = await send({
      type: "WEBBUDDY_SNAPSHOT",
      payload: {
        provider: driver.id,
        providerLabel: driver.label,
        url: location.href,
        title: pageTitle(),
        messages,
        capturedAt: new Date().toISOString()
      }
    });

    if (!response?.ok) {
      lastSignature = ""; // retry on the next mutation
      console.warn("[WebBuddy] snapshot rejected:", response?.error);
    }
  }

  /* ---------------------------------------------------------------- */
  /* lifecycle                                                         */
  /* ---------------------------------------------------------------- */

  /**
   * @returns {Promise<boolean>}
   */
  async function loadConfig() {
    const response = await send({ type: "WEBBUDDY_CONFIG", host: HOSTNAME, url: location.href });
    if (!response?.ok) return false;
    if (!response.driver) {
      driver = null;
      workspace = null;
      removeFolderButton();
      return false;
    }
    driver = normalizeDriverConfig(response.driver);
    settings = normalizeLocalSettings(response.settings);
    workspace = response.workspace || null;
    ensureFolderButton();
    updateFolderButton();
    return driver.selectors.message.length > 0;
  }

  function start() {
    if (!driver || !workspaceReady()) {
      stopCapture();
      return;
    }
    if (observer) return;
    observer = new MutationObserver(() => schedule());
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true
    });
    void snapshot(true);
  }

  function stopCapture() {
    const wasActive = Boolean(observer);
    if (observer) observer.disconnect();
    observer = null;
    clearTimeout(debounceTimer);
    debounceTimer = 0;
    streamingSince = 0;
    if (wasActive) void send({ type: "WEBBUDDY_CLEAR_BADGE" });
  }

  /**
   * Re-read this conversation's working-folder state and start/stop capture.
   * @param {boolean} [forceSnapshot] reconcile immediately when already active
   */
  async function refreshWorkspaceState(forceSnapshot = false) {
    if (!driver) return;
    const response = await send({ type: "WEBBUDDY_WORKSPACE_STATE", provider: driver.id, url: location.href });
    workspace = response?.ok ? response.workspace || null : null;
    updateFolderButton();

    if (!workspaceReady()) {
      stopCapture();
      return;
    }
    if (!observer) {
      start();
    } else if (forceSnapshot) {
      schedule(0);
    }
  }

  /**
   * Reload driver/settings/workspace after an options or picker change.
   * @param {boolean} forceSnapshot
   */
  async function reloadAndApply(forceSnapshot) {
    const ready = await loadConfig();
    if (!ready) {
      stopCapture();
      return;
    }
    if (!workspaceReady()) {
      stopCapture();
      return;
    }
    if (!observer) start();
    else if (forceSnapshot) schedule(0);
    else schedule(250);
  }

  async function init() {
    const ready = await loadConfig();
    if (ready) {
      ensureFolderButton();
      if (workspaceReady()) start();
    }

    // SPAs change the conversation URL without a navigation event. The folder
    // button stays available; capture only runs after a folder is chosen for
    // the new conversation.
    urlPoll = setInterval(() => {
      if (location.href === lastHref) return;
      lastHref = location.href;
      lastSignature = "";
      stopCapture();
      void refreshWorkspaceState(true);
    }, 1000);

    window.addEventListener("pagehide", () => {
      clearInterval(urlPoll);
      stopCapture();
      removeFolderButton();
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message) return false;

    // Dry run with an unsaved driver override (Options → "Test on open tab").
    if (message.type === "WEBBUDDY_TEST_DRIVER") {
      const previousDriver = driver;
      const previousSettings = settings;
      try {
        driver = normalizeDriverConfig(message.driver || previousDriver);
        settings = normalizeLocalSettings(message.settings || previousSettings);
        const { messages, diagnostics } = extract();
        sendResponse({
          ok: true,
          count: messages.length,
          diagnostics,
          url: location.href,
          title: pageTitle(),
          preview: messages.slice(0, 6).map((entry) => ({
            role: entry.role,
            rawId: entry.rawId,
            text: entry.text.slice(0, 200)
          }))
        });
      } catch (error) {
        sendResponse({ ok: false, error: String(error?.message || error) });
      } finally {
        driver = previousDriver;
        settings = previousSettings;
      }
      return false;
    }

    if (message.type === "WEBBUDDY_DIAGNOSE") {
      const info = { driverId: driver?.id || null, url: location.href, title: pageTitle(), extraction: null, error: null };
      try {
        info.extraction = extract().diagnostics;
      } catch (error) {
        info.error = String(error?.message || error);
      }
      sendResponse(info);
      return false;
    }

    return false;
  });

  // Driver/settings edits apply without a page reload.
  if (chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      const workspaceChanged = Boolean(changes["webbuddy:workspaceVersion"]);
      const configChanged = Boolean(changes["webbuddy:drivers"] || changes["webbuddy:settings"]);
      if (!workspaceChanged && !configChanged) return;
      clearTimeout(debounceTimer);
      void reloadAndApply(workspaceChanged);
    });
  }

  window.addEventListener("popstate", () => {
    lastSignature = "";
    schedule(350);
  });

  // Keep a dragged folder button inside the viewport when the chat window
  // shrinks (for example when the page's own send button gets close).
  window.addEventListener("resize", () => {
    if (folderPosition && folderHost) applyFolderPosition(folderPosition.left, folderPosition.top);
  });

  void init();
})();
