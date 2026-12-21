/*
 * WebBuddy — Node test suite for the pure modules (naming + reconcile).
 *
 * Run directly:   node tests/run.mjs
 * Also executed by build.py before packaging.
 */

import assert from "node:assert/strict";
import {
  archiveFileName,
  canonicalizeUrl,
  conversationKey,
  DEFAULT_FILENAME_TEMPLATE,
  hash128,
  hashString,
  isSafeArchiveName,
  urlPathSlug
} from "../lib/naming.js";
import { deriveMessageId, normalizeMessageText, reconcile } from "../lib/reconcile.js";
import { DEFAULT_DRIVERS, buildDrivers, findDriverForHost, normalizeDriver, validateDriver } from "../lib/drivers.js";

const T0 = "2025-01-01T00:00:00.000Z";
const T1 = "2025-01-01T00:01:00.000Z";
const T2 = "2025-01-01T00:02:00.000Z";

let passed = 0;
const failures = [];

/**
 * @param {string} name
 * @param {() => void} fn
 */
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.error(`  FAIL ${name}\n       ${error.message.split("\n").join("\n       ")}`);
  }
}

/**
 * Build a stored message the way the service worker would have stored it.
 * @param {string} role
 * @param {string} content
 * @param {number} index
 * @param {object} [overrides]
 */
function stored(role, content, index, overrides = {}) {
  const hash = hashString(content);
  return {
    id: deriveMessageId(role, hash),
    role,
    content,
    index,
    hash,
    createdAt: T0,
    updatedAt: T0,
    ...overrides
  };
}

/* ------------------------------------------------------------------ */
/* URL canonicalisation                                                */
/* ------------------------------------------------------------------ */

test("canonicalizeUrl strips fragment, tracking params and trailing slash", () => {
  assert.equal(
    canonicalizeUrl("https://chatgpt.com/c/abc-123/?utm_source=twitter&b=2&a=1#top"),
    "https://chatgpt.com/c/abc-123?a=1&b=2"
  );
});

test("canonicalizeUrl keeps the root path as a bare origin", () => {
  assert.equal(canonicalizeUrl("https://chatgpt.com/"), "https://chatgpt.com");
});

test("canonicalizeUrl rejects non-http values", () => {
  assert.equal(canonicalizeUrl("not a url"), "");
  assert.equal(canonicalizeUrl("javascript:alert(1)"), "");
  assert.equal(canonicalizeUrl(""), "");
  assert.equal(canonicalizeUrl(undefined), "");
});

test("canonicalizeUrl normalises deepseek conversation URLs", () => {
  assert.equal(
    canonicalizeUrl("https://chat.deepseek.com/a/chat/s/1234-abcd/?foo=1#x"),
    "https://chat.deepseek.com/a/chat/s/1234-abcd?foo=1"
  );
});

test("conversationKey is stable and provider scoped", () => {
  const a = conversationKey("chatgpt", "https://chatgpt.com/c/x");
  const b = conversationKey("chatgpt", "https://chatgpt.com/c/x");
  const c = conversationKey("deepseek", "https://chatgpt.com/c/x");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^chatgpt:[0-9a-f]{16}$/);
});

test("hashString is deterministic FNV-1a", () => {
  assert.equal(hashString("hello"), hashString("hello"));
  assert.notEqual(hashString("hello"), hashString("hello "));
  assert.equal(hash128("hello").length, 16);
});

/* ------------------------------------------------------------------ */
/* archive file naming                                                 */
/* ------------------------------------------------------------------ */

test("archiveFileName is deterministic and derived from the URL", () => {
  const name = archiveFileName("chatgpt", "https://chatgpt.com/c/abc-123");
  assert.equal(name, archiveFileName("chatgpt", "https://chatgpt.com/c/abc-123"));
  assert.match(name, /^\.history-chatgpt\.com-c-abc-123-[0-9a-f]{8}\.json$/);
});

