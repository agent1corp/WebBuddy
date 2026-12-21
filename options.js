/*
 * WebBuddy — options page.
 *
 * Working folders are chosen per conversation from the floating folder button
 * on the chat page. This page only edits sync behaviour and provider drivers.
 */

import { DEFAULT_DRIVERS, normalizeDriver, validateDriver } from "./lib/drivers.js";
import {
  clearDriverDefault,
  getDriverDefaults,
  getDrivers,
  getSettings,
  resetDriver,
  saveDriver,
  saveDriverDefault,
  saveSettings
} from "./lib/settings.js";

const els = {
  pill: document.getElementById("pill"),
  status: document.getElementById("status"),
  form: document.getElementById("settings-form"),
  debounce: document.getElementById("debounce"),
  skipStreaming: document.getElementById("skip-streaming"),
  markDeleted: document.getElementById("mark-deleted"),
  stableParts: document.getElementById("stable-parts"),
  resetSettings: document.getElementById("reset-settings"),
  settingsResult: document.getElementById("settings-result"),
  driverSelect: document.getElementById("driver-select"),
  driverJson: document.getElementById("driver-json"),
  saveDriver: document.getElementById("save-driver"),
  saveDefault: document.getElementById("save-default"),
  resetDriver: document.getElementById("reset-driver"),
  clearDefault: document.getElementById("clear-default"),
  testDriver: document.getElementById("test-driver"),
  driverDefault: document.getElementById("driver-default"),
  driverResult: document.getElementById("driver-result"),
  storageInfo: document.getElementById("storage-info"),
  dumpDom: document.getElementById("dump-dom"),
  folderList: document.getElementById("folder-list")
};

let settings = null;
let drivers = {};
let driverDefaults = {};
let selectedDriverId = "";

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/**
 * @param {HTMLElement} element
 * @param {string} message
 * @param {"ok"|"warn"|"err"|""} [tone]
 */
function setResult(element, message, tone = "") {
  element.textContent = message;
  element.dataset.tone = tone;
}

/**
 * @param {string} message
 * @param {"ok"|"warn"|"err"} tone
 */
function setPill(message, tone) {
  els.pill.textContent = message;
  els.pill.className = `pill ${tone}`;
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  const name = error?.name && error.name !== "Error" ? `${error.name}: ` : "";
  return `${name}${error?.message || String(error)}`;
}

/* ------------------------------------------------------------------ */
/* settings                                                            */
/* ------------------------------------------------------------------ */

function fillSettingsForm() {
  els.debounce.value = String(settings.debounceMs);
  els.skipStreaming.checked = settings.skipWhileStreaming;
  els.markDeleted.checked = settings.markMissingAsDeleted;
  els.stableParts.checked = settings.stableParts;
}

async function saveSettingsForm(event) {
  event.preventDefault();
  try {
    settings = await saveSettings({
      debounceMs: Number(els.debounce.value),
      skipWhileStreaming: els.skipStreaming.checked,
      markMissingAsDeleted: els.markDeleted.checked,
      stableParts: els.stableParts.checked
    });
    fillSettingsForm();
    setResult(els.settingsResult, "Settings saved. Open tabs pick them up immediately.", "ok");
  } catch (error) {
    setResult(els.settingsResult, `Save failed — ${messageOf(error)}`, "err");
  }
}

/* ------------------------------------------------------------------ */
/* drivers                                                             */
/* ------------------------------------------------------------------ */

/** The baseline a provider falls back to: saved default, else shipped default. */
function defaultDriverOf(id) {
  return driverDefaults[id] || DEFAULT_DRIVERS[id] || {};
}

function selectedDriverLabel() {
  return drivers[selectedDriverId]?.label || selectedDriverId || "this provider";
}

function populateDriverSelect() {
  els.driverSelect.replaceChildren();
  for (const [id, driver] of Object.entries(drivers)) {
    const notes = [];
    if (driverDefaults[id]) notes.push("custom default");
    if (driver.enabled === false) notes.push("disabled");
    const option = document.createElement("option");
    option.value = id;
    option.textContent = `${driver.label || id} (${id})${notes.length ? ` · ${notes.join(" · ")}` : ""}`;
    els.driverSelect.append(option);
  }
  if (!drivers[selectedDriverId]) selectedDriverId = Object.keys(drivers)[0] || "";
  els.driverSelect.value = selectedDriverId;
}

function renderDriverDefault() {
  const saved = driverDefaults[selectedDriverId];
  els.clearDefault.hidden = !saved;
  if (saved?.savedAt) {
    const when = new Date(saved.savedAt).toLocaleString();
    els.driverDefault.textContent = `default: saved in this profile on ${when} · Reset to default restores it`;
  } else {
    els.driverDefault.textContent = `default: the built-in ${selectedDriverLabel()} driver shipped with WebBuddy · Reset to default restores it`;
  }
}

