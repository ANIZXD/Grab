const DEFAULT_HINT = "Links download now. Titles search YouTube, then you pick a result.";
const FORMATS = new Set(["video", "audio"]);
const QUALITIES = new Set(["best", "1080", "720", "480"]);

const els = {
  healthPill: document.getElementById("healthPill"),
  healthText: document.getElementById("healthText"),
  offlineBanner: document.getElementById("offlineBanner"),
  offlineTitle: document.getElementById("offlineTitle"),
  offlineCopy: document.getElementById("offlineCopy"),
  retryHealthBtn: document.getElementById("retryHealthBtn"),
  input: document.getElementById("input"),
  inputMessage: document.getElementById("inputMessage"),
  pasteBtn: document.getElementById("pasteBtn"),
  downloadBtn: document.getElementById("downloadBtn"),
  folderBtn: document.getElementById("folderBtn"),
  refreshBtn: document.getElementById("refreshBtn"),
  optionsBtn: document.getElementById("optionsBtn"),
  formatGroup: document.getElementById("formatGroup"),
  qualitySelect: document.getElementById("qualitySelect"),
  searchSection: document.getElementById("searchSection"),
  searchList: document.getElementById("searchList"),
  searchQuery: document.getElementById("searchQuery"),
  searchCloseBtn: document.getElementById("searchCloseBtn"),
  jobList: document.getElementById("jobList"),
  queueCount: document.getElementById("queueCount"),
  toast: document.getElementById("toast"),
};

const jobNodes = new Map();
let health = null;
let submitting = false;
let format = "video";
let quality = "best";
let searchToken = 0;
let lastJobs = [];
let pollTimer = null;
let healthTimer = null;
let messageTimer = null;
let toastTimer = null;

async function sendMessage(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response) {
    throw new Error("Grab's background worker did not answer. Reload the extension and try again.");
  }
  return response;
}

function setHealthState(state, label, title = "") {
  els.healthPill.dataset.state = state;
  els.healthText.textContent = label;
  els.healthPill.title = title;
}

function showOffline(title, copy) {
  els.offlineTitle.textContent = title;
  els.offlineCopy.textContent = copy;
  els.offlineBanner.hidden = false;
}

function hideOffline() {
  els.offlineBanner.hidden = true;
}

function applyHealth(data) {
  health = data;

  if (!data) {
    setHealthState("warn", "Offline", "The local Grab helper is not reachable.");
    showOffline(
      "Helper is offline",
      "Double-click start-helper.cmd in the Grab folder, then press Retry."
    );
    return;
  }

  if (!data.ok) {
    const missing = [];
    if (!data.ytDlp?.ok) missing.push("yt-dlp");
    if (!data.ffmpeg?.ok) missing.push("FFmpeg");
    setHealthState("warn", "Tools missing", `Missing: ${missing.join(", ") || "unknown tools"}`);
    showOffline(
      "A tool is missing",
      `Grab needs ${missing.join(" and ") || "yt-dlp and FFmpeg"}. Install them, then restart the helper.`
    );
    return;
  }

  const queueText = data.queue ? `${data.queue} active` : "idle";
  setHealthState(
    "ready",
    "Ready",
    `${data.ytDlp?.version || "yt-dlp"} · ${data.ffmpeg?.version || "FFmpeg"} · ${queueText}`
  );
  hideOffline();
  els.folderBtn.title = `Open ${data.downloadDir || "the download folder"}`;
}

async function checkHealth({ quiet = false } = {}) {
  if (!quiet) setHealthState("busy", "Checking");

  try {
    const response = await sendMessage({ type: "grab:health" });
    if (!response.ok) throw new Error(response.error || "The helper did not answer.");
    applyHealth(response.health);
    return true;
  } catch {
    applyHealth(null);
    return false;
  }
}

function setInputMessage(text, level = "", resetAfter = 0) {
  clearTimeout(messageTimer);
  els.inputMessage.textContent = text || DEFAULT_HINT;
  els.inputMessage.dataset.level = level;

  if (resetAfter > 0) {
    messageTimer = setTimeout(() => {
      els.inputMessage.textContent = DEFAULT_HINT;
      els.inputMessage.dataset.level = "";
    }, resetAfter);
  }
}

function showToast(text, level = "", duration = 3500) {
  if (!text) return;
  clearTimeout(toastTimer);
  els.toast.textContent = text;
  els.toast.dataset.level = level;
  els.toast.hidden = false;
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, duration);
}