test("archiveFileName collapses URL variants to the same file", () => {
  const base = archiveFileName("chatgpt", "https://chatgpt.com/c/abc-123");
  assert.equal(base, archiveFileName("chatgpt", "https://chatgpt.com/c/abc-123/?utm_source=x#frag"));
  assert.equal(base, archiveFileName("chatgpt", "https://chatgpt.com/c/abc-123"));
});

test("different conversations never share a file", () => {
  const a = archiveFileName("chatgpt", "https://chatgpt.com/c/abc");
  const b = archiveFileName("chatgpt", "https://chatgpt.com/c/abd");
  const c = archiveFileName("chatgpt", "https://chatgpt.com/c/abc?model=gpt-5");
  assert.notEqual(a, b);
  assert.notEqual(a, c);
});

test("custom template tokens work and hash is appended when omitted", () => {
  const name = archiveFileName("deepseek", "https://chat.deepseek.com/a/chat/s/ff00", "{provider}-{slug}.json");
  assert.match(name, /^deepseek-a-chat-s-ff00-[0-9a-f]{8}\.json$/);
});

test("default template produces filesystem safe names", () => {
  const name = archiveFileName("zai", "https://zchat.z.ai/c/8f7a6b5c4d3e2f10");
  assert.match(name, /^\.history-zchat\.z\.ai-c-8f7a6b5c4d3e2f10-[0-9a-f]{8}\.json$/);
  assert.ok(isSafeArchiveName(name));
  assert.equal(name.includes("/"), false);
  assert.equal(name.includes("\\"), false);
});

test("urlPathSlug renders home for the root path", () => {
  assert.equal(urlPathSlug("https://chatgpt.com"), "home");
  assert.equal(urlPathSlug("https://x.com/a/chat/s/8f7a"), "a-chat-s-8f7a");
});

test("isSafeArchiveName rejects traversal and separators", () => {
  assert.equal(isSafeArchiveName("chatgpt.com-c-abc-1a2b3c4d.json"), true);
  assert.equal(isSafeArchiveName(".history-chatgpt.com-c-abc-1a2b3c4d.json"), true);
  assert.equal(isSafeArchiveName("..history-evil.json"), false);
  assert.equal(isSafeArchiveName("../evil.json"), false);
  assert.equal(isSafeArchiveName("sub/evil.json"), false);
  assert.equal(isSafeArchiveName("sub\\evil.json"), false);
  assert.equal(isSafeArchiveName("evil.txt"), false);
  assert.equal(isSafeArchiveName(""), false);
});

test("DEFAULT_FILENAME_TEMPLATE is the hidden .history name", () => {
  assert.equal(DEFAULT_FILENAME_TEMPLATE, ".history-{host}-{slug}-{hash8}.json");
  assert.match(DEFAULT_FILENAME_TEMPLATE, /\{hash8\}/);
});

/* ------------------------------------------------------------------ */
/* reconciliation: create                                              */
/* ------------------------------------------------------------------ */

const conversation = [
  { role: "user", text: "hello", index: 0 },
  { role: "assistant", text: "hi there", index: 1 }
];

const created = reconcile({ previous: [], incoming: conversation, now: T0 });

test("first snapshot adds every message with derived ids", () => {
  assert.equal(created.messages.length, 2);
  assert.equal(created.stats.added, 2);
  assert.equal(created.stats.deleted, 0);
  assert.equal(created.changed, true);
  assert.equal(created.messages[0].id, deriveMessageId("user", hashString("hello")));
  assert.equal(created.messages[1].role, "assistant");
  assert.deepEqual(
    created.messages.map((message) => message.index),
    [0, 1]
  );
});

test("content is normalised before hashing", () => {
  const noisy = reconcile({ previous: [], incoming: [{ role: "user", text: "  a\u00a0b\r\n\r\n\r\n" }], now: T0 });
  assert.equal(noisy.messages[0].content, "a b");
  assert.equal(noisy.messages[0].hash, hashString("a b"));
});

