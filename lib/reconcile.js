/*
 * WebBuddy — message reconciliation (the CRUD core).
 *
 * The DOM is treated as the authoritative *rendered* state of a conversation.
 * We merge each observed snapshot against the previously stored messages and
 * emit an explicit diff, so edits/deletions/restorations are real operations
 * rather than "rewrite the whole array and hope".
 *
 * Matching order for every observed message:
 *   1. provider-native DOM id (data-message-id & friends)
 *   2. same slot: previous message at the same index with the same role
 *      -> this is how an edited message keeps its identity
 *   3. same role + same content hash (message moved position)
 *   4. deterministic content-derived id
 *   5. resurrection of a tombstoned message (same content)
 *
 * Pure module: no chrome.* APIs, unit-testable under Node.
 */

import { hashString } from "./naming.js";

export const MESSAGE_ROLES = Object.freeze(["user", "assistant"]);

/**
 * Deterministic id derived from role + content, suffixed by occurrence index
 * so duplicate identical messages ("yes", "yes") stay distinct and stable.
 *
 * @param {string} role
 * @param {string} contentHash
 * @param {number} occurrence
 * @returns {string}
 */
export function deriveMessageId(role, contentHash, occurrence = 0) {
  return `${role}-${contentHash}${occurrence > 0 ? `-${occurrence}` : ""}`;
}

/**
 * @param {string} text
 * @returns {string}
 */
