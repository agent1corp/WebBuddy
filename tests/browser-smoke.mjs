/*
 * WebBuddy — real-browser smoke test (not part of build.py).
 *
 * Launches headless Chrome with this unpacked extension, inspects the options
 * and popup pages for runtime errors, and exercises the MV3 service worker
 * through the DevTools protocol.
 *
 *   node tests/browser-smoke.mjs
 *   CHROME_BIN=/path/to/chrome node tests/browser-smoke.mjs
 *
 * Requires Chrome >= 120 and Node >= 22 (global WebSocket/fetch).
 */

import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const PROFILE = path.join(ROOT, ".tmp-chrome-profile");
const CHROME =
  process.env.CHROME_BIN ||
  (process.platform === "win32"
    ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
    : "/usr/bin/google-chrome");

if (!existsSync(CHROME)) {
  console.error(`Chrome not found at ${CHROME}. Set CHROME_BIN.`);
  process.exit(2);
}

/* ------------------------------------------------------------------ */
/* minimal CDP client                                                  */
/* ------------------------------------------------------------------ */

class Cdp {
  constructor(url) {
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.socket = new WebSocket(url);
    this.socket.onmessage = (event) => this.#dispatch(JSON.parse(event.data));
    this.closed = new Promise((resolve) => {
      this.socket.onclose = resolve;
    });
  }

  open() {
    return new Promise((resolve, reject) => {
      this.socket.onopen = resolve;
      this.socket.onerror = () => reject(new Error("CDP websocket failed to open"));
    });
  }

  #dispatch(message) {
    if (message.id && this.pending.has(message.id)) {
      const { resolve, reject } = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) reject(new Error(`${message.error.message} (${message.error.code})`));
      else resolve(message.result);
      return;
    }
    if (message.method) {
      const key = `${message.sessionId || ""}|${message.method}`;
      for (const callback of this.listeners.get(key) || []) callback(message.params);
    }
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  on(sessionId, method, callback) {
    const key = `${sessionId || ""}|${method}`;
    if (!this.listeners.has(key)) this.listeners.set(key, []);
    this.listeners.get(key).push(callback);
  }

  close() {
    try {
      this.socket.close();
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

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
    console.error(`  FAIL ${name}\n       ${String(error.stack || error).split("\n").join("\n       ")}`);
  }
}

/**
 * @param {Cdp} cdp
 * @param {string} sessionId
 * @param {string} expression
 * @returns {Promise<any>}
 */
async function evaluate(cdp, sessionId, expression) {
  const result = await cdp.send(
    "Runtime.evaluate",
    { expression, returnByValue: true, awaitPromise: true, includeCommandLineAPI: false },
    sessionId
  );
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  }
  return result.result?.value;
}

/**
 * @param {Cdp} cdp
 * @param {string} url
 * @returns {Promise<{sessionId: string, targetId: string, errors: string[]}>}
 */
async function openExtensionPage(cdp, url) {
  const { targetId } = await cdp.send("Target.createTarget", { url });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });

  const errors = [];
  cdp.on(sessionId, "Runtime.exceptionThrown", (params) => {
    errors.push(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || "exception");
  });
  cdp.on(sessionId, "Runtime.consoleAPICalled", (params) => {
    if (params.type !== "error" && params.type !== "assert") return;
    errors.push((params.args || []).map((arg) => arg.value ?? arg.description ?? "").join(" "));
  });
  cdp.on(sessionId, "Log.entryAdded", (params) => {
    if (params.entry?.level === "error") errors.push(params.entry.text);
  });

  await cdp.send("Runtime.enable", {}, sessionId);
  await cdp.send("Log.enable", {}, sessionId);
  await delay(400);
  return { sessionId, targetId, errors };
}

/**
 * @param {Cdp} cdp
 * @param {string} sessionId
 * @param {string} expression
 * @param {number} [timeout]
 */