test("normalizeMessageText collapses excess blank lines", () => {
  assert.equal(normalizeMessageText("a\n\n\n\nb"), "a\n\nb");
  assert.equal(normalizeMessageText("  x  "), "x");
});

/* ------------------------------------------------------------------ */
/* reconciliation: no-op / update / delete / restore                   */
/* ------------------------------------------------------------------ */

test("re-observing the same DOM is a no-op", () => {
  const again = reconcile({ previous: created.messages, tombstones: [], incoming: conversation, now: T1 });
  assert.equal(again.stats.added, 0);
  assert.equal(again.stats.updated, 0);
  assert.equal(again.stats.deleted, 0);
  assert.equal(again.stats.unchanged, 2);
  assert.equal(again.changed, false);
  assert.deepEqual(
    again.messages.map((message) => message.id),
    created.messages.map((message) => message.id)
  );
  assert.equal(again.messages[0].updatedAt, T0);
});

test("editing a bubble updates content but keeps its identity", () => {
  const edited = reconcile({
    previous: created.messages,
    tombstones: [],
    incoming: [
      { role: "user", text: "hello again", index: 0 },
      { role: "assistant", text: "hi there", index: 1 }
    ],
    now: T1
  });
  assert.equal(edited.stats.updated, 1);
  assert.equal(edited.stats.added, 0);
  assert.equal(edited.changed, true);
  assert.equal(edited.messages[0].id, created.messages[0].id);
  assert.equal(edited.messages[0].content, "hello again");
  assert.equal(edited.messages[0].createdAt, T0);
  assert.equal(edited.messages[0].editedAt, T1);
});

test("removing a bubble records a tombstone", () => {
  const removed = reconcile({
    previous: created.messages,
    tombstones: [],
    incoming: [{ role: "user", text: "hello", index: 0 }],
    now: T1
  });
  assert.equal(removed.stats.deleted, 1);
  assert.equal(removed.messages.length, 1);
  assert.equal(removed.tombstones.length, 1);
  assert.equal(removed.tombstones[0].id, created.messages[1].id);
  assert.equal(removed.tombstones[0].deletedAt, T1);
});

test("a tombstoned bubble is restored when it reappears (virtualised lists)", () => {
  const removed = reconcile({
    previous: created.messages,
    tombstones: [],
    incoming: [{ role: "user", text: "hello", index: 0 }],
    now: T1
  });
  const restored = reconcile({
    previous: removed.messages,
    tombstones: removed.tombstones,
    incoming: conversation,
    now: T2
  });
  assert.equal(restored.stats.restored, 1);
  assert.equal(restored.stats.added, 0);
  assert.equal(restored.messages.length, 2);
  assert.equal(restored.tombstones.length, 0);
  assert.equal(restored.messages[1].createdAt, T0);
});

test("markMissingAsDeleted=false keeps off-screen messages", () => {
  const kept = reconcile({
    previous: created.messages,
    tombstones: [],
    incoming: [{ role: "user", text: "hello", index: 0 }],
    options: { markMissingAsDeleted: false },
    now: T1
  });
  assert.equal(kept.stats.deleted, 0);
  assert.equal(kept.messages.length, 2);
  assert.equal(kept.messages[1].id, created.messages[1].id);
});

test("tombstones are pruned to maxTombstones", () => {
  const previous = [stored("user", "a", 0), stored("assistant", "b", 1), stored("user", "c", 2)];
  const pruned = reconcile({
    previous,
    tombstones: [],
    incoming: [],
    options: { maxTombstones: 2 },
    now: T1
  });
  assert.equal(pruned.stats.deleted, 3);
  assert.equal(pruned.tombstones.length, 2);
});

/* ------------------------------------------------------------------ */
/* reconciliation: identity edge cases                                 */
/* ------------------------------------------------------------------ */

