/*
 * WebBuddy — service worker integration test.
 *
 * background.js is imported for real; chrome.* is replaced by an in-memory
 * mock (storage + messaging + badges + windows). A fake directory handle gives
 * the service worker a per-conversation working folder, so this exercises the
 * full v0.2.0 path: driver resolution -> URL canonicalisation -> read the
 * .history file -> reconcile -> write it back. A conversation without a chosen
 * working folder is never captured.
 */

import assert from "node:assert/strict";

const storage = new Map();
const createdWindows = [];
let messageListener = null;
let installedListener = null;

globalThis.chrome = {
  storage: {
    local: {
      async get(keys) {
        const result = {};
        if (keys == null) {
          for (const [key, value] of storage) result[key] = structuredClone(value);
          return result;
        }
        if (typeof keys === "string") {
          if (storage.has(keys)) result[keys] = structuredClone(storage.get(keys));
          return result;
        }
        if (Array.isArray(keys)) {
          for (const key of keys) if (storage.has(key)) result[key] = structuredClone(storage.get(key));
          return result;
        }
        for (const [key, fallback] of Object.entries(keys)) {
          result[key] = storage.has(key) ? structuredClone(storage.get(key)) : fallback;
        }
        return result;
      },
      async set(items) {
        for (const [key, value] of Object.entries(items)) storage.set(key, structuredClone(value));
      },
      async remove(key) {
        for (const item of Array.isArray(key) ? key : [key]) storage.delete(item);
      },
      async getBytesInUse() {
        return 0;
      }
    },
    onChanged: { addListener() {} }
  },
  runtime: {
    getURL(path) {
      return `chrome-extension://test/${path}`;
    },
    onMessage: {
      addListener(listener) {
        messageListener = listener;
      }
    },
    onInstalled: {
      addListener(listener) {
        installedListener = listener;
      }
    }
  },
  action: {
    async setBadgeText() {},
    async setBadgeBackgroundColor() {}
  },
  windows: {
    async create(options) {
      createdWindows.push(options);
      return { id: 1 };
    }
  },
  downloads: {}
};

const background = await import("../background.js");
const archive = await import("../lib/archive.js");
const { canonicalizeUrl, conversationKey } = await import("../lib/naming.js");
const { createFakeDirectory } = await import("./fake-workspace.mjs");

let passed = 0;
const failures = [];

/**
 * @param {string} name
 * @param {() => Promise<void>|void} fn
 */
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.error(`  FAIL ${name}\n       ${error.message.split("\n").join("\n       ")}`);
  }
}

/**
 * Dispatch a runtime message the way Chrome would.
 * @param {object} message
 * @param {object} [sender]
 * @returns {Promise<object>}
 */
