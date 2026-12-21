/*
 * WebBuddy — working-folder picker.
 *
 * Opened from the floating folder button on a chat page. This extension page
 * has the user gesture needed for showDirectoryPicker(), and it shares
 * IndexedDB with the service worker, so the chosen directory handle is stored
 * here for that conversation.
 */

import { canonicalizeUrl, conversationKey, historyFileName } from "./lib/naming.js";
import * as archive from "./lib/archive.js";

const els = {
  conversation: document.getElementById("conversation"),
  folderName: document.getElementById("folder-name"),
  folderPermission: document.getElementById("folder-permission"),
  folderFile: document.getElementById("folder-file"),
  chooseFolder: document.getElementById("choose-folder"),
  reauthorise: document.getElementById("reauthorise"),
  removeFolder: document.getElementById("remove-folder"),
  close: document.getElementById("close"),
  result: document.getElementById("result")
};

const params = new URLSearchParams(location.search);
const provider = String(params.get("provider") || "").trim();
const providerLabel = String(params.get("providerLabel") || provider);
const rawUrl = String(params.get("url") || "");
const canonicalUrl = canonicalizeUrl(rawUrl);
const conversationId = provider && canonicalUrl ? conversationKey(provider, canonicalUrl) : "";
const filename = provider && canonicalUrl ? historyFileName(provider, canonicalUrl) : "";
const title = String(params.get("title") || "");

/** @type {object|null} */
let record = null;

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  const name = error?.name && error.name !== "Error" ? `${error.name}: ` : "";
  return `${name}${error?.message || String(error)}`;
}

/**
 * @param {string} message
 * @param {"ok"|"warn"|"err"|""} [tone]
 */
function setResult(message, tone = "") {
  els.result.textContent = message;
  els.result.dataset.tone = tone;
}

/**
 * Notify open chat tabs that the working folder changed.
 */
async function announceChange() {
  try {
    await chrome.storage.local.set({ "webbuddy:workspaceVersion": Date.now() });
  } catch {
    /* the content script also re-checks on a URL change */
  }
}

async function render() {
  const info = await archive.getWorkspaceInfo(conversationId);
  record = await archive.getWorkspaceRecord(conversationId);

  els.folderName.textContent = info.selected ? info.folder : "not selected";
  els.folderPermission.textContent = info.selected ? info.permission : "none";
  els.folderFile.textContent = filename || "—";

  const selected = Boolean(info.selected);
  els.reauthorise.disabled = !selected;
  els.removeFolder.disabled = !selected;

  els.conversation.textContent = `${providerLabel} · ${title || canonicalUrl || "this conversation"}`;
  els.conversation.title = rawUrl;
}

async function chooseFolder() {
  if (typeof window.showDirectoryPicker !== "function") {
    setResult("This Chrome build does not expose the File System Access API.", "err");
    return;
  }
  try {
    // Must happen before any await to keep the user gesture.
    const handle = await window.showDirectoryPicker({
      id: "webbuddy-working-folder",
      mode: "readwrite",
      startIn: "documents"
    });

    await archive.setWorkspace(conversationId, handle, {
      provider,
      providerLabel,
      url: rawUrl,
      canonicalUrl,
      title,
      filename
    });

    const permission = (await archive.getWorkspaceInfo(conversationId)).permission;
    if (permission !== "granted") {
      setResult("Folder saved, but write permission was not granted.", "warn");
      await render();
      return;
    }

    const probe = await archive.writeProbe(conversationId);
    setResult(`Connected "${probe.folder}". History will be saved as ${filename}.`, "ok");
    await render();
    await announceChange();
  } catch (error) {
    if (error?.name === "AbortError") return;
    setResult(`Could not connect the folder — ${messageOf(error)}`, "err");
  }
}

async function reauthorise() {
  if (!record?.handle) {
    setResult("Choose a folder first.", "warn");
    return;
  }
  try {
    // Must happen before any await to keep the user gesture.
    const permission = await record.handle.requestPermission({ mode: "readwrite" });
    setResult(
      permission === "granted" ? "Write permission granted." : `Permission is still "${permission}".`,
      permission === "granted" ? "ok" : "warn"
    );
    await render();
    await announceChange();
  } catch (error) {
    setResult(`Re-authorise failed — ${messageOf(error)}`, "err");
  }
}

async function removeFolder() {
  if (!record) return;
  if (
    !confirm(
      "Forget this chat's working folder?\n\nThe .history JSON file already on disk stays untouched; WebBuddy stops capturing this conversation."
    )
  ) {
    return;
  }
  try {
    await archive.removeWorkspace(conversationId);
    setResult("Working folder removed. The history file on disk was kept.", "warn");
    await render();
    await announceChange();
  } catch (error) {
    setResult(`Could not remove the folder — ${messageOf(error)}`, "err");
  }
}

async function boot() {
  if (!conversationId || !filename) {
    els.conversation.textContent = "This page is missing a valid chat URL. Close it and click the folder button on the chat page again.";
    els.chooseFolder.disabled = true;
    return;
  }
  document.title = `WebBuddy — ${providerLabel} working folder`;
  try {
    await render();
  } catch (error) {
    setResult(`Could not read this chat's working folder — ${messageOf(error)}`, "err");
  }
}

els.chooseFolder.addEventListener("click", () => void chooseFolder());
els.reauthorise.addEventListener("click", () => void reauthorise());
els.removeFolder.addEventListener("click", () => void removeFolder());
els.close.addEventListener("click", () => window.close());

void boot();