test("provider DOM ids win over derived ids", () => {
  const first = reconcile({
    previous: [],
    incoming: [{ role: "user", text: "hello", rawId: "dom-42", index: 0 }],
    now: T0
  });
  assert.equal(first.messages[0].id, "dom-42");

  const second = reconcile({
    previous: first.messages,
    tombstones: [],
    incoming: [{ role: "user", text: "hello", rawId: "dom-42", index: 0 }],
    now: T1
  });
  assert.equal(second.messages[0].id, "dom-42");
  assert.equal(second.changed, false);
});

test("duplicate identical messages stay distinct and stable", () => {
  const incoming = [
    { role: "user", text: "yes", index: 0 },
    { role: "assistant", text: "ok", index: 1 },
    { role: "user", text: "yes", index: 2 }
  ];
  const first = reconcile({ previous: [], incoming, now: T0 });
  const ids = first.messages.map((message) => message.id);
  assert.equal(new Set(ids).size, 3);

  const second = reconcile({ previous: first.messages, tombstones: [], incoming, now: T1 });
  assert.deepEqual(
    second.messages.map((message) => message.id),
    ids
  );
  assert.equal(second.changed, false);
});

test("messages whose role cannot be determined are skipped, not guessed", () => {
  const result = reconcile({
    previous: [],
    incoming: [
      { role: "user", text: "hello", index: 0 },
      { role: "system", text: "policy notice", index: 1 },
      { role: "unknown", text: "mystery", index: 2 }
    ],
    now: T0
  });
  assert.equal(result.messages.length, 1);
  assert.equal(result.stats.skipped, 2);
});

test("empty/whitespace bubbles are ignored", () => {
  const result = reconcile({
    previous: [],
    incoming: [
      { role: "user", text: "   ", index: 0 },
      { role: "assistant", text: "\n\n", index: 1 }
    ],
    now: T0
  });
  assert.equal(result.messages.length, 0);
  assert.equal(result.stats.skipped, 2);
});

test("a reordered bubble keeps its identity", () => {
  const first = reconcile({ previous: [], incoming: conversation, now: T0 });
  const moved = reconcile({
    previous: first.messages,
    tombstones: [],
    incoming: [
      { role: "assistant", text: "hi there", index: 0 },
      { role: "user", text: "hello", index: 1 }
    ],
    now: T1
  });
  assert.equal(moved.stats.added, 0);
  assert.equal(moved.stats.deleted, 0);
  assert.deepEqual(
    moved.messages.map((message) => message.id),
    [first.messages[1].id, first.messages[0].id]
  );
  assert.equal(moved.messages[0].content, "hi there");
});

test("content parts survive reconciliation and stay unchanged on re-observation", () => {
  const parts = [
    { type: "thinking", text: "plan" },
    { type: "text", text: "answer" }
  ];
  const incoming = [{ role: "assistant", text: "answer", parts, index: 0 }];
  const first = reconcile({ previous: [], incoming, now: T0 });
  assert.deepEqual(first.messages[0].parts, parts);

  const second = reconcile({ previous: first.messages, tombstones: [], incoming, now: T1 });
  assert.deepEqual(second.messages[0].parts, parts);
  assert.equal(second.changed, false);
});

test("a changed thinking block is merged, not dropped, when the answer text is identical", () => {
  const previous = [
    {
      id: "assistant-1",
      role: "assistant",
      content: "answer",
      index: 0,
      hash: hashString("answer"),
      createdAt: T0,
      updatedAt: T0,
      parts: [
        { type: "thinking", text: "first plan" },
        { type: "text", text: "answer" }
      ]
    }
  ];
  const incoming = [
    {
      role: "assistant",
      text: "answer",
      parts: [
        { type: "thinking", text: "revised plan" },
        { type: "text", text: "answer" }
      ],
      index: 0
    }
  ];
  const result = reconcile({ previous, tombstones: [], incoming, now: T1 });
  assert.equal(result.stats.updated, 1);
  const thinking = result.messages[0].parts.filter((part) => part.type === "thinking").map((part) => part.text);
  assert.deepEqual(thinking, ["first plan", "revised plan"]);
});

