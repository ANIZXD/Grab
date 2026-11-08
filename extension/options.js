const COOKIE_CHOICES = new Set(["none", "edge", "chrome"]);

const els = {
  checkBtn: document.getElementById("checkBtn"),
  setupCheckBtn: document.getElementById("setupCheckBtn"),
  saveBtn: document.getElementById("saveBtn"),
  cookiesSelect: document.getElementById("cookiesSelect"),
  folderInput: document.getElementById("folderInput"),
  folderMessage: document.getElementById("folderMessage"),
  saveFolderBtn: document.getElementById("saveFolderBtn"),
  defaultFolderBtn: document.getElementById("defaultFolderBtn"),
  openFolderBtn: document.getElementById("openFolderBtn"),
  helperPill: document.getElementById("helperPill"),
  helperPillText: document.getElementById("helperPillText"),
  helperStatus: document.getElementById("helperStatus"),
  helperCopy: document.getElementById("helperCopy"),
  helperVersion: document.getElementById("helperVersion"),
  ytdlpVersion: document.getElementById("ytdlpVersion"),
  ffmpegVersion: document.getElementById("ffmpegVersion"),
  toast: document.getElementById("toast"),
};

let checking = false;
let folderDirty = false;
let savedFolder = "";
let toastTimer = null;
let healthTimer = null;

async function sendMessage(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response) {
    throw new Error("The extension background worker did not answer.");
  }
  return response;
}

function showToast(text, level = "", duration = 3600) {
  if (!text) return;
  clearTimeout(toastTimer);
  els.toast.textContent = text;
  els.toast.dataset.level = level;
  els.toast.hidden = false;
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, duration);
}

function setHelperPill(state, label) {
  els.helperPill.dataset.state = state;
  els.helperPillText.textContent = label;
}

function setVersions(health) {
  els.helperVersion.textContent = health?.version || "—";
  els.ytdlpVersion.textContent = health?.ytDlp?.version || "—";
  els.ffmpegVersion.textContent = health?.ffmpeg?.version || "—";
}

function setOpenFolderEnabled(enabled) {
  els.openFolderBtn.disabled = !enabled;
}

function setFolderMessage(text, level = "") {
  els.folderMessage.textContent = text;
  els.folderMessage.dataset.level = level;
}

function showFolder(dir) {
  savedFolder = dir || "";
  if (!folderDirty) els.folderInput.value = savedFolder;
}

function showOffline() {
  setHelperPill("warn", "Offline");
  els.helperStatus.textContent = "Helper is offline";
  els.helperCopy.textContent =
    "Start start-helper.cmd from the Grab folder. The extension cannot run yt-dlp by itself.";
  setVersions(null);
  setOpenFolderEnabled(false);
  setFolderMessage("Start the helper to read or change the save folder.", "warn");
}

function showHealth(health) {
  setVersions(health);

  if (!health) {
    showOffline();
    return;
  }

  showFolder(health.downloadDir);
  setOpenFolderEnabled(true);

  if (!health.ok) {
    const missing = [];
    if (!health.ytDlp?.ok) missing.push("yt-dlp");
    if (!health.ffmpeg?.ok) missing.push("FFmpeg");
    setHelperPill("warn", "Tools missing");
    els.helperStatus.textContent = "Helper is running, tools are missing";
    els.helperCopy.textContent = `Install ${missing.join(" and ") || "yt-dlp and FFmpeg"}, then restart the helper window.`;
    return;
  }

  setHelperPill("ready", "Ready");
  els.helperStatus.textContent = "Helper is ready";
  els.helperCopy.textContent = "Downloads go through localhost and are saved in the folder below.";
  if (!folderDirty) setFolderMessage("New downloads save to this folder.");
}