function showDriver() {
  const driver = drivers[selectedDriverId];
  els.driverJson.value = driver ? JSON.stringify(driver, null, 2) : "";
  renderDriverDefault();
  setResult(els.driverResult, "", "");
}

async function reloadDrivers() {
  [drivers, driverDefaults] = await Promise.all([getDrivers(), getDriverDefaults()]);
  populateDriverSelect();
  showDriver();
}

function driverFromEditor() {
  const parsed = JSON.parse(els.driverJson.value);
  return normalizeDriver(parsed, defaultDriverOf(selectedDriverId));
}

/** Save the edited values as a live override for the selected provider. */
async function storeDriver() {
  try {
    const driver = driverFromEditor();
    const errors = validateDriver(driver);
    if (errors.length) {
      setResult(els.driverResult, `Invalid driver:\n· ${errors.join("\n· ")}`, "err");
      return;
    }
    await saveDriver(selectedDriverId, driver);
    await reloadDrivers();
    setResult(els.driverResult, "Driver saved. Open provider tabs reload their config automatically.", "ok");
  } catch (error) {
    setResult(els.driverResult, `Save failed — ${messageOf(error)}`, "err");
  }
}

/**
 * Promote the edited values to this provider's default. The saved default lives
 * in the profile, so "Reset to default" restores it later; the live override is
 * dropped so the two can never disagree.
 */
async function saveAsDefault() {
  const label = selectedDriverLabel();
  try {
    const driver = driverFromEditor();
    const errors = validateDriver(driver);
    if (errors.length) {
      setResult(els.driverResult, `Invalid driver:\n· ${errors.join("\n· ")}`, "err");
      return;
    }
    await saveDriverDefault(selectedDriverId, driver);
    await resetDriver(selectedDriverId);
    await reloadDrivers();
    setResult(
      els.driverResult,
      `Saved as the default for ${label}. Reset to default restores these values; Clear saved default returns to the built-in driver.`,
      "ok"
    );
  } catch (error) {
    setResult(els.driverResult, `Could not save the default — ${messageOf(error)}`, "err");
  }
}

/** Reset only the selected provider, to its saved or shipped default. */
async function restoreDriver() {
  const label = selectedDriverLabel();
  const saved = Boolean(driverDefaults[selectedDriverId]);
  try {
    await resetDriver(selectedDriverId);
    await reloadDrivers();
    setResult(
      els.driverResult,
      `Reset ${label} to its ${saved ? "saved default" : "built-in default"}. Other providers were not touched.`,
      "ok"
    );
  } catch (error) {
    setResult(els.driverResult, `Reset failed — ${messageOf(error)}`, "err");
  }
}

/** Forget the saved default for the selected provider. */
async function clearSavedDefault() {
  const label = selectedDriverLabel();
  try {
    await clearDriverDefault(selectedDriverId);
    await resetDriver(selectedDriverId);
    await reloadDrivers();
    setResult(els.driverResult, `Deleted the saved default for ${label}; the built-in driver is back.`, "ok");
  } catch (error) {
    setResult(els.driverResult, `Could not clear the default — ${messageOf(error)}`, "err");
  }
}

async function testDriverOnOpenTab() {
  let driver;
  try {
    driver = driverFromEditor();
  } catch (error) {
    setResult(els.driverResult, `Invalid JSON — ${messageOf(error)}`, "err");
    return;
  }

  const patterns = driver.hosts.map((host) => `*://${host}/*`);
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: patterns });
  } catch (error) {
    setResult(els.driverResult, `Cannot query tabs — ${messageOf(error)}`, "err");
    return;
  }

  if (!tabs.length) {
    setResult(els.driverResult, `No open tab for ${driver.hosts.join(", ")}. Open the site (logged in) and retry.`, "warn");
    return;
  }

  const tab = tabs.find((candidate) => candidate.active) || tabs[0];
  try {
    const result = await chrome.tabs.sendMessage(tab.id, {
      type: "WEBBUDDY_TEST_DRIVER",
      driver,
      settings
    });
    if (!result?.ok) {
      setResult(els.driverResult, `Extraction failed — ${result?.error || "no response"}`, "err");
      return;
    }

    const lines = [
      `${result.count} message(s) recognised on ${result.url}`,
      `selector used: ${result.diagnostics?.selector || "none"}`,
      `candidates: ${result.diagnostics?.candidates ?? 0} · skipped: ${result.diagnostics?.skipped ?? 0}`,
      ""
    ];
    for (const preview of result.preview || []) {
      lines.push(`[${preview.role}]${preview.rawId ? ` id=${preview.rawId}` : ""} ${preview.text.replace(/\s+/g, " ").slice(0, 140)}`);
    }
    const counts = Object.entries(result.diagnostics?.selectors || {});
    if (counts.length) {
      lines.push("", "selector match counts:");
      for (const [selector, count] of counts) lines.push(`  ${count} × ${selector}`);
    }

    const roleCounts = result.diagnostics?.roleSelectors;
    if (roleCounts) {
      lines.push("", "role selectors:");
      for (const role of ["user", "assistant"]) {
        for (const [selector, count] of Object.entries(roleCounts[role] || {})) {
          lines.push(`  ${count} × [${role}] ${selector}`);
        }
      }
    }
    setResult(els.driverResult, lines.join("\n"), result.count ? "ok" : "warn");
  } catch (error) {
    setResult(
      els.driverResult,
      `Cannot reach the content script (${messageOf(error)}). Reload the provider tab and try again.`,
      "err"
    );
  }
}