function basename(filePath) {
  return String(filePath || "").split(/[\\/]/).filter(Boolean).pop() || "";
}

function formatBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return "";

  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = bytes;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }

  const decimals = index === 0 ? 0 : size >= 100 ? 0 : 1;
  return `${size.toFixed(decimals)} ${units[index]}`;
}

function sizeText(job) {
  const downloaded = Number(job.downloadedBytes) || 0;
  const total = Number(job.totalBytes) || 0;

  if (job.status === "done") {
    return formatBytes(job.size) || formatBytes(total);
  }

  if (total > 0) {
    return `${formatBytes(downloaded)} of ${formatBytes(total)}`;
  }

  if (downloaded > 0) {
    return `${formatBytes(downloaded)} downloaded`;
  }

  return "";
}

function prettyLabel(job) {
  const raw = String(job?.label || "").trim();
  if (!raw) return "Untitled download";
  if (job?.kind === "search") return raw.replace(/^YouTube search:\s*/i, "");
  return raw.replace(/^https?:\/\/(?:www\.)?/i, "");
}

function jobDetail(job) {
  if (job.action === "pause") return "Pausing and keeping the partial file…";
  if (job.action === "cancel") return "Stopping the download…";

  if (job.status === "running") {
    const cleanMetric = (value) => {
      const text = String(value || "").trim();
      return /^(?:NA|N\/A|unknown)$/i.test(text) ? "" : text;
    };

    const pieces = [];
    const size = sizeText(job);
    const speed = cleanMetric(job.speed);
    const eta = cleanMetric(job.eta);
    if (size) pieces.push(size);
    if (speed) pieces.push(speed);
    if (eta) pieces.push(`${eta} left`);
    return pieces.join(" · ") || "Opening the media stream…";
  }

  if (job.status === "paused") {
    const size = sizeText(job);
    return size
      ? `${size} so far. Resume to continue.`
      : "Resume to continue where it stopped.";
  }

  if (job.status === "done") {
    const size = sizeText(job);
    const name = basename(job.file) || "Saved to the Grab folder";
    return size ? `${size} · ${name}` : name;
  }

  if (job.status === "cancelled") {
    return "Cancelled before finishing.";
  }

  if (job.status === "error") {
    return job.error || "yt-dlp could not finish this download.";
  }

  return "Waiting for a download slot";
}

function percentText(job) {
  if (job.status === "done") return "100%";
  if (
    job.status === "error" ||
    job.status === "cancelled" ||
    job.status === "queued" ||
    !Number.isFinite(Number(job.percent))
  ) {
    return "—";
  }
  return `${Math.max(0, Math.min(100, Math.round(Number(job.percent))))}%`;
}

function statusText(job) {
  if (job.action === "pause") return "Pausing";
  if (job.action === "cancel") return "Cancelling";

  return {
    queued: "Queued",
    running: "Downloading",
    paused: "Paused",
    done: "Saved",
    error: "Failed",
    cancelled: "Cancelled",
  }[job.status] || "Working";
}

function formatChip(job) {
  return job.format === "audio" ? "MP3" : "MP4";
}

function qualityLabel(job) {
  if (job.format === "audio") return "MP3 audio";
  return job.quality === "best" ? "Best available MP4" : `${job.quality}p MP4`;
}

function createJobNode() {
  const card = document.createElement("article");
  card.className = "job-card";

  const top = document.createElement("div");
  top.className = "job-top";

  const kind = document.createElement("span");
  kind.className = "job-kind";

  const label = document.createElement("p");
  label.className = "job-label";

  const percent = document.createElement("span");
  percent.className = "job-percent";

  top.append(kind, label, percent);

  const track = document.createElement("div");
  track.className = "job-track";
  const bar = document.createElement("span");
  bar.className = "job-bar";
  track.append(bar);

  const meta = document.createElement("div");
  meta.className = "job-meta";
  const state = document.createElement("span");
  state.className = "job-state";
  const detail = document.createElement("span");
  detail.className = "job-detail";
  meta.append(state, detail);

  const actions = document.createElement("div");
  actions.className = "job-actions";
  actions.hidden = true;

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "job-action";
  toggle.dataset.action = "pause";
  toggle.textContent = "Pause";

  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "job-action";
  cancel.dataset.action = "cancel";
  cancel.textContent = "Cancel";

  toggle.addEventListener("click", () => {
    if (card.dataset.jobId && toggle.dataset.action) {
      runJobAction(card.dataset.jobId, toggle.dataset.action, toggle);
    }
  });

  cancel.addEventListener("click", () => {
    if (card.dataset.jobId) runJobAction(card.dataset.jobId, "cancel", cancel);
  });

  actions.append(toggle, cancel);
  card.append(top, track, meta, actions);
  card.refs = { kind, label, percent, bar, state, detail, actions, toggle, cancel };
  return card;
}