test("collapsing a disclosure does not change stored parts (stableParts default)", () => {
  const previous = [
    { id: "assistant-1", role: "assistant", content: "answer", index: 0, hash: hashString("answer"), createdAt: T0, updatedAt: T0,
      parts: [ { type: "thinking", text: "plan" }, { type: "text", text: "answer" } ] }
  ];
  const collapsed = [ { role: "assistant", text: "answer", parts: [ { type: "text", text: "answer" } ], index: 0 } ];
  const result = reconcile({ previous, tombstones: [], incoming: collapsed, now: T1 });
  assert.equal(result.stats.updated, 0);
  assert.equal(result.changed, false);
  assert.deepEqual(result.messages[0].parts.map((part) => part.type), ["thinking", "text"]);
});

test("stableParts=false restores wholesale replacement", () => {
  const previous = [
    { id: "assistant-1", role: "assistant", content: "answer", index: 0, hash: hashString("answer"), createdAt: T0, updatedAt: T0,
      parts: [ { type: "thinking", text: "first plan" }, { type: "text", text: "answer" } ] }
  ];
  const incoming = [ { role: "assistant", text: "answer", parts: [ { type: "thinking", text: "revised plan" }, { type: "text", text: "answer" } ], index: 0 } ];
  const result = reconcile({ previous, tombstones: [], incoming, options: { stableParts: false }, now: T1 });
  assert.deepEqual(result.messages[0].parts.map((part) => part.text), ["revised plan", "answer"]);
});


test("reconciliation is deterministic for the same inputs", () => {
  const a = reconcile({ previous: created.messages, tombstones: [], incoming: conversation, now: T1 });
  const b = reconcile({ previous: created.messages, tombstones: [], incoming: conversation, now: T1 });
  assert.deepEqual(a, b);
});

/* ------------------------------------------------------------------ */
/* driver normalisation                                                */
/* ------------------------------------------------------------------ */

test("Z.ai driver declares explicit user/assistant role selectors and content parts", () => {
  const driver = normalizeDriver(DEFAULT_DRIVERS.zai);
  assert.ok(driver.roleSelectors.user.includes(".user-message"));
  assert.ok(driver.roleSelectors.user.includes(".chat-user"));
  assert.ok(driver.roleSelectors.assistant.includes(".chat-assistant"));
  assert.deepEqual(
    driver.contentParts.map((part) => part.type),
    ["thinking", "tool", "text"]
  );
  assert.equal(driver.roleFallback, "unknown");
  assert.equal(driver.virtualized, true);
  assert.deepEqual(validateDriver(driver), []);
});

test("ChatGPT driver targets the 2026 data attributes and extracts the answer text", () => {
  const driver = normalizeDriver(DEFAULT_DRIVERS.chatgpt);
  assert.ok(driver.roleSelectors.user.includes('[data-user-message-bubble="true"]'));
  assert.ok(driver.roleSelectors.assistant.includes("[data-chatgpt-assistant-response]"));
  assert.equal(driver.virtualized, true);
  assert.equal(driver.selectors.idAttribute, "data-response-body");
  assert.deepEqual(driver.contentParts[0], { selector: '[data-markdown-text-style="assistant-message"]', type: "text" });
  assert.deepEqual(validateDriver(driver), []);
});

test("DeepSeek driver captures reasoning, tool rows and the final answer", () => {
  const driver = normalizeDriver(DEFAULT_DRIVERS.deepseek);
  assert.deepEqual(
    driver.contentParts.map((part) => part.type),
    ["thinking", "tool", "text"]
  );
  assert.equal(driver.contentParts[1].pattern, "^(Found \\d+ web pages|Read \\d+ pages)");
  assert.ok(driver.roleSelectors.assistant.some((selector) => selector.includes(":has(.ds-think-content)")));
  assert.ok(driver.roleSelectors.user[0].includes(":not(:has(.ds-assistant-message-main-content))"));
  assert.equal(driver.virtualized, true);
  assert.deepEqual(validateDriver(driver), []);
});