async function poll(cdp, sessionId, expression, timeout = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await evaluate(cdp, sessionId, expression);
    if (value) return value;
    await delay(150);
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* launch                                                              */
/* ------------------------------------------------------------------ */

rmSync(PROFILE, { recursive: true, force: true });
const args = [
  "--headless=new",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  "--disable-features=Translate,OptimizationHints,MediaRouter",
  `--user-data-dir=${PROFILE}`,
  "--remote-debugging-port=0",
  "--remote-allow-origins=*",
  `--disable-extensions-except=${ROOT}`,
  `--load-extension=${ROOT}`,
  "about:blank"
];

const chrome = spawn(CHROME, args, { stdio: ["ignore", "pipe", "pipe"] });
let stderr = "";
chrome.stderr.on("data", (chunk) => {
  stderr += chunk.toString();
});

let cdp = null;

try {
  const portFile = path.join(PROFILE, "DevToolsActivePort");
  let port = "";
  const deadline = Date.now() + 15000;
  while (!port && Date.now() < deadline) {
    if (chrome.exitCode !== null) throw new Error(`Chrome exited early (${chrome.exitCode}).\n${stderr.slice(-2000)}`);
    if (existsSync(portFile)) {
      port = readFileSync(portFile, "utf8").split("\n")[0].trim();
      if (port) break;
    }
    await delay(200);
  }

  if (!port) throw new Error(`Chrome did not expose a debugging port.\n${stderr.slice(-2000)}`);

  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  cdp = new Cdp(version.webSocketDebuggerUrl);
  await cdp.open();

  /* Find the extension service worker target (it starts on install). */
  let worker = null;
  for (let attempt = 0; attempt < 40 && !worker; attempt += 1) {
    const { targetInfos } = await cdp.send("Target.getTargets");
    worker = targetInfos.find(
      (target) =>
        (target.type === "service_worker" || target.type === "background_page") &&
        target.url.startsWith("chrome-extension://")
    );
    if (!worker) await delay(250);
  }

  if (!worker) throw new Error(`Extension service worker target not found.\n${stderr.slice(-2000)}`);
  const extensionId = new URL(worker.url).host;
  console.log(`\nWebBuddy ${extensionId} · Chrome ${version.Browser}\n`);

  const { sessionId: workerSession } = await cdp.send("Target.attachToTarget", {
    targetId: worker.targetId,
    flatten: true
  });
  await cdp.send("Runtime.enable", {}, workerSession);

  await test("extension loads with a live MV3 service worker", async () => {
    const manifestVersion = await evaluate(cdp, workerSession, "chrome.runtime.getManifest().manifest_version");
    if (manifestVersion !== 3) throw new Error(`manifest_version is ${manifestVersion}`);
    const api = await evaluate(
      cdp,
      workerSession,
      "JSON.stringify({ storage: typeof chrome.storage.local.get, runtime: typeof chrome.runtime.onMessage.addListener })"
    );
    const parsed = JSON.parse(api);
    if (parsed.storage !== "function") throw new Error("chrome.storage.local missing in worker");
    if (parsed.runtime !== "function") throw new Error("runtime.onMessage missing in worker");
  });

  await test("service worker persists settings through chrome.storage", async () => {
    const value = await evaluate(
      cdp,
      workerSession,
      `(async () => {
         await chrome.storage.local.set({ "webbuddy:settings": { subfolder: "E2E", debounceMs: 900 } });
         const stored = await chrome.storage.local.get("webbuddy:settings");
         return stored["webbuddy:settings"].subfolder + ":" + stored["webbuddy:settings"].debounceMs;
       })()`
    );
    if (value !== "E2E:900") throw new Error(`unexpected storage round-trip: ${value}`);
    await evaluate(cdp, workerSession, 'chrome.storage.local.remove("webbuddy:settings")');
  });

  const options = await openExtensionPage(cdp, `chrome-extension://${extensionId}/options.html`);

  await test("options page boots without runtime errors", async () => {
    const state = await poll(
      cdp,
      options.sessionId,
      `(() => {
         const pill = document.getElementById("pill");
         if (!pill || pill.textContent === "checking") return null;
         const read = (id) => document.getElementById(id)?.textContent ?? "";
         return JSON.stringify({
           pill: pill.textContent,
           sections: document.querySelectorAll("section.card").length,
           driverChars: document.getElementById("driver-json")?.value.length ?? 0,
           preview: read("filename-preview"),
           folder: read("folder-name"),
           fsa: typeof window.showDirectoryPicker
         });
       })()`
    );
    if (!state) throw new Error("options page never finished booting");
    const parsed = JSON.parse(state);
    if (parsed.sections !== 4) throw new Error(`expected 4 settings sections, got ${parsed.sections}`);
    if (parsed.driverChars < 200) throw new Error("driver editor is empty");
    if (!parsed.preview.includes(".json")) throw new Error(`filename preview missing: ${parsed.preview}`);
    if (parsed.fsa !== "function") throw new Error("File System Access API unavailable in the extension page");
    if (parsed.pill !== "browser only") throw new Error(`unexpected archive state: ${parsed.pill}`);
  });

  await test("options page reports no console errors", async () => {
    await delay(600);
    if (options.errors.length) throw new Error(options.errors.join("\n"));
  });

  const popup = await openExtensionPage(cdp, `chrome-extension://${extensionId}/popup.html`);

  await test("popup page renders the empty archive state without errors", async () => {
    const state = await poll(
      cdp,
      popup.sessionId,
      `(() => {
         const pill = document.getElementById("pill");
         if (!pill || pill.textContent === "loading") return null;
         return JSON.stringify({
           pill: pill.textContent,
           status: document.getElementById("status")?.textContent ?? "",
           empty: document.querySelector("#list .empty")?.textContent ?? ""
         });
       })()`
    );
    if (!state) throw new Error("popup never finished refreshing");
    const parsed = JSON.parse(state);
    if (parsed.pill !== "browser only") throw new Error(`unexpected archive state: ${parsed.pill}`);
    if (!parsed.empty.includes("No conversations yet")) throw new Error(`empty state missing: ${parsed.empty}`);
  });

  await test("popup reports no console errors", async () => {
    await delay(600);
    if (popup.errors.length) throw new Error(popup.errors.join("\n"));
  });

  /* Extension pages can talk to the background router. */
  await test("content/background protocol responds from a real extension page", async () => {
    const response = await evaluate(
      cdp,
      options.sessionId,
      `chrome.runtime.sendMessage({ type: "WEBBUDDY_CONFIG", host: "chat.deepseek.com" })
         .then((reply) => JSON.stringify({ ok: reply.ok, driver: reply.driver?.id, debounce: reply.settings?.debounceMs }))`
    );
    const parsed = JSON.parse(response);
    if (!parsed.ok) throw new Error("WEBBUDDY_CONFIG failed");
    if (parsed.driver !== "deepseek") throw new Error(`driver resolved to ${parsed.driver}`);
  });
} catch (error) {
  failures.push({ name: "browser harness", error });
  console.error(`\nBrowser harness error: ${error.message}`);
} finally {
  try {
    cdp?.close();
  } catch {
    /* ignore */
  }
  chrome.kill();
  await delay(400);
  rmSync(PROFILE, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`\n${failures.length} browser check(s) failed, ${passed} passed.`);
  process.exit(1);
}

console.log(`\nAll ${passed} WebBuddy browser checks passed.`);
process.exit(0);