/* ------------------------------------------------------------------ */
/* local data                                                          */
/* ------------------------------------------------------------------ */

async function renderStorage() {
  const response = await chrome.runtime.sendMessage({ type: "WEBBUDDY_LIST" });
  const conversations = response?.conversations || [];
  els.storageInfo.textContent = `${conversations.length} conversation(s) with a working folder. Chat history lives only in those folders; settings and drivers stay in this browser profile.`;
  if (!conversations.length) {
    els.folderList.textContent = "";
  }
}

/**
 * Developer diagnostic: capture the live DOM of every open tab for the
 * selected provider into a downloadable JSON file. Read-only; nothing is
 * uploaded anywhere.
 */
async function dumpPageDom() {
  const driver = drivers[selectedDriverId];
  if (!driver) {
    setResult(els.folderList, "Select a provider first.", "warn");
    return;
  }

  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: driver.hosts.map((host) => `*://${host}/*`) });
  } catch (error) {
    setResult(els.folderList, `Cannot list tabs — ${messageOf(error)}`, "err");
    return;
  }

  if (!tabs.length) {
    setResult(els.folderList, `No open tab for ${driver.hosts.join(", ")}. Open the site and retry.`, "warn");
    return;
  }

  const pages = [];
  for (const tab of tabs) {
    try {
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => ({
          url: location.href,
          title: document.title,
          capturedAt: new Date().toISOString(),
          html: document.documentElement.outerHTML
        })
      });
      pages.push(injection?.result || { url: tab.url, error: "no result from page" });
    } catch (error) {
      pages.push({ url: tab.url, error: messageOf(error) });
    }
  }

  const blob = new Blob([JSON.stringify({ provider: selectedDriverId, pages }, null, 2)], { type: "application/json" });
  const objectUrl = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const filename = `WebBuddy-diagnostics/${selectedDriverId}-dom-${stamp}.json`;

  try {
    await chrome.downloads.download({ url: objectUrl, filename, saveAs: false });
    setResult(
      els.folderList,
      `Captured ${pages.length} page(s) → Downloads/${filename}\nAttach or open that file to inspect the DOM.`,
      "ok"
    );
  } catch (error) {
    setResult(els.folderList, `Download failed — ${messageOf(error)}`, "err");
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
  }
}

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  try {
    settings = await getSettings();
    [drivers, driverDefaults] = await Promise.all([getDrivers(), getDriverDefaults()]);
    fillSettingsForm();
    populateDriverSelect();
    showDriver();
    setPill("ready", "ok");
    els.status.textContent = "Chat history is saved directly into each chat's working folder.";
    await renderStorage();
  } catch (error) {
    setPill("error", "err");
    els.status.textContent = `Could not load configuration — ${messageOf(error)}`;
  }
}

els.form.addEventListener("submit", (event) => void saveSettingsForm(event));
els.resetSettings.addEventListener("click", async () => {
  settings = await getSettings();
  fillSettingsForm();
  setResult(els.settingsResult, "Reloaded from storage.", "ok");
});
els.driverSelect.addEventListener("change", () => {
  selectedDriverId = els.driverSelect.value;
  showDriver();
});
els.saveDriver.addEventListener("click", () => void storeDriver());
els.saveDefault.addEventListener("click", () => void saveAsDefault());
els.resetDriver.addEventListener("click", () => void restoreDriver());
els.clearDefault.addEventListener("click", () => void clearSavedDefault());
els.testDriver.addEventListener("click", () => void testDriverOnOpenTab());
els.dumpDom.addEventListener("click", () => void dumpPageDom());

void boot();