function updateJobNode(card, job) {
  const { kind, label, percent, bar, state, detail, actions, toggle, cancel } = card.refs;
  const name = prettyLabel(job);
  const detailText = jobDetail(job);
  const busy = Boolean(job.action);
  const canResume = job.status === "paused" && !busy;
  const canPause = job.status === "running" && !busy;
  const canCancel =
    !busy && (job.status === "queued" || job.status === "running" || job.status === "paused");

  card.dataset.status = job.status;
  card.dataset.jobId = job.id;
  kind.textContent = formatChip(job);
  label.textContent = name;
  label.title = `${job.label || name} · ${qualityLabel(job)}`;
  percent.textContent = percentText(job);
  state.textContent = statusText(job);
  detail.textContent = detailText;
  detail.title = detailText;

  toggle.hidden = !(canPause || canResume);
  toggle.disabled = busy;
  toggle.dataset.action = canResume ? "resume" : "pause";
  toggle.textContent = canResume ? "Resume" : "Pause";
  cancel.hidden = !canCancel;
  cancel.disabled = busy;
  actions.hidden = toggle.hidden && cancel.hidden;

  const width = job.status === "done"
    ? 100
    : Math.max(0, Math.min(100, Number(job.percent) || 0));
  bar.style.width = `${width}%`;
}

function clearJobList() {
  for (const node of jobNodes.values()) node.remove();
  jobNodes.clear();
}

function renderEmpty(text) {
  clearJobList();
  const empty = document.createElement("p");
  empty.className = "queue-empty";
  empty.textContent = text;
  els.jobList.replaceChildren(empty);
}

function renderJobs(jobs) {
  lastJobs = Array.isArray(jobs) ? jobs : [];
  els.queueCount.textContent = String(lastJobs.length);

  if (lastJobs.length === 0) {
    renderEmpty("Nothing downloading yet.");
    return;
  }

  const seen = new Set(lastJobs.map((job) => job.id));
  for (const [id, node] of jobNodes) {
    if (!seen.has(id)) {
      node.remove();
      jobNodes.delete(id);
    }
  }

  const empty = els.jobList.querySelector(".queue-empty");
  if (empty) empty.remove();

  for (const job of lastJobs) {
    let node = jobNodes.get(job.id);
    if (!node) {
      node = createJobNode();
      jobNodes.set(job.id, node);
    }
    updateJobNode(node, job);
    // Re-appending keeps the newest-first order without rebuilding the card.
    els.jobList.append(node);
  }
}

async function runJobAction(id, action, button) {
  button.disabled = true;

  try {
    const response = await sendMessage({ type: "grab:job-action", id, action });
    if (!response.ok) throw new Error(response.error || "The helper rejected that action.");

    showToast(
      action === "pause"
        ? "Pausing and keeping the partial file…"
        : action === "resume"
          ? "Resumed from the partial file."
          : "Cancelling the download…",
      action === "resume" ? "ok" : ""
    );
    await refreshJobs();
  } catch (error) {
    showToast(String(error?.message || error), "warn");
    refreshJobs();
  }
}

async function refreshJobs({ quiet = true } = {}) {
  if (!quiet) {
    els.refreshBtn.disabled = true;
    els.refreshBtn.textContent = "Checking…";
  }

  try {
    const response = await sendMessage({ type: "grab:jobs" });
    if (!response.ok) throw new Error(response.error || "Could not read the queue.");
    renderJobs(response.jobs || []);
    return true;
  } catch {
    els.queueCount.textContent = "?";
    if (lastJobs.length === 0) {
      renderEmpty("Queue unavailable. Start the helper, then press Refresh.");
    }
    return false;
  } finally {
    if (!quiet) {
      els.refreshBtn.disabled = false;
      els.refreshBtn.textContent = "Refresh";
    }
  }
}