test("saved overrides inherit roleSelectors and contentParts from the built-in driver", () => {
  const override = { selectors: { message: [".chat-markdown", ".chat-user"], content: [".markdown"] } };
  const driver = normalizeDriver(override, DEFAULT_DRIVERS.zai);
  assert.ok(driver.roleSelectors.user.includes(".user-message"));
  assert.ok(driver.roleSelectors.assistant.includes(".chat-assistant"));
  assert.equal(driver.contentParts.length, 3);
});

test("every built-in driver validates and every enabled host resolves to it", () => {
  const drivers = buildDrivers({});
  const ids = Object.keys(drivers);
  assert.ok(ids.length >= 22, `expected at least 22 drivers, got ${ids.length}`);
  for (const [id, raw] of Object.entries(DEFAULT_DRIVERS)) {
    const driver = normalizeDriver(raw, raw);
    assert.deepEqual(validateDriver(driver), [], `${id} must validate`);
    if (!driver.enabled) continue;
    for (const host of driver.hosts) {
      const winner = findDriverForHost(drivers, host);
      assert.ok(winner, `${host} must resolve to a driver`);
      assert.equal(winner.id, id, `${host} must resolve to ${id}`);
    }
  }
  assert.deepEqual(
    drivers.grok.enabled,
    false,
    "grok ships disabled until its live DOM is re-verified"
  );
});

test("verified catalog drivers keep the live-DOM selectors promoted from overrides", () => {
  const expectations = {
    copilot: { user: ".fai-UserMessage__message", assistant: ".NFBnd3ht" },
    gemini: { user: '[class="query-text-line ng-star-inserted"]', assistant: '[id*="model-response-message-contentr_"]' },
    zhipu: { user: ".user-message-item", assistant: ".part-bubble" },
    tiangong: { user: '[data-testid="chat-user-message-card"]', assistant: ".tg-md-container" },
    minimax: { user: '[data-testid="user-message-text"]', assistant: ".desktop-text-chat-body" },
    yuanbao: { user: ".hyc-content-text", assistant: ".agent-chat__speech-text--box" },
    ernie: { user: "._question-line-break_1oxyl_5", assistant: ".ai-entry" },
    doubao: { user: ".container-enLQFx", assistant: '[class="container-h3Yzeb selectionHighlight-f4ZXOr"]' }
  };
  for (const [id, expected] of Object.entries(expectations)) {
    const driver = normalizeDriver(DEFAULT_DRIVERS[id]);
    assert.ok(driver.roleSelectors.user.includes(expected.user), `${id} user selector`);
    assert.ok(driver.roleSelectors.assistant.includes(expected.assistant), `${id} assistant selector`);
  }
});

test("saved defaults replace the shipped base and live overrides still win", () => {
  const saved = normalizeDriver(
    {
      ...DEFAULT_DRIVERS.deepseek,
      selectors: { ...DEFAULT_DRIVERS.deepseek.selectors, content: [".saved-answer"] }
    },
    DEFAULT_DRIVERS.deepseek
  );

  // Without a saved default the shipped selector is used.
  assert.ok(buildDrivers({}).deepseek.selectors.content.includes(".ds-markdown"));

  const withSaved = buildDrivers({}, { deepseek: saved });
  assert.deepEqual(withSaved.deepseek.selectors.content, [".saved-answer"]);
  assert.equal(withSaved.deepseek.id, "deepseek");
  // Everything not overridden by the saved default keeps the shipped value.
  assert.ok(withSaved.deepseek.selectors.message.includes(".ds-message"));

  const withOverride = buildDrivers(
    { deepseek: { id: "deepseek", selectors: { message: [".override-bubble"] } } },
    { deepseek: saved }
  );
  assert.deepEqual(withOverride.deepseek.selectors.message, [".override-bubble"]);
  assert.deepEqual(withOverride.deepseek.selectors.content, [".saved-answer"]);
});

