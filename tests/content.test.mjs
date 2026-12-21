/*
 * WebBuddy — content script tests.
 *
 * The real content.js is executed (via node:vm) against a simulated DOM with
 * a mocked chrome.runtime, so provider extraction, role inference, nesting
 * de-duplication, streaming deferral and the driver dry-run are exercised
 * without a browser or a logged-in account.
 */

import assert from "node:assert/strict";
import { DEFAULT_DRIVERS, normalizeDriver } from "../lib/drivers.js";
import { createDocument, el, loadContentScript, sleep } from "./dom-sim.mjs";

const CHATGPT = normalizeDriver(DEFAULT_DRIVERS.chatgpt);
const DEEPSEEK = normalizeDriver(DEFAULT_DRIVERS.deepseek);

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
 * @param {object[]} sent
 * @param {string} href
 * @returns {object[]}
 */
function snapshotsFor(sent, href) {
  return sent.filter((message) => message.type === "WEBBUDDY_SNAPSHOT" && message.payload.url === href);
}

/**
 * ChatGPT 2026 turn fixture: user prompts are [data-user-message-bubble] and
 * assistant responses are [data-chatgpt-assistant-response] wrapping
 * [data-response-body="<uuid>"]. Unknown roles fall back to a node the new
 * driver must ignore.
 *
 * @param {string} testid
 * @param {string} role
 * @param {string} id
 * @param {string} text
 */
function chatgptTurn(testid, role, id, text) {
  if (role === "user") {
    return el("div", {
      attrs: { "data-user-message-bubble": "true" },
      children: [el("div", { attrs: { class: "whitespace-pre-wrap" }, text })]
    });
  }
  if (role === "assistant") {
    return el("div", {
      attrs: { "data-chatgpt-assistant-response": "" },
      children: [
        el("div", { attrs: { class: "turn-label" }, text: "ChatGPT said:" }),
        el("div", {
          attrs: { "data-response-body": id },
          children: [
            el("div", {
              attrs: { "data-markdown-text-style": "assistant-message" },
              children: [el("p", { text })]
            })
          ]
        })
      ]
    });
  }
  return el("div", { attrs: { "data-message-author-role": role }, text });
}

/* ------------------------------------------------------------------ */
/* ChatGPT driver                                                      */
/* ------------------------------------------------------------------ */

const chatgptHref = "https://chatgpt.com/c/abc-123";

await test("ChatGPT: extracts user/assistant turns, ids, text and skips unmarked notices", async () => {
  const document = createDocument({
    title: "ChatGPT test",
    elements: [
      el("main", {
        children: [
          chatgptTurn("conversation-turn-1", "user", "m1", "What is 2+2?"),
          chatgptTurn("conversation-turn-2", "assistant", "m2", "4"),
          chatgptTurn("conversation-turn-3", "system", "m3", "internal policy notice")
        ]
      })
    ]
  });

  const scenario = await loadContentScript({
    document,
    driver: CHATGPT,
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href: chatgptHref
  });

  const snapshots = snapshotsFor(scenario.sent, chatgptHref);
  assert.equal(snapshots.length, 1, "one initial snapshot");
  const { messages } = snapshots[0].payload;
  assert.equal(messages.length, 2, "unmarked notices must not be captured");
  assert.deepEqual(
    messages.map((message) => [message.role, message.rawId, message.text]),
    [
      ["user", "", "What is 2+2?"],
      ["assistant", "m2", "4"]
    ]
  );
  assert.doesNotMatch(messages[1].text, /ChatGPT said/);
  scenario.cleanup();
});

await test("ChatGPT: an edited response produces a new snapshot with the new text", async () => {
  const answer = el("p", { text: "4" });
  const document = createDocument({
    elements: [
      el("main", {
        children: [
          chatgptTurn("conversation-turn-1", "user", "m1", "What is 2+2?"),
          el("div", {
            attrs: { "data-chatgpt-assistant-response": "" },
            children: [
              el("div", {
                attrs: { "data-response-body": "m2" },
                children: [
                  el("div", {
                    attrs: { "data-markdown-text-style": "assistant-message" },
                    children: [answer]
                  })
                ]
              })
            ]
          })
        ]
      })
    ]
  });

  const scenario = await loadContentScript({
    document,
    driver: CHATGPT,
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href: "https://chatgpt.com/c/edit-1"
  });

  answer.setText("4 (edited)");
  scenario.trigger();
  await sleep(400);

  const snapshots = snapshotsFor(scenario.sent, "https://chatgpt.com/c/edit-1");
  assert.equal(snapshots.length, 2, "initial + edited snapshot");
  assert.equal(snapshots[1].payload.messages[1].text, "4 (edited)");
  scenario.cleanup();
});