export function normalizeMessageText(text) {
  return String(text ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Merge an observed DOM snapshot into the stored conversation.
 *
 * @param {object} input
 * @param {Array<object>} [input.previous] stored messages
 * @param {Array<object>} [input.tombstones] messages removed earlier
 * @param {Array<{role: string, text: string, rawId?: string}>} [input.incoming] DOM messages
 * @param {object} [input.options]
 * @param {boolean} [input.options.matchByIndex=true]
 * @param {boolean} [input.options.matchByContent=true]
 * @param {boolean} [input.options.markMissingAsDeleted=true]
 * @param {number} [input.options.maxTombstones=500]
 * @param {string} [input.now] ISO timestamp
 * @returns {{messages: Array<object>, tombstones: Array<object>, stats: object, changed: boolean}}
 */
export function reconcile({ previous = [], tombstones = [], incoming = [], options = {}, now } = {}) {
  const opts = {
    matchByIndex: true,
    matchByContent: true,
    markMissingAsDeleted: true,
    stableParts: true,
    maxTombstones: 500,
    ...options
  };
  const timestamp = now || new Date().toISOString();
  if (opts.markMissingAsDeleted === false) { return reconcileWindow({ previous: previous, tombstones: tombstones, incoming: incoming, options: opts, timestamp: timestamp }); }

  const prev = Array.isArray(previous) ? previous.filter(isUsableStoredMessage) : [];
  const tomb = Array.isArray(tombstones) ? tombstones.filter((item) => item && item.id) : [];
  const tombById = new Map(tomb.map((item) => [item.id, item]));

  const used = new Set();
  const byId = new Map();
  const bySlot = new Map();
  const byContent = new Map();

  for (const message of prev) {
    if (message.id) push(byId, message.id, message);
    if (message.role) {
      push(bySlot, slotKey(message.role, message.index), message);
      if (message.hash) push(byContent, contentKey(message.role, message.hash), message);
    }
  }

  const messages = [];
  const stats = { added: 0, updated: 0, unchanged: 0, deleted: 0, restored: 0, skipped: 0 };
  const occurrences = new Map();
  const emittedIds = new Set();

  for (let position = 0; position < incoming.length; position += 1) {
    const observed = incoming[position] || {};
    const role = String(observed.role || "").toLowerCase();
    if (!MESSAGE_ROLES.includes(role)) {
      stats.skipped += 1;
      continue;
    }
    const content = normalizeMessageText(observed.text);
    if (!content) {
      stats.skipped += 1;
      continue;
    }
    const observedParts = normalizeParts(observed.parts);

    const contentHash = hashString(content);
    const occurrenceKey = `${role}:${contentHash}`;
    const occurrence = occurrences.get(occurrenceKey) || 0;
    occurrences.set(occurrenceKey, occurrence + 1);

    const rawId = sanitizeRawId(observed.rawId);
    const derivedId = deriveMessageId(role, contentHash, occurrence);
    const slotIndex = Number.isInteger(observed.index) ? observed.index : position;

    let match = null;

    if (rawId) match = take(byId, rawId, used);

    // Unchanged messages match on content before slot matching, so an edit is
    // never confused with a neighbour after a deletion shifted the indices.
    if (!match && opts.matchByContent) match = take(byContent, contentKey(role, contentHash), used);

    if (!match && opts.matchByIndex) match = take(bySlot, slotKey(role, slotIndex), used);

    if (!match) match = take(byId, derivedId, used);

    if (match) {
      const nextParts = observedParts
        ? opts.stableParts
          ? mergeStableParts(match.parts, observedParts)
          : observedParts
        : null;
      const partsChanged = nextParts ? !sameParts(match.parts, nextParts) : false;
      const edited = match.content !== content || partsChanged;
      const id = uniqueId(match.id || derivedId, emittedIds);
      const message = {
        id,
        role,
        content,
        index: messages.length,
        hash: contentHash,
        createdAt: match.createdAt || timestamp,
        updatedAt: edited ? timestamp : match.updatedAt || timestamp
      };
      if (edited) message.editedAt = timestamp;
      if (rawId) message.domId = rawId;
      if (nextParts) message.parts = nextParts;
      else if (!edited && Array.isArray(match.parts)) message.parts = match.parts;
      if (edited) stats.updated += 1;
      else stats.unchanged += 1;
      messages.push(message);
      continue;
    }

    const restored = tombById.get(derivedId) || (rawId ? tombById.get(rawId) : null);
    const finalId = uniqueId(rawId || derivedId, emittedIds);
    const message = {
      id: finalId,
      role,
      content,
      index: messages.length,
      hash: contentHash,
      createdAt: (restored && restored.createdAt) || timestamp,
      updatedAt: timestamp
    };
    if (rawId) message.domId = rawId;
    if (observedParts) message.parts = observedParts;
    if (restored) {
      stats.restored += 1;
      tombById.delete(restored.id);
    } else {
      stats.added += 1;
    }
    messages.push(message);
  }

  let nextTombstones = [...tombById.values()];

  if (opts.markMissingAsDeleted) {
    for (const stale of prev) {
      if (used.has(stale.id)) continue;
      const already = nextTombstones.find((item) => item.id === stale.id);
      if (already) continue;
      nextTombstones.push({
        id: stale.id,
        role: stale.role,
        hash: stale.hash || hashString(stale.content || ""),
        createdAt: stale.createdAt || null,
        deletedAt: timestamp
      });
      stats.deleted += 1;
    }
  } else {
    // Nothing is deleted; keep previously seen messages that fell out of view
    // (virtualised lists) at the end of the conversation.
    for (const stale of prev) {
      if (used.has(stale.id)) continue;
      const id = uniqueId(stale.id, emittedIds);
      messages.push({ ...stale, id, index: messages.length });
      stats.unchanged += 1;
    }
  }

nextTombstones = dedupeTombstones(nextTombstones, opts.maxTombstones);

  const changed =
    stats.added + stats.updated + stats.deleted + stats.restored > 0 ||
    messages.length !== prev.length ||
    messages.some((message, index) => prev[index]?.id !== message.id);

  return { messages, tombstones: nextTombstones, stats, changed };
}

/**
 * Stable fingerprint of a conversation snapshot, used to avoid redundant writes.
 * @param {Array<object>} messages
 * @returns {string}
 */
function reconcileWindow(input) { 
let stats_del=0; const prev=(input.previous||[]).filter(isUsableStoredMessage).slice().sort((a,b)=>a.index-b.index); const opts=input.options||{}; const timestamp=input.timestamp; 
const tomb=(input.tombstones||[]).filter((t)=>t&&t.id); const tombById=new Map(tomb.map((t)=>[t.id,t])); 
const observed=[]; (input.incoming||[]).forEach((o)=>{const role=String(o.role||'').toLowerCase(); const content=normalizeMessageText(o.text); if(!MESSAGE_ROLES.includes(role)||!content)return; observed.push({role,content,hash:hashString(content),parts:normalizeParts(o.parts),rawId:sanitizeRawId(o.rawId)});}); 
const matchObs=observed.map(()=>-1); const usedPrev=new Set(); 
for(let i=0;i<observed.length;i++){if(!observed[i].rawId)continue; for(let j=0;j<prev.length;j++){if(usedPrev.has(j))continue; if(prev[j].domId===observed[i].rawId){matchObs[i]=j;usedPrev.add(j);break;}}} 
for(let i=0;i<observed.length;i++){if(matchObs[i]!==-1)continue;for(let j=0;j<prev.length;j++){if(usedPrev.has(j))continue;if(prev[j].role===observed[i].role&&prev[j].hash===observed[i].hash){matchObs[i]=j;usedPrev.add(j);break;}}} 
const offs=[];for(let i=0;i<observed.length;i++){if(matchObs[i]!==-1)offs.push(prev[matchObs[i]].index-i);}offs.sort((a,b)=>a-b);const offset=offs.length?offs[Math.floor(offs.length/2)]:null; 
const editPrev=new Set();if(offset!==null){for(let i=0;i<observed.length;i++){if(matchObs[i]!==-1)continue;const pos=i+offset;for(let j=0;j<prev.length;j++){if(usedPrev.has(j))continue;if(prev[j].index===pos&&prev[j].role===observed[i].role){matchObs[i]=j;usedPrev.add(j);editPrev.add(j);break;}}}} 
const anchorAbs=[];for(let i=0;i<observed.length;i++){if(matchObs[i]!==-1)anchorAbs.push(prev[matchObs[i]].index);}const aMin=anchorAbs.length?Math.min(...anchorAbs):null;const aMax=anchorAbs.length?Math.max(...anchorAbs):null; 
const entries=[];const pmap=new Map();for(let i=0;i<observed.length;i++){if(matchObs[i]!==-1)pmap.set(matchObs[i],i);} 
for(let j=0;j<prev.length;j++){const p=prev[j];if(usedPrev.has(j)){const o=observed[pmap.get(j)];const edited=p.content!==o.content;const parts=o.parts?(opts.stableParts?mergeStableParts(p.parts,o.parts):o.parts):p.parts;const m=Object.assign({},p,{content:o.content,hash:o.hash,updatedAt:edited?timestamp:(p.updatedAt||timestamp)});if(edited)m.editedAt=timestamp;if(parts)m.parts=parts;if(o.rawId)m.domId=o.rawId;entries.push({pos:p.index,message:m,kind:edited?'u':'k'});}else if(aMin!==null&&p.index>aMin&&p.index<aMax){const already=tombById.has(p.id);if(!already){tombById.set(p.id,{id:p.id,role:p.role,hash:p.hash||hashString(p.content||''),createdAt:p.createdAt||null,deletedAt:timestamp});stats_del++;}}else{entries.push({pos:p.index,message:Object.assign({},p),kind:'k'});}} 
for(let i=0;i<observed.length;i++){if(matchObs[i]!==-1)continue;const o=observed[i];const key=offset!==null?i+offset+0.5:prev.length+i+0.5;const did=deriveMessageId(o.role,o.hash);const restored=tombById.get(did);const id=restored?restored.id:did;if(restored)tombById.delete(restored.id);const m={id,role:o.role,content:o.content,hash:o.hash,createdAt:(restored&&restored.createdAt)||timestamp,updatedAt:timestamp};if(o.rawId)m.domId=o.rawId;if(o.parts)m.parts=o.parts;entries.push({pos:key,message:m,kind:restored?'r':'a'});} 
entries.sort((a,b)=>a.pos-b.pos);const messages=[];const seen=new Set();const stats={added:0,updated:0,unchanged:0,deleted:stats_del,restored:0,skipped:0};for(const e of entries){e.message.id=uniqueId(e.message.id,seen);e.message.index=messages.length;messages.push(e.message);if(e.kind==='a')stats.added++;else if(e.kind==='u')stats.updated++;else if(e.kind==='r')stats.restored++;else stats.unchanged++;} 
let nextTomb=Array.from(tombById.values());nextTomb=dedupeTombstones(nextTomb,opts.maxTombstones);const changed=stats.added+stats.updated+stats.deleted+stats.restored>0||messages.length!==prev.length||messages.some((m,i)=>prev[i]&&prev[i].id!==m.id);return{messages,tombstones:nextTomb,stats,changed};} 


export function snapshotSignature(messages) {
  if (!Array.isArray(messages)) return "";
  let hash = 0;
  for (const message of messages) {
    const partsKey = Array.isArray(message.parts) ? message.parts.map((p) => p.type + String.fromCharCode(0) + p.text).join(String.fromCharCode(1)) : "";
    const part = `{message.role}|{message.id}|{message.content ?? ""}|{partsKey}`;
    for (let i = 0; i < part.length; i += 1) {
      hash = (Math.imul(hash, 31) + part.charCodeAt(i)) | 0;
    }
  }
  return `${messages.length}:${(hash >>> 0).toString(16)}`;
}

/**
 * Normalise structured content parts (text / thinking / tool / tool_result).
 * @param {unknown} parts
 * @returns {Array<{type: string, text: string}>|null}
 */
function normalizeParts(parts) {
  if (!Array.isArray(parts)) return null;
  const allowed = new Set(["text", "thinking", "tool", "tool_result"]);
  const out = [];
  for (const part of parts) {
    if (!part || typeof part.text !== "string") continue;
    const text = normalizeMessageText(part.text);
    if (!text) continue;
    out.push({ type: allowed.has(part.type) ? part.type : "text", text });
  }
  return out.length ? out : null;
}

/**
 * Union of a turn structured parts so collapsing a disclosure or scrolling a
 * virtualised turn out of the viewport never drops previously captured
 * thinking/tool blocks. Non-text parts are preserved (previous order first, new
 * ones appended); text parts always reflect the current rendered answer.
 *
 * @param {Array<{type: string, text: string}>|undefined} previous
 * @param {Array<{type: string, text: string}>} observed
 * @returns {Array<{type: string, text: string}>}
 */
function mergeStableParts(previous, observed) {
  if (!Array.isArray(previous) || !previous.length) return observed;
  const key = (part) => `${part.type}` + String.fromCharCode(0) + `${part.text}`;
  const merged = [];
  const seen = new Set();
  for (const part of previous) {
    if (part.type === "text") continue;
    const k = key(part);
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push(part);
  }
  for (const part of observed) {
    if (part.type === "text") continue;
    const k = key(part);
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push(part);
  }
  for (const part of observed) {
    if (part.type === "text") merged.push(part);
  }
  return merged;
}

/**
 * @param {unknown} left
 * @param {unknown} right
 * @returns {boolean}
 */
function sameParts(left, right) {
  if (!Array.isArray(left) && !Array.isArray(right)) return true;
  if (!Array.isArray(left) || !Array.isArray(right)) return false;
  if (left.length !== right.length) return false;
  return left.every((part, index) => part.type === right[index].type && part.text === right[index].text);
}

/**
 * @param {object} message
 * @returns {boolean}
 */
function isUsableStoredMessage(message) {
  return !!message && typeof message.id === "string" && typeof message.role === "string";
}

/**
 * @param {string} role
 * @param {number} index
 * @returns {string}
 */
function slotKey(role, index) {
  return `${role}:${index}`;
}

/**
 * @param {string} role
 * @param {string} hash
 * @returns {string}
 */
function contentKey(role, hash) {
  return `${role}:${hash}`;
}

/**
 * @param {Map<string, Array<object>>} map
 * @param {string} key
 * @param {object} value
 */
function push(map, key, value) {
  const bucket = map.get(key);
  if (bucket) bucket.push(value);
  else map.set(key, [value]);
}

/**
 * Take the first unused message from a bucket.
 * @param {Map<string, Array<object>>} map
 * @param {string} key
 * @param {Set<string>} used
 * @returns {object|null}
 */
function take(map, key, used) {
  const bucket = map.get(key);
  if (!bucket) return null;
  while (bucket.length) {
    const candidate = bucket.shift();
    if (!used.has(candidate.id)) {
      used.add(candidate.id);
      return candidate;
    }
  }
  return null;
}

/**
 * @param {string} id
 * @param {Set<string>} emitted
 * @returns {string}
 */
function uniqueId(id, emitted) {
  let candidate = String(id || "message");
  let suffix = 1;
  while (emitted.has(candidate)) {
    candidate = `${id}-${suffix}`;
    suffix += 1;
  }
  emitted.add(candidate);
  return candidate;
}

/**
 * @param {string} rawId
 * @returns {string}
 */
function sanitizeRawId(rawId) {
  if (rawId == null) return "";
  const value = String(rawId).trim().slice(0, 160);
  return /^[A-Za-z0-9._:-]+$/.test(value) ? value : "";
}

/**
 * @param {Array<object>} tombstones
 * @param {number} limit
 * @returns {Array<object>}
 */
function dedupeTombstones(tombstones, limit) {
  const byId = new Map();
  for (const item of tombstones) byId.set(item.id, item);
  const ordered = [...byId.values()].sort((a, b) => String(b.deletedAt || "").localeCompare(String(a.deletedAt || "")));
  const max = Number.isFinite(limit) ? Math.max(0, limit) : 500;
  return max > 0 ? ordered.slice(0, max) : [];
}
