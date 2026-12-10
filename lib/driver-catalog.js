/*
 * WebBuddy - extra provider drivers (v0.1.1 catalog).
 *
 * Best-effort, configuration-only drivers for widely used LLM web chats beyond
 * the three live-validated built-ins (ChatGPT, DeepSeek, Z.ai). Enabled by
 * default so WebBuddy transparently logs chats on these sites, but their
 * selectors were authored from public markup knowledge and are NOT live-verified
 * in this build. Use Options -> Drivers -> Test on open tab to inspect match
 * counts and adjust, then Save. Nothing here runs code: every field is data
 * consumed by lib/drivers.js + content.js.
 *
 * `status: "best-effort"` is advisory metadata (ignored by the runtime).
 */

export const EXTRA_DRIVERS = {
  gemini: {
    id: "gemini",
    label: "Google Gemini",
    status: "best-effort",
    enabled: true,
    hosts: ["gemini.google.com"],
    selectors: {
      message: ["user-query", "model-response", "message-content", ".conversation-container"],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "id",
      content: [".query-text", ".markdown", "message-content .markdown", ".response-content"],
      exclude: ["mat-icon", ".response-footer"],
      title: ["h1", ".conversation-title"]
    },
    roleSelectors: {
      user: ["user-query"],
      assistant: ["model-response"]
    },
    contentParts: [
      { selector: ".thoughts-content, .model-thoughts", type: "thinking" },
      { selector: ".markdown, message-content .markdown", type: "text" }
    ],
    roleMarkers: [],
    streaming: ['button[aria-label*="Stop" i]', ".streaming"],
    roleFallback: "unknown",
    virtualized: true,
    debounceMs: null
  },

  copilot: {
    id: "copilot",
    label: "Microsoft Copilot",
    status: "best-effort",
    enabled: true,
    hosts: ["copilot.microsoft.com"],
    selectors: {
      message: ['[data-content="ai-message"]', '[data-content="user-message"]', '[data-testid="ai-message"]', '[data-testid="user-message"]'],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "data-message-id",
      content: [".markdown", '[class*="markdown"]', ".ac-textBlock"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: ['[data-content="user-message"]', '[data-testid="user-message"]'],
      assistant: ['[data-content="ai-message"]', '[data-testid="ai-message"]']
    },
    contentParts: [{ selector: ".markdown, .ac-textBlock", type: "text" }],
    roleMarkers: [],
    streaming: ['button[aria-label*="Stop" i]', '[data-testid="stop-button"]'],
    roleFallback: "unknown",
    virtualized: true,
    debounceMs: null
  },

  perplexity: {
    id: "perplexity",
    label: "Perplexity",
    status: "best-effort",
    enabled: true,
    hosts: ["perplexity.ai", "www.perplexity.ai"],
    selectors: {
      message: ['[data-testid="user-message"]', ".prose", '[class*="Answer"]'],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "data-message-id",
      content: [".prose", '[class*="markdown"]'],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: ['[data-testid="user-message"]'],
      assistant: [".prose", '[class*="Answer"]']
    },
    contentParts: [{ selector: ".prose", type: "text" }],
    roleMarkers: [],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: false,
    debounceMs: null
  },

  mistral: {
    id: "mistral",
    label: "Mistral Le Chat",
    status: "best-effort",
    enabled: true,
    hosts: ["chat.mistral.ai"],
    selectors: {
      message: ["[data-message-author-role]", ".message", '[class*="message"]'],
      role: ["[data-message-author-role]"],
      roleAttribute: "data-message-author-role",
      roleValues: { user: "user", assistant: "assistant", system: "system" },
      id: [],
      idAttribute: "data-message-id",
      content: [".markdown", '[class*="markdown"]', ".prose"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: { user: [], assistant: [] },
    contentParts: [{ selector: ".markdown, .prose", type: "text" }],
    roleMarkers: [
      { pattern: "user|human", flags: "i", role: "user" },
      { pattern: "assistant|bot", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: false,
    debounceMs: null
  },

  grok: {
    id: "grok",
    label: "xAI Grok",
    status: "best-effort",
    enabled: true,
    hosts: ["grok.com", "www.grok.com"],
    selectors: {
      message: ['[data-testid="user-message"]', ".message-bubble", '[class*="message"]'],
      role: ["[data-message-author-role]"],
      roleAttribute: "data-message-author-role",
      roleValues: { user: "user", assistant: "assistant", system: "system" },
      id: [],
      idAttribute: "data-message-id",
      content: [".prose", ".markdown", '[class*="markdown"]'],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: ['[data-testid="user-message"]'],
      assistant: [".message-bubble", '[class*="response"]']
    },
    contentParts: [{ selector: ".prose, .markdown", type: "text" }],
    roleMarkers: [
      { pattern: "user|human", flags: "i", role: "user" },
      { pattern: "assistant|grok", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: true,
    debounceMs: null
  },

  poe: {
    id: "poe",
    label: "Poe",
    status: "best-effort",
    enabled: true,
    hosts: ["poe.com"],
    selectors: {
      message: ['[class*="Message_row"]', '[class*="Message"]'],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "data-message-id",
      content: ['[class*="Markdown"]', ".prose"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: ['[class*="Message_rightSide"]', '[class*="Message_bubbleRight"]'],
      assistant: ['[class*="Message_leftSide"]', '[class*="Message_bubbleLeft"]']
    },
    contentParts: [{ selector: '[class*="Markdown"], .prose', type: "text" }],
    roleMarkers: [
      { pattern: "user", flags: "i", role: "user" },
      { pattern: "bot|assistant", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: true,
    debounceMs: null
  },

  you: {
    id: "you",
    label: "You.com",
    status: "best-effort",
    enabled: true,
    hosts: ["you.com", "www.you.com"],
    selectors: {
      message: ['[data-testid="user-message"]', '[class*="message"]', ".prose"],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "data-message-id",
      content: [".prose", ".markdown"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: ['[data-testid="user-message"]'],
      assistant: [".prose"]
    },
    contentParts: [{ selector: ".prose, .markdown", type: "text" }],
    roleMarkers: [],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: false,
    debounceMs: null
  },

  huggingface: {
    id: "huggingface",
    label: "Hugging Face Chat",
    status: "best-effort",
    enabled: true,
    hosts: ["huggingface.co"],
    selectors: {
      message: ["[data-message-author-role]", ".message", '[class*="message"]'],
      role: ["[data-message-author-role]"],
      roleAttribute: "data-message-author-role",
      roleValues: { user: "user", assistant: "assistant", system: "system" },
      id: [],
      idAttribute: "data-message-id",
      content: [".prose", ".markdown"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: { user: [], assistant: [] },
    contentParts: [{ selector: ".prose, .markdown", type: "text" }],
    roleMarkers: [
      { pattern: "user|human", flags: "i", role: "user" },
      { pattern: "assistant|bot", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: false,
    debounceMs: null
  },

  kimi: {
    id: "kimi",
    label: "Kimi (Moonshot)",
    status: "best-effort",
    enabled: true,
    hosts: ["kimi.moonshot.cn", "kimi.com", "www.kimi.com"],
    selectors: {
      message: [".chat-content-item", '[class*="message"]', '[class*="chat-item"]'],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "data-message-id",
      content: [".markdown", '[class*="markdown"]', ".segment-content"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: [".chat-content-item-user", '[class*="user-content"]', '[class*="user"]'],
      assistant: [".chat-content-item-assistant", '[class*="assistant-content"]', '[class*="assistant"]']
    },
    contentParts: [{ selector: ".markdown, .segment-content", type: "text" }],
    roleMarkers: [
      { pattern: "user", flags: "i", role: "user" },
      { pattern: "assistant|kimi", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="Stop" i]', '[class*="stop"]'],
    roleFallback: "unknown",
    virtualized: true,
    debounceMs: null
  },

  qwen: {
    id: "qwen",
    label: "Qwen (Tongyi)",
    status: "best-effort",
    enabled: true,
    hosts: ["tongyi.aliyun.com", "chat.qwen.ai"],
    selectors: {
      message: ['[class*="message"]', ".chat-item", '[class*="bubble"]'],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "data-message-id",
      content: [".markdown", '[class*="markdown"]', ".text-content"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: ['[class*="user-message"]', '[class*="question"]'],
      assistant: ['[class*="assistant-message"]', '[class*="answer"]', '[class*="response"]']
    },
    contentParts: [{ selector: ".markdown, .text-content", type: "text" }],
    roleMarkers: [
      { pattern: "user|human", flags: "i", role: "user" },
      { pattern: "assistant|bot|qwen", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: true,
    debounceMs: null
  },

  doubao: {
    id: "doubao",
    label: "Doubao (ByteDance)",
    status: "best-effort",
    enabled: true,
    hosts: ["doubao.com", "www.doubao.com"],
    selectors: {
      message: ['[class*="message"]', '[class*="chat-item"]', '[data-testid="message"]'],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "data-message-id",
      content: [".markdown", '[class*="markdown"]', ".text-content"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: ['[class*="user"]', '[class*="question"]'],
      assistant: ['[class*="assistant"]', '[class*="answer"]', '[class*="bot"]']
    },
    contentParts: [{ selector: ".markdown, .text-content", type: "text" }],
    roleMarkers: [
      { pattern: "user|human", flags: "i", role: "user" },
      { pattern: "assistant|bot|doubao", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: true,
    debounceMs: null
  },

  yuanbao: {
    id: "yuanbao",
    label: "Yuanbao (Tencent)",
    status: "best-effort",
    enabled: true,
    hosts: ["yuanbao.tencent.com"],
    selectors: {
      message: ['[class*="message"]', '[class*="chat-item"]', ".agent-chat__bubble"],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "data-message-id",
      content: [".markdown", '[class*="markdown"]', ".hyc-content"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: ['[class*="user"]', ".agent-chat__bubble--user"],
      assistant: ['[class*="assistant"]', ".agent-chat__bubble--ai", '[class*="ai"]']
    },
    contentParts: [{ selector: ".markdown, .hyc-content", type: "text" }],
    roleMarkers: [
      { pattern: "user|human", flags: "i", role: "user" },
      { pattern: "assistant|bot|ai", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: true,
    debounceMs: null
  },

  zhipu: {
    id: "zhipu",
    label: "ChatGLM (Zhipu)",
    status: "best-effort",
    enabled: true,
    hosts: ["chatglm.cn"],
    selectors: {
      message: ['[class*="message"]', ".chat-item", '[class*="bubble"]'],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "data-message-id",
      content: [".markdown", '[class*="markdown"]', ".answer-content"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: ['[class*="user"]', '[class*="question"]'],
      assistant: ['[class*="assistant"]', '[class*="answer"]']
    },
    contentParts: [{ selector: ".markdown, .answer-content", type: "text" }],
    roleMarkers: [
      { pattern: "user|human", flags: "i", role: "user" },
      { pattern: "assistant|bot|glm", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: true,
    debounceMs: null
  },

  spark: {
    id: "spark",
    label: "iFlytek Spark",
    status: "best-effort",
    enabled: true,
    hosts: ["xinghuo.xfyun.cn"],
    selectors: {
      message: ['[class*="message"]', '[class*="chat-item"]', '[class*="bubble"]'],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "data-message-id",
      content: [".markdown", '[class*="markdown"]', ".content"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: ['[class*="user"]', '[class*="question"]'],
      assistant: ['[class*="assistant"]', '[class*="answer"]', '[class*="spark"]']
    },
    contentParts: [{ selector: ".markdown, .content", type: "text" }],
    roleMarkers: [
      { pattern: "user|human", flags: "i", role: "user" },
      { pattern: "assistant|bot|spark", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: false,
    debounceMs: null
  },

  tiangong: {
    id: "tiangong",
    label: "Tiangong (Kunlun)",
    status: "best-effort",
    enabled: true,
    hosts: ["tiangong.cn", "www.tiangong.cn"],
    selectors: {
      message: ['[class*="message"]', '[class*="chat-item"]', '[class*="bubble"]'],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "data-message-id",
      content: [".markdown", '[class*="markdown"]', ".content"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: ['[class*="user"]', '[class*="question"]'],
      assistant: ['[class*="assistant"]', '[class*="answer"]', '[class*="bot"]']
    },
    contentParts: [{ selector: ".markdown, .content", type: "text" }],
    roleMarkers: [
      { pattern: "user|human", flags: "i", role: "user" },
      { pattern: "assistant|bot", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: false,
    debounceMs: null
  },

  ernie: {
    id: "ernie",
    label: "ERNIE Bot (Baidu)",
    status: "best-effort",
    enabled: true,
    hosts: ["yiyan.baidu.com"],
    selectors: {
      message: ['[class*="message"]', '[class*="chat-item"]', '[class*="bubble"]'],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "data-message-id",
      content: [".markdown", '[class*="markdown"]', ".content"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: ['[class*="user"]', '[class*="question"]'],
      assistant: ['[class*="assistant"]', '[class*="answer"]', '[class*="bot"]']
    },
    contentParts: [{ selector: ".markdown, .content", type: "text" }],
    roleMarkers: [
      { pattern: "user|human", flags: "i", role: "user" },
      { pattern: "assistant|bot|ernie", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: false,
    debounceMs: null
  },

  minimax: {
    id: "minimax",
    label: "MiniMax",
    status: "best-effort",
    enabled: true,
    hosts: ["minimaxi.com", "chat.minimaxi.com"],
    selectors: {
      message: ['[class*="message"]', '[class*="chat-item"]', '[class*="bubble"]'],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "data-message-id",
      content: [".markdown", '[class*="markdown"]', ".content"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: ['[class*="user"]', '[class*="question"]'],
      assistant: ['[class*="assistant"]', '[class*="answer"]', '[class*="bot"]']
    },
    contentParts: [{ selector: ".markdown, .content", type: "text" }],
    roleMarkers: [
      { pattern: "user|human", flags: "i", role: "user" },
      { pattern: "assistant|bot", flags: "i", role: "assistant" }
    ],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: false,
    debounceMs: null
  },

  meta: {
    id: "meta",
    label: "Meta AI",
    status: "best-effort",
    enabled: true,
    hosts: ["meta.ai", "www.meta.ai"],
    selectors: {
      message: ['[data-testid="user-message"]', '[data-testid="assistant-message"]', '[class*="message"]'],
      role: [],
      roleAttribute: null,
      roleValues: {},
      id: [],
      idAttribute: "data-message-id",
      content: [".markdown", '[class*="markdown"]', ".prose"],
      exclude: [],
      title: ["h1"]
    },
    roleSelectors: {
      user: ['[data-testid="user-message"]'],
      assistant: ['[data-testid="assistant-message"]']
    },
    contentParts: [{ selector: ".markdown, .prose", type: "text" }],
    roleMarkers: [],
    streaming: ['button[aria-label*="Stop" i]'],
    roleFallback: "unknown",
    virtualized: false,
    debounceMs: null
  }
};