await test("ChatGPT: a single very long message is captured instead of being rejected as a wrapper", async () => {
  const longText = "x".repeat(13000);
  const document = createDocument({
    elements: [chatgptTurn("conversation-turn-1", "user", "m1", longText)]
  });

  const scenario = await loadContentScript({
    document,
    driver: CHATGPT,
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href: "https://chatgpt.com/c/long-1"
  });

  const snapshots = snapshotsFor(scenario.sent, "https://chatgpt.com/c/long-1");
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].payload.messages.length, 1);
  assert.equal(snapshots[0].payload.messages[0].text.length, 13000);
  scenario.cleanup();
});

/* ------------------------------------------------------------------ */
/* DeepSeek driver (no role attributes -> alternating fallback)        */
/* ------------------------------------------------------------------ */

await test("DeepSeek: alternating fallback assigns user/assistant when the DOM has no role data", async () => {
  const document = createDocument({
    elements: [
      el("div", {
        attrs: { "data-message-id": "d1" },
        children: [el("div", { attrs: { class: "ds-markdown" }, text: "question" })]
      }),
      el("div", {
        attrs: { "data-message-id": "d2" },
        children: [el("div", { attrs: { class: "ds-markdown" }, text: "answer" })]
      })
    ]
  });

  const scenario = await loadContentScript({
    document,
    driver: DEEPSEEK,
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href: "https://chat.deepseek.com/a/chat/s/abc"
  });

  const snapshots = snapshotsFor(scenario.sent, "https://chat.deepseek.com/a/chat/s/abc");
  assert.equal(snapshots.length, 1);
  assert.deepEqual(
    snapshots[0].payload.messages.map((message) => [message.role, message.rawId, message.text]),
    [
      ["user", "d1", "question"],
      ["assistant", "d2", "answer"]
    ]
  );
  scenario.cleanup();
});

await test("DeepSeek: one assistant turn records reasoning, search rows and the final answer", async () => {
  const userMessage = el("div", {
    attrs: { class: "ds-message" },
    children: [
      el("div", {
        attrs: { class: "fbb737a4" },
        children: [el("div", { attrs: { class: "ds-collapsible-text" }, text: "tell me who is elon musk" })]
      })
    ]
  });

  const assistantMessage = el("div", {
    attrs: { class: "ds-message" },
    children: [
      el("div", {
        attrs: { class: "_74c0879" },
        children: [
          el("div", {
            attrs: { class: "ds-think-content" },
            children: [el("p", { text: "The user asks who Elon Musk is. I should search." })]
          }),
          el("div", {
            attrs: { class: "_60aa7fb" },
            children: [el("span", { text: "Found 18 web pages" })]
          }),
          el("div", {
            attrs: { class: "e4c3fd02" },
            children: [
              el("div", { attrs: { class: "_02fb570" }, text: "Read 2 pages" }),
              el("div", { attrs: { class: "_9887d4d" }, text: "Elon Musk biography preview" })
            ]
          })
        ]
      }),
      el("div", {
        attrs: { class: "ds-markdown ds-assistant-message-main-content" },
        children: [el("p", { text: "Elon Musk is a business magnate and investor." })]
      })
    ]
  });

  const document = createDocument({ elements: [el("main", { children: [userMessage, assistantMessage] })] });

  const scenario = await loadContentScript({
    document,
    driver: normalizeDriver(DEFAULT_DRIVERS.deepseek),
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href: "https://chat.deepseek.com/a/chat/s/test"
  });

  const snapshots = snapshotsFor(scenario.sent, "https://chat.deepseek.com/a/chat/s/test");
  assert.equal(snapshots.length, 1);
  const [user, assistant] = snapshots[0].payload.messages;
  assert.equal(user.role, "user");
  assert.equal(user.text, "tell me who is elon musk");
  assert.equal(assistant.role, "assistant");
  assert.equal(assistant.text, "Elon Musk is a business magnate and investor.");
  assert.deepEqual(
    assistant.parts.map((part) => part.type),
    ["thinking", "tool", "tool", "text"]
  );
  assert.match(assistant.parts[0].text, /The user asks who Elon Musk is/);
  assert.match(assistant.parts[1].text, /^Found 18 web pages/);
  assert.match(assistant.parts[2].text, /^Read 2 pages/);
  assert.match(assistant.parts[2].text, /Elon Musk biography preview/);
  scenario.cleanup();
});