function looksLikeUrl(value) {
  const text = String(value || "").trim();
  return (
    /^https?:\/\//i.test(text) ||
    /(?:youtube\.com|youtu\.be|youtube-nocookie\.com|instagram\.com|instagr\.am)\//i.test(text)
  );
}

function syncSubmitLabel() {
  if (submitting) return;
  els.downloadBtn.querySelector("span").textContent = looksLikeUrl(els.input.value)
    ? "Download"
    : "Search";
}

function setSubmitting(value, label = "") {
  submitting = value;
  els.downloadBtn.disabled = value;
  if (label) {
    els.downloadBtn.querySelector("span").textContent = label;
  } else if (!value) {
    syncSubmitLabel();
  }
}

function syncFormatUi() {
  for (const button of els.formatGroup.querySelectorAll("[data-format]")) {
    const active = button.dataset.format === format;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }

  els.qualitySelect.disabled = format === "audio";
  els.qualitySelect.title =
    format === "audio" ? "Audio downloads use the best available audio." : "";
}

async function loadPreferences() {
  try {
    const stored = await chrome.storage.local.get({ format: "video", quality: "best" });
    format = FORMATS.has(stored.format) ? stored.format : "video";
    quality = QUALITIES.has(stored.quality) ? stored.quality : "best";
  } catch {
    format = "video";
    quality = "best";
  }

  els.qualitySelect.value = quality;
  syncFormatUi();
}

function savePreferences() {
  chrome.storage.local.set({ format, quality }).catch(() => {});
}

function hideSearchResults() {
  searchToken += 1;
  els.searchSection.hidden = true;
  els.searchList.replaceChildren();
  els.searchQuery.textContent = "";
  document.querySelector(".popup")?.classList.remove("searching");
}

function durationText(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (!total) return "";
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours) return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

function renderSearchResults(results, query) {
  els.searchList.replaceChildren();
  els.searchQuery.textContent = query ? `“${query}”` : "";

  if (!results.length) {
    const empty = document.createElement("p");
    empty.className = "search-empty";
    empty.textContent = "No results found. Try a different title, or paste the video link.";
    els.searchList.append(empty);
  }

  for (const result of results) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "search-item";

    const thumb = document.createElement("img");
    thumb.className = "search-thumb";
    thumb.src = result.thumbnail;
    thumb.alt = "";
    thumb.loading = "lazy";
    thumb.decoding = "async";
    thumb.addEventListener("error", () => {
      thumb.style.visibility = "hidden";
    });

    const copy = document.createElement("span");
    copy.className = "search-copy";

    const title = document.createElement("span");
    title.className = "search-item-title";
    title.textContent = result.title;
    title.title = result.title;

    const meta = document.createElement("span");
    meta.className = "search-item-meta";
    const pieces = [result.channel, durationText(result.duration)].filter(Boolean);
    meta.textContent = pieces.join(" · ") || "YouTube";

    copy.append(title, meta);

    const arrow = document.createElement("span");
    arrow.className = "search-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "↓";

    item.append(thumb, copy, arrow);
    item.addEventListener("click", () => {
      startDownload(result.url, { label: result.title });
    });

    els.searchList.append(item);
  }

  els.searchSection.hidden = false;
  document.querySelector(".popup")?.classList.add("searching");
}

async function startDownload(input, options = {}) {
  if (submitting) return;

  setSubmitting(true, "Sending…");

  try {
    const response = await sendMessage({
      type: "grab:start",
      input,
      format,
      quality,
      label: options.label || "",
    });
    if (!response.ok) throw new Error(response.error || "The helper rejected the download.");

    els.input.value = "";
    hideSearchResults();
    setInputMessage("Queued. Progress appears below.", "ok", 4000);
    showToast(`Queued: ${prettyLabel(response.job)}`, "ok");
    await refreshJobs();
    await checkHealth({ quiet: true });
  } catch (error) {
    const message = String(error?.message || error);
    setInputMessage(message, "warn");
    showToast(message, "warn");
    checkHealth({ quiet: true }).catch(() => {});
  } finally {
    setSubmitting(false);
    els.input.focus();
  }
}