test("a saved default for an unshipped provider is kept when it has hosts", () => {
  const custom = { id: "acme", label: "Acme Chat", hosts: ["chat.acme.test"], selectors: { message: [".turn"] } };
  const drivers = buildDrivers({}, { acme: custom });
  assert.equal(drivers.acme.label, "Acme Chat");
  assert.deepEqual(drivers.acme.hosts, ["chat.acme.test"]);
  assert.deepEqual(drivers.acme.selectors.message, [".turn"]);
});

test("validateDriver rejects a selector that is both user and assistant", () => {
  const raw = { ...DEFAULT_DRIVERS.zai, roleSelectors: { user: [".x"], assistant: [".x"] } };
  const errors = validateDriver(normalizeDriver(raw));
  assert.ok(errors.some((message) => message.includes("appears in both")));
});

test("virtualised window: editing a scrolled turn updates it in place", () => { 
  const base = reconcile({ previous: [], tombstones: [], incoming: [{ role: 'user', text: 'q1', index: 0 }, { role: 'assistant', text: 'a1', index: 1 }, { role: 'user', text: 'q2', index: 2 }, { role: 'assistant', text: 'a2', index: 3 }], options: { markMissingAsDeleted: false }, now: T0 }); 
  const r = reconcile({ previous: base.messages, tombstones: [], incoming: [{ role: 'user', text: 'q2 EDITED', index: 0 }, { role: 'assistant', text: 'a2', index: 1 }], options: { markMissingAsDeleted: false }, now: T1 }); 
  assert.equal(r.messages.length, 4); assert.equal(r.stats.updated, 1); assert.equal(r.stats.added, 0); assert.equal(r.stats.deleted, 0); 
  assert.equal(r.messages[2].content, 'q2 EDITED'); assert.equal(r.messages[2].id, base.messages[2].id); 
}); 

test("virtualised window: a turn deleted inside the visible span is tombstoned", () => { 
  const base = reconcile({ previous: [], tombstones: [], incoming: [{ role: 'user', text: 'q1', index: 0 }, { role: 'assistant', text: 'a1', index: 1 }, { role: 'user', text: 'q2', index: 2 }, { role: 'assistant', text: 'a2', index: 3 }], options: { markMissingAsDeleted: false }, now: T0 }); 
  const r = reconcile({ previous: base.messages, tombstones: [], incoming: [{ role: 'user', text: 'q1', index: 0 }, { role: 'assistant', text: 'a1', index: 1 }, { role: 'assistant', text: 'a2', index: 2 }], options: { markMissingAsDeleted: false }, now: T1 }); 
  assert.equal(r.messages.length, 3); assert.equal(r.stats.deleted, 1); assert.equal(r.messages.map((m) => m.content).join(','), 'q1,a1,a2'); 
}); 
test("virtualised window: scrolling to a subset keeps order and deletes nothing", () => { 
  const base = reconcile({ previous: [], tombstones: [], incoming: [{ role: 'user', text: 'q1', index: 0 }, { role: 'assistant', text: 'a1', index: 1 }, { role: 'user', text: 'q2', index: 2 }, { role: 'assistant', text: 'a2', index: 3 }], options: { markMissingAsDeleted: false }, now: T0 }); 
  const r = reconcile({ previous: base.messages, tombstones: [], incoming: [{ role: 'user', text: 'q2', index: 0 }, { role: 'assistant', text: 'a2', index: 1 }], options: { markMissingAsDeleted: false }, now: T1 }); 
  assert.equal(r.messages.length, 4); assert.equal(r.stats.deleted, 0); assert.deepEqual(r.messages.map((m) => m.id), base.messages.map((m) => m.id)); 
}); 

/* ------------------------------------------------------------------ */
/* summary                                                             */
/* ------------------------------------------------------------------ */

if (failures.length) {
  console.error(`\n${failures.length} test(s) failed, ${passed} passed.`);
  process.exit(1);
}

console.log(`\nAll ${passed} WebBuddy checks passed.`);