/* ------------------------------------------------------------------ */
/* Z.ai driver (role-specific markup)                                  */
/* ------------------------------------------------------------------ */

await test("Z.ai: roleSelectors capture the user query and the assistant answer with correct roles", async () => {
  const userTurn = el("div", {
    attrs: { class: "flex w-full user-message relative", id: "message-9c36dbf0" },
    children: [
      el("div", {
        attrs: { class: "chat-user w-full min-w-full markdown-prose" },
        children: [
          el("div", {
            attrs: { class: "flex justify-end pb-1" },
            children: [
              el("div", {
                attrs: { "data-expanded": "false" },
                children: [
                  el("div", {
                    attrs: { "data-user-bubble": "true" },
                    text: "tell me story about jensen huang in 50 words"
                  })
                ]
              })
            ]
          })
        ]
      })
    ]
  });

  const assistantTurn = el("div", {
    attrs: { class: "chat-assistant w-full min-w-full markdown-prose" },
    children: [
      el("div", {
        attrs: { class: "chat-markdown w-full" },
        children: [el("div", { attrs: { class: "markdown-body" }, text: "In 1993, Jensen Huang founded NVIDIA at a Denny's diner table." })]
      })
    ]
  });

  const document = createDocument({ elements: [el("main", { children: [userTurn, assistantTurn] })] });

  const scenario = await loadContentScript({
    document,
    driver: normalizeDriver(DEFAULT_DRIVERS.zai),
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href: "https://zchat.z.ai/c/1bb36536-53f2-4534-bf2f-ae201c557687"
  });

  const snapshots = snapshotsFor(scenario.sent, "https://zchat.z.ai/c/1bb36536-53f2-4534-bf2f-ae201c557687");
  assert.equal(snapshots.length, 1);
  const { messages } = snapshots[0].payload;
  assert.deepEqual(
    messages.map((message) => [message.role, message.rawId, message.text]),
    [
      ["user", "message-9c36dbf0", "tell me story about jensen huang in 50 words"],
      ["assistant", "", "In 1993, Jensen Huang founded NVIDIA at a Denny's diner table."]
    ]
  );
  scenario.cleanup();
});

await test("Z.ai: assistant-only markup is not mislabelled by position", async () => {
  const document = createDocument({
    elements: [
      el("div", {
        attrs: { class: "chat-assistant" },
        children: [
          el("div", {
            attrs: { class: "chat-markdown" },
            children: [el("div", { attrs: { class: "markdown-body" }, text: "Hi! I'm your Z.ai assistant." })]
          })
        ]
      })
    ]
  });

  const scenario = await loadContentScript({
    document,
    driver: normalizeDriver(DEFAULT_DRIVERS.zai),
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href: "https://zchat.z.ai/c/assistant-only"
  });

  const snapshots = snapshotsFor(scenario.sent, "https://zchat.z.ai/c/assistant-only");
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].payload.messages[0].role, "assistant");
  scenario.cleanup();
});

await test("Z.ai: one assistant turn captures thinking, tool traces and every text block as a single message", async () => {
  const document = createDocument({
    elements: [
      el("div", {
        attrs: { class: "chat-assistant w-full min-w-full markdown-prose" },
        children: [
          el("div", {
            attrs: { class: "not-prose my-4 w-7/10" },
            children: [el("button", { children: [el("span", { text: "Thought Process" })] })]
          }),
          el("div", { attrs: { class: "not-prose my-4 w-7/10 toolCallTrace" }, text: "Wrote 1 files" }),
          el("div", { attrs: { class: "chat-markdown" }, children: [el("p", { text: "First segment of the answer." })] }),
          el("div", { attrs: { class: "chat-markdown" }, children: [el("p", { text: "Second segment of the answer." })] })
        ]
      })
    ]
  });

  const scenario = await loadContentScript({
    document,
    driver: normalizeDriver(DEFAULT_DRIVERS.zai),
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href: "https://zchat.z.ai/c/parts-turn"
  });

  const snapshots = snapshotsFor(scenario.sent, "https://zchat.z.ai/c/parts-turn");
  assert.equal(snapshots.length, 1);
  const [message] = snapshots[0].payload.messages;
  assert.equal(message.role, "assistant");
  assert.deepEqual(message.parts, [
    { type: "thinking", text: "Thought Process" },
    { type: "tool", text: "Wrote 1 files" },
    { type: "text", text: "First segment of the answer." },
    { type: "text", text: "Second segment of the answer." }
  ]);
  assert.equal(message.text, "First segment of the answer.\n\nSecond segment of the answer.");
  assert.doesNotMatch(message.text, /\[thinking\]|\[tool\]/);
  scenario.cleanup();
});