async function runSearch(input) {
  if (submitting) return;

  hideSearchResults();
  const token = searchToken;
  setSubmitting(true, "Searching…");
  setInputMessage("Searching YouTube…", "", 0);

  try {
    const response = await sendMessage({ type: "grab:search", input });
    if (token !== searchToken) return;
    if (!response.ok) throw new Error(response.error || "The search failed.");

    const results = Array.isArray(response.results) ? response.results : [];
    renderSearchResults(results, response.query);
    setInputMessage(
      results.length
        ? "Pick a result to download it with the chosen format and quality."
        : "No results found. Try a different title, or paste the video link.",
      results.length ? "ok" : "warn"
    );

    if (results.length) {
      showToast(`Found ${results.length} result${results.length === 1 ? "" : "s"}.`, "ok");
    }
  } catch (error) {
    const message = String(error?.message || error);
    setInputMessage(message, "warn");
    showToast(message, "warn");
    checkHealth({ quiet: true }).catch(() => {});
  } finally {
    setSubmitting(false);
    els.input.focus();
  }
}

function submitInput() {
  const input = els.input.value.trim();
  if (!input) {
    setInputMessage("Paste a link, or type what you want to download.", "warn");
    els.input.focus();
    return;
  }

  if (looksLikeUrl(input)) {
    startDownload(input);
  } else {
    runSearch(input);
  }
}

async function pasteFromClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    if (!text.trim()) {
      setInputMessage("The clipboard is empty.", "warn");
      return;
    }
    els.input.value = text.trim();
    hideSearchResults();
    syncSubmitLabel();
    setInputMessage("Pasted. Press Enter to continue.", "ok", 3000);
    els.input.focus();
  } catch {
    setInputMessage("Clipboard access was blocked. Click the box and press Ctrl+V.", "warn");
  }
}

async function openFolder() {
  els.folderBtn.disabled = true;
  try {
    const response = await sendMessage({ type: "grab:open-folder" });
    if (!response.ok) throw new Error(response.error || "Could not open the folder.");
    showToast(`Opened ${response.downloadDir}`, "ok");
  } catch (error) {
    const message = String(error?.message || error);
    showToast(message, "warn");
    setInputMessage(message, "warn");
  } finally {
    els.folderBtn.disabled = false;
  }
}

async function retryConnection() {
  els.retryHealthBtn.disabled = true;
  els.retryHealthBtn.textContent = "Checking…";
  const [online] = await Promise.all([checkHealth(), refreshJobs()]);
  els.retryHealthBtn.disabled = false;
  els.retryHealthBtn.textContent = "Retry";
  showToast(
    online ? "Helper is ready." : "Still offline. Start start-helper.cmd first.",
    online ? "ok" : "warn"
  );
}

function bindEvents() {
  els.downloadBtn.addEventListener("click", submitInput);
  els.pasteBtn.addEventListener("click", pasteFromClipboard);
  els.folderBtn.addEventListener("click", openFolder);
  els.refreshBtn.addEventListener("click", async () => {
    await Promise.all([checkHealth(), refreshJobs({ quiet: false })]);
  });
  els.retryHealthBtn.addEventListener("click", retryConnection);
  els.searchCloseBtn.addEventListener("click", hideSearchResults);
  els.optionsBtn.addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });

  els.formatGroup.addEventListener("click", (event) => {
    const button = event.target.closest("[data-format]");
    if (!button) return;
    const next = button.dataset.format;
    if (!FORMATS.has(next)) return;
    format = next;
    syncFormatUi();
    savePreferences();
  });

  els.qualitySelect.addEventListener("change", () => {
    const next = els.qualitySelect.value;
    quality = QUALITIES.has(next) ? next : "best";
    els.qualitySelect.value = quality;
    savePreferences();
  });

  els.input.addEventListener("input", () => {
    syncSubmitLabel();
    if (!els.searchSection.hidden) hideSearchResults();
    if (els.inputMessage.dataset.level) setInputMessage(DEFAULT_HINT);
  });

  els.input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    submitInput();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !els.searchSection.hidden) {
      hideSearchResults();
    }
  });

  window.addEventListener("pagehide", () => {
    clearInterval(pollTimer);
    clearInterval(healthTimer);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      checkHealth({ quiet: true });
      refreshJobs();
    }
  });
}

async function init() {
  bindEvents();
  await loadPreferences();
  setInputMessage(DEFAULT_HINT);
  syncSubmitLabel();
  els.input.focus();

  await Promise.all([checkHealth(), refreshJobs()]);
  pollTimer = setInterval(() => refreshJobs(), 1200);
  healthTimer = setInterval(() => checkHealth({ quiet: true }), 8000);
}

init();