function dispatch(message, sender = { tab: { id: 7 } }) {
  if (typeof messageListener !== "function") throw new Error("background registered no message listener");
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no response for ${message.type}`)), 4000);
    messageListener(message, sender, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

const CONVERSATION_URL = "https://chat.deepseek.com/a/chat/s/abc123?utm_source=test#frag";
const baseMessages = [
  { role: "user", text: "hi", index: 0 },
  { role: "assistant", text: "hello!", index: 1 }
];

/**
 * Create (or replace) a working folder for one conversation.
 * @param {string} provider
 * @param {string} url
 * @param {string} name
 * @returns {Promise<{id: string, directory: object, filename: string}>}
 */
async function useWorkingFolder(provider, url, name = "Workspace") {
  const canonicalUrl = canonicalizeUrl(url);
  const id = conversationKey(provider, canonicalUrl);
  const directory = createFakeDirectory(name);
  const { historyFileName } = await import("../lib/naming.js");
  const filename = historyFileName(provider, canonicalUrl);
  await archive.setWorkspace(id, directory, {
    provider,
    providerLabel: provider,
    url,
    canonicalUrl,
    title: "",
    filename
  });
  return { id, directory, filename };
}

/**
 * Read a conversation's history straight from its fake working folder.
 * @param {{directory: object, filename: string}} workspace
 * @returns {object}
 */
function historyOf(workspace) {
  const file = workspace.directory.files.get(workspace.filename);
  assert.ok(file, `history file ${workspace.filename} exists`);
  return JSON.parse(file.content);
}

/* ------------------------------------------------------------------ */
/* driver handshake                                                    */
/* ------------------------------------------------------------------ */

await test("background registers its runtime hooks", () => {
  assert.equal(typeof messageListener, "function");
  assert.equal(typeof installedListener, "function");
});

await test("WEBBUDDY_CONFIG resolves the deepseek driver and default settings", async () => {
  const response = await dispatch({ type: "WEBBUDDY_CONFIG", host: "chat.deepseek.com" });
  assert.equal(response.ok, true);
  assert.equal(response.driver.id, "deepseek");
  assert.ok(response.driver.selectors.message.length >= 3);
  assert.equal(response.settings.debounceMs, 700);
  assert.equal(response.settings.subfolder, undefined, "v0.2.0 has no archive sub-folder");
  assert.equal(response.workspace, null, "no folder is chosen yet");
  const providers = [...response.providers].sort();
  for (const id of ['chatgpt', 'deepseek', 'zai']) assert.ok(providers.includes(id), id);
  assert.ok(providers.length >= 3);
});

await test("WEBBUDDY_CONFIG honours a saved default and keeps live overrides ahead of it", async () => {
  const { DEFAULT_DRIVERS, normalizeDriver } = await import("../lib/drivers.js");
  const savedAt = "2026-12-13T00:00:00.000Z";
  const savedGemini = {
    ...normalizeDriver(DEFAULT_DRIVERS.gemini, DEFAULT_DRIVERS.gemini),
    savedAt,
    selectors: { ...DEFAULT_DRIVERS.gemini.selectors, message: [".saved-gemini-turn"] }
  };

  storage.set("webbuddy:driverDefaults", { gemini: savedGemini });
  try {
    let response = await dispatch({ type: "WEBBUDDY_CONFIG", host: "gemini.google.com" });
    assert.equal(response.ok, true);
    assert.equal(response.driver.id, "gemini");
    assert.deepEqual(response.driver.selectors.message, [".saved-gemini-turn"]);

    const route = await dispatch({ type: "WEBBUDDY_DRIVER_OVERRIDES" });
    assert.ok(route.defaults.gemini, "route exposes the saved default");
    assert.equal(route.defaults.gemini.savedAt, savedAt);

    storage.set("webbuddy:drivers", { gemini: { id: "gemini", selectors: { message: [".live-gemini-turn"] } } });
    response = await dispatch({ type: "WEBBUDDY_CONFIG", host: "gemini.google.com" });
    assert.deepEqual(response.driver.selectors.message, [".live-gemini-turn"], "override wins over the saved default");
    assert.deepEqual(
      response.driver.selectors.content,
      DEFAULT_DRIVERS.gemini.selectors.content,
      "fields absent from the override still come from the saved default"
    );
  } finally {
    storage.delete("webbuddy:driverDefaults");
    storage.delete("webbuddy:drivers");
  }

  const restored = await dispatch({ type: "WEBBUDDY_CONFIG", host: "gemini.google.com" });
  assert.deepEqual(restored.driver.selectors.message, DEFAULT_DRIVERS.gemini.selectors.message);
});

await test("saved defaults round-trip through storage and reset one provider only", async () => {
  const settings = await import("../lib/settings.js");
  const { DEFAULT_DRIVERS, normalizeDriver } = await import("../lib/drivers.js");
  const shipped = normalizeDriver(DEFAULT_DRIVERS.deepseek, DEFAULT_DRIVERS.deepseek);
  const customDefault = {
    ...shipped,
    selectors: { ...shipped.selectors, message: [".saved-deepseek-turn"] }
  };

  try {
    await settings.saveDriverDefault("deepseek", customDefault);
    const stored = await settings.getDriverDefaults();
    assert.ok(stored.deepseek.savedAt, "saved default carries a timestamp");

    let drivers = await settings.getDrivers();
    assert.deepEqual(drivers.deepseek.selectors.message, [".saved-deepseek-turn"]);

    // A live override wins, and resetting it lands back on the saved default.
    await settings.saveDriver("deepseek", { id: "deepseek", selectors: { message: [".live-deepseek-turn"] } });
    drivers = await settings.getDrivers();
    assert.deepEqual(drivers.deepseek.selectors.message, [".live-deepseek-turn"]);

    await settings.resetDriver("deepseek");
    drivers = await settings.getDrivers();
    assert.deepEqual(drivers.deepseek.selectors.message, [".saved-deepseek-turn"], "reset returns to the saved default");

    // Resetting one provider must not disturb another one's saved default.
    assert.deepEqual(drivers.deepseek.selectors.content, shipped.selectors.content);

    await settings.clearDriverDefault("deepseek");
    drivers = await settings.getDrivers();
    assert.deepEqual(drivers.deepseek.selectors.message, shipped.selectors.message, "clear falls back to the shipped driver");
  } finally {
    storage.delete("webbuddy:driverDefaults");
    storage.delete("webbuddy:drivers");
  }
});

await test("WEBBUDDY_CONFIG returns no driver for an unsupported host", async () => {
  const response = await dispatch({ type: "WEBBUDDY_CONFIG", host: "example.com" });
  assert.equal(response.ok, true);
  assert.equal(response.driver, null);
});

/* ------------------------------------------------------------------ */
/* snapshot -> reconcile -> storage                                    */
/* ------------------------------------------------------------------ */

let conversationId = "";
let deepseekWorkspace = null;

await test("first snapshot writes the history into the chosen working folder", async () => {
  deepseekWorkspace = await useWorkingFolder("deepseek", CONVERSATION_URL, "DeepSeek Project");
  conversationId = deepseekWorkspace.id;
  assert.match(conversationId, /^deepseek:[0-9a-f]{16}$/);

  const response = await dispatch({
    type: "WEBBUDDY_SNAPSHOT",
    payload: {
      provider: "deepseek",
      providerLabel: "DeepSeek",
      url: CONVERSATION_URL,
      title: "Integration chat",
      messages: baseMessages
    }
  });

  assert.equal(response.ok, true);
  assert.equal(response.count, 2);
  assert.equal(response.stats.added, 2);
  assert.equal(response.changed, true);
  assert.equal(response.mode, "disk");
  assert.equal(response.disk.ok, true);
  assert.equal(response.disk.reason, "written");
  assert.match(response.filename, /^\.history-chat\.deepseek\.com-a-chat-s-abc123-[0-9a-f]{8}\.json$/);

  const stored = historyOf(deepseekWorkspace);
  assert.equal(stored.schemaVersion, 2);
  assert.equal(stored.provider, "deepseek");
  assert.equal(stored.title, "Integration chat");
  assert.equal(stored.canonicalUrl, "https://chat.deepseek.com/a/chat/s/abc123");
  assert.equal(stored.filename, response.filename);
  assert.equal(stored.messages.length, 2);
  assert.equal(stored.messages[0].role, "user");
  assert.equal(
    [...storage.keys()].some((key) => key.startsWith("webbuddy:conversation:")),
    false,
    "no conversation copy is kept in chrome.storage.local"
  );
});

await test("WEBBUDDY_CONFIG exposes the working folder for the chat URL", async () => {
  const response = await dispatch({ type: "WEBBUDDY_CONFIG", host: "chat.deepseek.com", url: CONVERSATION_URL });
  assert.equal(response.ok, true);
  assert.equal(response.workspace.selected, true);
  assert.equal(response.workspace.folder, "DeepSeek Project");
  assert.equal(response.workspace.permission, "granted");
  assert.equal(response.filename, deepseekWorkspace.filename);
});

await test("WEBBUDDY_WORKSPACE_STATE reports the folder and filename", async () => {
  const response = await dispatch({ type: "WEBBUDDY_WORKSPACE_STATE", provider: "deepseek", url: CONVERSATION_URL });
  assert.equal(response.ok, true);
  assert.equal(response.workspace.selected, true);
  assert.equal(response.filename, deepseekWorkspace.filename);
});

await test("WEBBUDDY_OPEN_WORKSPACE_PICKER opens the picker for this conversation", async () => {
  const response = await dispatch({
    type: "WEBBUDDY_OPEN_WORKSPACE_PICKER",
    provider: "deepseek",
    providerLabel: "DeepSeek",
    url: CONVERSATION_URL,
    title: "Integration chat"
  });
  assert.equal(response.ok, true);
  assert.equal(response.opened, true);
  assert.equal(response.conversationId, conversationId);
  const last = createdWindows.at(-1);
  assert.equal(last.type, "popup");
  assert.match(last.url, /working-folder\.html\?/);
  assert.match(last.url, /provider=deepseek/);
});

await test("a conversation without a working folder is never captured", async () => {
  const url = "https://chat.deepseek.com/a/chat/s/no-folder";
  const id = conversationKey("deepseek", canonicalizeUrl(url));
  const response = await dispatch({
    type: "WEBBUDDY_SNAPSHOT",
    payload: { provider: "deepseek", url, title: "No folder", messages: baseMessages }
  });
  assert.equal(response.ok, true);
  assert.equal(response.mode, "idle");
  assert.equal(response.count, 0);
  assert.equal(response.changed, false);
  assert.equal(response.disk.reason, "no-workspace");
  assert.equal(await archive.getWorkspaceRecord(id), null);
});

await test("re-snapshotting identical DOM is a no-op", async () => {
  const response = await dispatch({
    type: "WEBBUDDY_SNAPSHOT",
    payload: { provider: "deepseek", url: CONVERSATION_URL, title: "Integration chat", messages: baseMessages }
  });
  assert.equal(response.ok, true);
  assert.equal(response.changed, false);
  assert.equal(response.stats.unchanged, 2);
  assert.equal(response.stats.added, 0);
});

await test("editing a bubble is an update, not a re-insert", async () => {
  const response = await dispatch({
    type: "WEBBUDDY_SNAPSHOT",
    payload: {
      provider: "deepseek",
      url: CONVERSATION_URL,
      title: "Integration chat",
      messages: [
        { role: "user", text: "hi there", index: 0 },
        { role: "assistant", text: "hello!", index: 1 }
      ]
    }
  });
  assert.equal(response.stats.updated, 1);
  assert.equal(response.stats.added, 0);

  const stored = historyOf(deepseekWorkspace);
  assert.equal(stored.messages[0].content, "hi there");
  assert.ok(stored.messages[0].editedAt, "editedAt recorded");
});

await test("removing a bubble records a delete tombstone", async () => {
  // The built-in drivers are virtualised (no tombstones for off-screen turns);
  // opt this provider out so deletion semantics can be asserted.
  storage.set("webbuddy:drivers", { deepseek: { virtualized: false } });
  const response = await dispatch({
    type: "WEBBUDDY_SNAPSHOT",
    payload: {
      provider: "deepseek",
      url: CONVERSATION_URL,
      title: "Integration chat",
      messages: [{ role: "user", text: "hi there", index: 0 }]
    }
  });
  assert.equal(response.stats.deleted, 1);
  assert.equal(response.count, 1);

  const stored = historyOf(deepseekWorkspace);
  assert.equal(stored.messages.length, 1);
  assert.equal(stored.tombstones.length, 1);
});

await test("a reappearing bubble is restored with its original identity", async () => {
  const response = await dispatch({    type: "WEBBUDDY_SNAPSHOT",
    payload: {
      provider: "deepseek",
      url: CONVERSATION_URL,
      title: "Integration chat",
      messages: [
        { role: "user", text: "hi there", index: 0 },
        { role: "assistant", text: "hello!", index: 1 }
      ]
    }
  });
  assert.equal(response.stats.restored, 1);
  assert.equal(response.count, 2);

  const stored = historyOf(deepseekWorkspace);
  assert.equal(stored.tombstones.length, 0);
  storage.delete("webbuddy:drivers");
});

await test("a snapshot with no recognisable bubbles creates no history file", async () => {
  const workspace = await useWorkingFolder("deepseek", "https://chat.deepseek.com/a/chat/s/empty", "Empty");
  try {
    const response = await dispatch({
      type: "WEBBUDDY_SNAPSHOT",
      payload: {
        provider: "deepseek",
        url: "https://chat.deepseek.com/a/chat/s/empty",
        title: "Empty",
        messages: [{ role: "system", text: "system notice", index: 0 }]
      }
    });
    assert.equal(response.ok, true);
    assert.equal(response.count, 0);
    assert.equal(response.changed, false);
    assert.equal(workspace.directory.files.size, 0, "no empty .history file was written");
  } finally {
    await archive.removeWorkspace(workspace.id);
  }
});

/* ------------------------------------------------------------------ */
/* index / lookup / delete                                             */
/* ------------------------------------------------------------------ */

await test("WEBBUDDY_LIST exposes the index entry", async () => {
  const response = await dispatch({ type: "WEBBUDDY_LIST" });
  assert.equal(response.ok, true);
  assert.equal(response.conversations.length, 1);
  const [entry] = response.conversations;
  assert.equal(entry.id, conversationId);
  assert.equal(entry.messageCount, 2);
  assert.equal(entry.provider, "deepseek");
  assert.equal(entry.title, "Integration chat");
});

await test("WEBBUDDY_GET_BY_URL ignores tracking parameters and fragments", async () => {
  const response = await dispatch({
    type: "WEBBUDDY_GET_BY_URL",
    provider: "deepseek",
    url: "https://chat.deepseek.com/a/chat/s/abc123/?utm_campaign=revisit#bottom"
  });
  assert.equal(response.ok, true);
  assert.equal(response.conversation.id, conversationId);
});

await test("WEBBUDDY_GET returns the stored conversation", async () => {
  const response = await dispatch({ type: "WEBBUDDY_GET", id: conversationId });
  assert.equal(response.ok, true);
  assert.equal(response.conversation.id, conversationId);
  assert.equal(response.conversation.messages.length, 2);
});

await test("unknown message types fail loudly instead of hanging", async () => {
  const response = await dispatch({ type: "WEBBUDDY_NOPE" });
  assert.equal(response.ok, false);
  assert.match(response.error, /Unknown WebBuddy message/);
});

await test("a snapshot with an invalid URL is rejected", async () => {
  const response = await dispatch({
    type: "WEBBUDDY_SNAPSHOT",
    payload: { provider: "deepseek", url: "about:blank", messages: baseMessages }
  });
  assert.equal(response.ok, false);
  assert.match(response.error, /valid conversation URL/);
});

await test("WEBBUDDY_DELETE removes the history file and the working-folder record", async () => {
  const response = await dispatch({ type: "WEBBUDDY_DELETE", id: conversationId });
  assert.equal(response.ok, true);
  assert.equal(response.deleted, true);
  assert.equal(response.removedFile, true);

  assert.equal(await archive.getWorkspaceRecord(conversationId), null);
  assert.equal(deepseekWorkspace.directory.files.size, 0, "the .history file was removed from the folder");

  const list = await dispatch({ type: "WEBBUDDY_LIST" });
  assert.equal(list.conversations.length, 0);

  const get = await dispatch({ type: "WEBBUDDY_GET", id: conversationId });
  assert.equal(get.conversation, null);
});

await test("WEBBUDDY_STATUS reports zero working folders after delete", async () => {
  const response = await dispatch({ type: "WEBBUDDY_STATUS" });
  assert.equal(response.ok, true);
  assert.equal(response.workspaces, 0);
});

await test("virtualised drivers keep off-screen messages instead of tombstoning them", async () => {
  const url = "https://chatgpt.com/c/virtualized-test";
  await useWorkingFolder("chatgpt", url, "ChatGPT Virtual");
  const first = await dispatch({
    type: "WEBBUDDY_SNAPSHOT",
    payload: {
      provider: "chatgpt",
      url,
      title: "Virtual conversation",
      messages: [
        { role: "user", text: "one", index: 0 },
        { role: "assistant", text: "reply", index: 1 }
      ]
    }
  });
  assert.equal(first.count, 2);

  const second = await dispatch({
    type: "WEBBUDDY_SNAPSHOT",
    payload: {
      provider: "chatgpt",
      url,
      title: "Virtual conversation",
      messages: [{ role: "user", text: "one", index: 0 }]
    }
  });
  assert.equal(second.stats.deleted, 0);
  assert.equal(second.count, 2);
});

await test("scrolling a virtualised list does not reorder history", async () => { 
  const url = "https://chatgpt.com/c/scroll-order-test"; 
  await useWorkingFolder("chatgpt", url, "ChatGPT Scroll");
  const full = [{ role: "user", text: "q1", index: 0 }, { role: "assistant", text: "a1", index: 1 }, { role: "user", text: "q2", index: 2 }, { role: "assistant", text: "a2", index: 3 }]; 
  await dispatch({ type: "WEBBUDDY_SNAPSHOT", payload: { provider: "chatgpt", url, title: "Scroll", messages: full } }); 
  const before = await dispatch({ type: "WEBBUDDY_GET_BY_URL", provider: "chatgpt", url }); 
  const idsBefore = before.conversation.messages.map((m) => m.id); 
  const scrolled = await dispatch({ type: "WEBBUDDY_SNAPSHOT", payload: { provider: "chatgpt", url, title: "Scroll", messages: [{ role: "assistant", text: "a1", index: 0 }, { role: "user", text: "q2", index: 1 }] } }); 
  assert.equal(scrolled.stats.deleted, 0); 
  const after = await dispatch({ type: "WEBBUDDY_GET_BY_URL", provider: "chatgpt", url }); 
  const idsAfter = after.conversation.messages.map((m) => m.id); 
  assert.deepEqual(idsAfter, idsBefore); 
  assert.equal(after.conversation.messages.length, 4); 
  after.conversation.messages.forEach((m, i) => assert.equal(m.index, i)); 
}); 

/* ------------------------------------------------------------------ */
/* summary                                                             */
/* ------------------------------------------------------------------ */

if (failures.length) {
  console.error(`\n${failures.length} background test(s) failed, ${passed} passed.`);
  process.exit(1);
}

console.log(`\nAll ${passed} WebBuddy background checks passed.`);