/* ------------------------------------------------------------------ */
/* ChatGPT 2026 DOM                                                    */
/* ------------------------------------------------------------------ */

await test("ChatGPT: data-attribute roles capture both prompt and response", async () => {
  const document = createDocument({
    elements: [
      el("main", {
        children: [
          el("div", {
            attrs: { "data-user-message-bubble": "true" },
            children: [el("div", { attrs: { class: "whitespace-pre-wrap" }, text: "hello chatgpt" })]
          }),
          el("div", {
            attrs: { "data-chatgpt-assistant-response": "" },
            children: [
              el("div", {
                attrs: { "data-response-body": "resp-123" },
                children: [
                  el("div", {
                    attrs: { "data-markdown-text-style": "assistant-message" },
                    children: [el("p", { text: "Hi there, this is the complete answer." })]
                  })
                ]
              })
            ]
          })
        ]
      })
    ]
  });

  const scenario = await loadContentScript({
    document,
    driver: normalizeDriver(DEFAULT_DRIVERS.chatgpt),
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href: "https://chatgpt.com/c/6b12d649"
  });

  const snapshots = snapshotsFor(scenario.sent, "https://chatgpt.com/c/6b12d649");
  assert.equal(snapshots.length, 1);
  const messages = snapshots[0].payload.messages;
  assert.deepEqual(
    messages.map((message) => [message.role, message.rawId]),
    [
      ["user", ""],
      ["assistant", "resp-123"]
    ]
  );
  assert.equal(messages[0].text, "hello chatgpt");
  assert.match(messages[1].text, /Hi there, this is the complete answer\./);
  scenario.cleanup();
});

/* ------------------------------------------------------------------ */
/* Streaming deferral                                                  */
/* ------------------------------------------------------------------ */

await test("streaming: snapshots wait for the stop button, then resume", async () => {
  const stop = el("button", { attrs: { "data-testid": "stop-button" } });
  const wrapper = el("div", {
    children: [stop, chatgptTurn("conversation-turn-1", "user", "m1", "streaming question")]
  });
  const document = createDocument({ elements: [wrapper] });

  const scenario = await loadContentScript({
    document,
    driver: CHATGPT,
    settings: { debounceMs: 150, skipWhileStreaming: true },
    href: "https://chatgpt.com/c/stream-1"
  });

  assert.equal(snapshotsFor(scenario.sent, "https://chatgpt.com/c/stream-1").length, 0, "deferred while streaming");

  wrapper.children = wrapper.children.filter((child) => child !== stop);
  stop.parentElement = null;
  scenario.trigger();
  await sleep(500);

  assert.equal(snapshotsFor(scenario.sent, "https://chatgpt.com/c/stream-1").length, 1, "captured after streaming");
  scenario.cleanup();
});

/* ------------------------------------------------------------------ */
/* Driver dry run (Options -> Test on open tab)                        */
/* ------------------------------------------------------------------ */

await test("WEBBUDDY_TEST_DRIVER: dry run works with an unsaved driver and reports diagnostics", async () => {
  const document = createDocument({
    elements: [
      el("div", {
        attrs: { class: "custom-bubble" },
        children: [el("div", { attrs: { class: "custom-content" }, text: "custom text" })]
      })
    ]
  });

  const scenario = await loadContentScript({
    document,
    driver: CHATGPT,
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href: "https://chatgpt.com/c/dry-run"
  });

  const customDriver = {
    ...CHATGPT,
    selectors: {
      ...CHATGPT.selectors,
      message: [".custom-bubble"],
      content: [".custom-content"],
      roleAttribute: null,
      role: [],
      roleValues: {}
    },
    roleFallback: "alternate"
  };

  const response = await new Promise((resolve) => {
    const returned = scenario.listener({ type: "WEBBUDDY_TEST_DRIVER", driver: customDriver, settings: { debounceMs: 150 } }, {}, resolve);
    assert.equal(returned, false, "dry run responds synchronously");
  });

  assert.equal(response.ok, true);
  assert.equal(response.count, 1);
  assert.equal(response.diagnostics.selector, ".custom-bubble");
  assert.equal(response.preview[0].role, "user");
  assert.equal(response.preview[0].text, "custom text");
  scenario.cleanup();
});