async function checkHealth({ announce = false } = {}) {
  if (checking) return false;
  checking = true;
  els.checkBtn.disabled = true;
  els.setupCheckBtn.disabled = true;
  els.checkBtn.textContent = "Checking…";

  try {
    const response = await sendMessage({ type: "grab:health" });
    if (!response.ok) throw new Error(response.error || "The helper did not answer.");
    showHealth(response.health);
    if (announce) {
      showToast(
        response.health?.ok ? "Helper is ready." : "Helper is running, but a tool is missing.",
        response.health?.ok ? "ok" : "warn"
      );
    }
    return true;
  } catch {
    showOffline();
    if (announce) showToast("Helper is offline. Start start-helper.cmd, then check again.", "warn");
    return false;
  } finally {
    checking = false;
    els.checkBtn.disabled = false;
    els.setupCheckBtn.disabled = false;
    els.checkBtn.textContent = "Check helper";
  }
}

async function loadSettings() {
  const stored = await chrome.storage.local.get({ cookiesBrowser: "none" });
  const value = COOKIE_CHOICES.has(stored.cookiesBrowser) ? stored.cookiesBrowser : "none";
  els.cookiesSelect.value = value;
}

async function saveSettings() {
  const value = COOKIE_CHOICES.has(els.cookiesSelect.value)
    ? els.cookiesSelect.value
    : "none";

  els.saveBtn.disabled = true;
  els.saveBtn.textContent = "Saving…";

  try {
    await chrome.storage.local.set({ cookiesBrowser: value });
    els.cookiesSelect.value = value;
    showToast("Saved. New downloads will use this setting.", "ok");
  } catch (error) {
    showToast(String(error?.message || error), "warn");
  } finally {
    els.saveBtn.disabled = false;
    els.saveBtn.textContent = "Save changes";
  }
}

function setFolderBusy(busy) {
  els.saveFolderBtn.disabled = busy;
  els.defaultFolderBtn.disabled = busy;
  els.saveFolderBtn.textContent = busy ? "Saving…" : "Save folder";
}

async function saveFolder({ reset = false } = {}) {
  const value = reset ? "" : els.folderInput.value.trim();
  if (!reset && !value) {
    setFolderMessage("Type a folder path, or use the default folder.", "warn");
    els.folderInput.focus();
    return;
  }

  setFolderBusy(true);
  setFolderMessage("Checking the folder…");

  try {
    const response = await sendMessage({ type: "grab:set-folder", downloadDir: value });
    if (!response.ok) throw new Error(response.error || "Could not save the folder.");

    savedFolder = response.downloadDir;
    folderDirty = false;
    els.folderInput.value = savedFolder;
    setOpenFolderEnabled(true);
    setFolderMessage(`Saved. New downloads go to ${savedFolder}.`, "ok");
    showToast(reset ? "Default folder restored." : "Save folder updated.", "ok");
  } catch (error) {
    const message = String(error?.message || error);
    setFolderMessage(message, "warn");
    showToast(message, "warn");
  } finally {
    setFolderBusy(false);
  }
}

async function openFolder() {
  els.openFolderBtn.disabled = true;
  try {
    const response = await sendMessage({ type: "grab:open-folder" });
    if (!response.ok) throw new Error(response.error || "Could not open the folder.");
    showToast(`Opened ${response.downloadDir}`, "ok");
  } catch (error) {
    showToast(String(error?.message || error), "warn");
  } finally {
    setOpenFolderEnabled(true);
  }
}

function bindEvents() {
  els.checkBtn.addEventListener("click", () => checkHealth({ announce: true }));
  els.setupCheckBtn.addEventListener("click", () => checkHealth({ announce: true }));
  els.saveBtn.addEventListener("click", saveSettings);
  els.saveFolderBtn.addEventListener("click", () => saveFolder());
  els.defaultFolderBtn.addEventListener("click", () => saveFolder({ reset: true }));
  els.openFolderBtn.addEventListener("click", openFolder);

  els.folderInput.addEventListener("input", () => {
    folderDirty = true;
    setFolderMessage("Unsaved folder change. Press Save folder.", "");
  });

  els.folderInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      saveFolder();
    }
  });

  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      saveSettings();
      if (folderDirty) saveFolder();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkHealth();
  });

  window.addEventListener("pagehide", () => {
    clearInterval(healthTimer);
  });
}

async function init() {
  bindEvents();
  await loadSettings();
  await checkHealth();
  healthTimer = setInterval(() => checkHealth(), 10000);
}

init();
