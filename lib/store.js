/*
 * WebBuddy — conversation storage in chrome.storage.local.
 *
 * The archive on disk (when a folder is connected) is the durable copy; this
 * store keeps the working copy plus the index that powers the popup and the
 * "revisit this chat" lookup, and survives service worker restarts.
 */

const CONVERSATION_PREFIX = "webbuddy:conversation:";
const INDEX_KEY = "webbuddy:index";
const MAX_INDEX_ENTRIES = 500;

/*
 * The index is a read-modify-write document. Two tabs snapshotting different
 * conversations at the same moment would otherwise overwrite each other's
 * entries, so all index mutations go through one chain.
 */
let indexChain = Promise.resolve();

/**
 * @param {() => Promise<any>} task
 * @returns {Promise<any>}
 */
function withIndexLock(task) {
  const run = indexChain.then(task, task);
  indexChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/**
 * @param {string} id
 * @returns {string}
 */
function conversationStorageKey(id) {
  return CONVERSATION_PREFIX + id;
}

/**
 * @param {string} id
 * @returns {Promise<object|null>}
 */
export async function getConversation(id) {
  if (!id) return null;
  const key = conversationStorageKey(id);
  const data = await chrome.storage.local.get(key);
  return data[key] || null;
}

/**
 * Persist a conversation and refresh the index.
 * @param {object} conversation
 * @returns {Promise<object>}
 */
export async function saveConversation(conversation) {
  if (!conversation || !conversation.id) throw new Error("saveConversation requires a conversation id");
  const key = conversationStorageKey(conversation.id);
  await chrome.storage.local.set({ [key]: conversation });

  await withIndexLock(async () => {
    const index = await listConversations();
    const entry = {
      id: conversation.id,
      provider: conversation.provider,
      title: conversation.title || "Untitled conversation",
      url: conversation.url,
      canonicalUrl: conversation.canonicalUrl,
      filename: conversation.filename,
      messageCount: conversation.messages ? conversation.messages.length : 0,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt
    };
    const next = [entry, ...index.filter((item) => item.id !== conversation.id)].slice(0, MAX_INDEX_ENTRIES);
    await chrome.storage.local.set({ [INDEX_KEY]: next });
  });

  return conversation;
}

/**
 * @returns {Promise<Array<object>>} newest first
 */
export async function listConversations() {
  const data = await chrome.storage.local.get(INDEX_KEY);
  const index = data[INDEX_KEY];
  return Array.isArray(index) ? index.filter((item) => item && item.id) : [];
}

/**
 * @param {string} provider
 * @param {string} canonicalUrl
 * @returns {Promise<string|null>} conversation id
 */
export async function findConversationIdByUrl(provider, canonicalUrl) {
  const index = await listConversations();
  const hit = index.find((item) => item.provider === provider && item.canonicalUrl === canonicalUrl);
  return hit ? hit.id : null;
}

/**
 * @param {string} id
 */
export async function deleteConversation(id) {
  if (!id) return;
  await chrome.storage.local.remove(conversationStorageKey(id));
  await withIndexLock(async () => {
    const index = await listConversations();
    await chrome.storage.local.set({ [INDEX_KEY]: index.filter((item) => item.id !== id) });
  });
}

/**
 * @returns {Promise<{conversations: number, bytesUsed: number}>}
 */
export async function storageStats() {
  const [index, bytesUsed] = await Promise.all([
    listConversations(),
    typeof chrome.storage.local.getBytesInUse === "function"
      ? chrome.storage.local.getBytesInUse(null)
      : Promise.resolve(0)
  ]);
  return { conversations: index.length, bytesUsed };
}

/**
 * @returns {Promise<Array<object>>} every stored conversation, fully hydrated
 */
export async function getAllConversations() {
  const index = await listConversations();
  const conversations = [];
  for (const entry of index) {
    const conversation = await getConversation(entry.id);
    if (conversation) conversations.push(conversation);
  }
  return conversations;
}