await test("WEBBUDDY_DIAGNOSE: reports the active driver and extraction counts", async () => {
  const document = createDocument({
    elements: [chatgptTurn("conversation-turn-1", "user", "m1", "hello")]
  });

  const scenario = await loadContentScript({
    document,
    driver: CHATGPT,
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href: "https://chatgpt.com/c/diagnose-1"
  });

  const response = await new Promise((resolve) => {
    scenario.listener({ type: "WEBBUDDY_DIAGNOSE" }, {}, resolve);
  });

  assert.equal(response.driverId, "chatgpt");
  assert.equal(response.extraction.messages, 1);
  assert.equal(response.extraction.selector, "roleSelectors");
  assert.equal(response.extraction.roleSelectors.user['[data-user-message-bubble="true"]'], 1);
  scenario.cleanup();
});

await test("Qwen: role selectors capture user prompt and assistant answer", async () => { 
  const document = createDocument({ elements: [ el("div", { attrs: { class: "qwen-chat-message qwen-chat-message-user" }, children: [ el("p", { attrs: { class: "user-message-content" }, text: "hi there" }) ] }), el("div", { attrs: { class: "qwen-chat-message qwen-chat-message-assistant" }, children: [ el("div", { attrs: { class: "response-message-content" }, text: "hello from qwen" }) ] }) ] }); 
  const scenario = await loadContentScript({ document, driver: normalizeDriver(DEFAULT_DRIVERS.qwen), settings: { debounceMs: 120, skipWhileStreaming: false }, href: "https://chat.qwen.ai/c/x" }); 
  const snap = snapshotsFor(scenario.sent, "https://chat.qwen.ai/c/x"); const msgs = snap[0].payload.messages; assert.deepEqual(msgs.map((m) => [m.role, m.text]), [["user", "hi there"], ["assistant", "hello from qwen"]]); scenario.cleanup(); }); 
await test("ChatGLM: role selectors capture user prompt and assistant answer", async () => { 
  const document = createDocument({ elements: [ el("div", { attrs: { class: "user-message-item" }, children: [ el("span", { attrs: { class: "user-message-item__text-content" }, text: "hi glm" }) ] }), el("div", { attrs: { class: "part-bubble" }, children: [ el("div", { attrs: { class: "message-content-wrapper" }, children: [ el("div", { attrs: { class: "markdown-body" }, text: "hello from glm" }) ] }) ] }) ] }); 
  const scenario = await loadContentScript({ document, driver: normalizeDriver(DEFAULT_DRIVERS.zhipu), settings: { debounceMs: 120, skipWhileStreaming: false }, href: "https://chatglm.cn/chat/general/x" }); 
  const snap = snapshotsFor(scenario.sent, "https://chatglm.cn/chat/general/x"); const msgs = snap[0].payload.messages; assert.deepEqual(msgs.map((m) => [m.role, m.text]), [["user", "hi glm"], ["assistant", "hello from glm"]]); scenario.cleanup(); }); 

/* ------------------------------------------------------------------ */
/* working folder gating                                               */
/* ------------------------------------------------------------------ */

await test("no working folder: capture is off, but the floating folder button is shown", async () => {
  const href = "https://chatgpt.com/c/no-folder";
  const document = createDocument({
    elements: [chatgptTurn("conversation-turn-1", "user", "m1", "hello without a folder")]
  });

  const scenario = await loadContentScript({
    document,
    driver: CHATGPT,
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href,
    workspace: null
  });

  assert.equal(snapshotsFor(scenario.sent, href).length, 0, "no snapshot while no folder is chosen");

  const host = document.querySelector("#webbuddy-folder-host");
  assert.ok(host, "floating host is injected");
  const button = host.shadowRoot.children.find(
    (child) => child.tagName === "button" && String(child.className).includes("webbuddy-folder-button")
  );
  assert.ok(button, "floating folder button exists inside the shadow root");
  assert.match(button.textContent, /Choose working folder/);

  button.click();
  await sleep(30);
  const picker = scenario.sent.find((message) => message.type === "WEBBUDDY_OPEN_WORKSPACE_PICKER");
  assert.ok(picker, "clicking the button asks the background to open the picker");
  assert.equal(picker.provider, "chatgpt");
  assert.equal(picker.url, href);
  scenario.cleanup();
});

await test("choosing a working folder later turns capture on and updates the button", async () => {
  const href = "https://chatgpt.com/c/late-folder";
  const document = createDocument({
    elements: [chatgptTurn("conversation-turn-1", "user", "m1", "hello after choosing")]
  });

  const scenario = await loadContentScript({
    document,
    driver: CHATGPT,
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href,
    workspace: null
  });
  assert.equal(snapshotsFor(scenario.sent, href).length, 0);

  scenario.setWorkspace({ selected: true, name: "My Project", permission: "granted", folder: "My Project" });
  scenario.storageChanged({ "webbuddy:workspaceVersion": Date.now() });
  await sleep(250);

  assert.equal(snapshotsFor(scenario.sent, href).length, 1, "capture starts once a folder is chosen");
  const host = document.querySelector("#webbuddy-folder-host");
  const button = host.shadowRoot.children.find(
    (child) => child.tagName === "button" && String(child.className).includes("webbuddy-folder-button")
  );
  assert.match(button.textContent, /My Project/);
  scenario.cleanup();
});

await test("floating folder button can be dragged and remembers its position per site", async () => {
  const href = "https://chatgpt.com/c/draggable-button";
  const document = createDocument({
    elements: [chatgptTurn("conversation-turn-1", "user", "m1", "hello draggable")]
  });
  const scenario = await loadContentScript({
    document,
    driver: CHATGPT,
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href,
    workspace: null
  });
  await sleep(20);

  const host = document.querySelector("#webbuddy-folder-host");
  const button = host.shadowRoot.children.find(
    (child) => child.tagName === "button" && String(child.className).includes("webbuddy-folder-button")
  );
  assert.ok(button, "floating folder button exists");

  button.dispatch("pointerdown", { pointerId: 7, button: 0, clientX: 100, clientY: 100 });
  button.dispatch("pointermove", { pointerId: 7, clientX: 160, clientY: 140 });
  button.dispatch("pointerup", { pointerId: 7, clientX: 160, clientY: 140 });

  assert.equal(host.style.left, "60px", "drag moves the button horizontally");
  assert.equal(host.style.top, "40px", "drag moves the button vertically");
  assert.equal(host.style.right, "auto");
  assert.equal(host.style.bottom, "auto");

  button.click();
  await sleep(30);
  assert.equal(
    scenario.sent.filter((message) => message.type === "WEBBUDDY_OPEN_WORKSPACE_PICKER").length,
    0,
    "finishing a drag does not open the picker"
  );
  assert.deepEqual(
    scenario.storage.get("webbuddy:folderButtonPosition:chatgpt.com"),
    { left: 60, top: 40 },
    "position is persisted for this site"
  );

  scenario.cleanup();

  const restoredDocument = createDocument({
    elements: [chatgptTurn("conversation-turn-1", "user", "m1", "hello draggable")]
  });
  const restored = await loadContentScript({
    document: restoredDocument,
    driver: CHATGPT,
    settings: { debounceMs: 150, skipWhileStreaming: false },
    href,
    workspace: null,
    storage: Object.fromEntries(scenario.storage)
  });
  await sleep(50);
  const restoredHost = restoredDocument.querySelector("#webbuddy-folder-host");
  assert.equal(restoredHost.style.left, "60px", "saved horizontal position is restored");
  assert.equal(restoredHost.style.top, "40px", "saved vertical position is restored");
  restored.cleanup();
});

/* ------------------------------------------------------------------ */
/* summary                                                             */
/* ------------------------------------------------------------------ */

if (failures.length) {
  console.error(`\n${failures.length} content test(s) failed, ${passed} passed.`);
  process.exit(1);
}

console.log(`\nAll ${passed} WebBuddy content checks passed.`);
process.exit(0);
