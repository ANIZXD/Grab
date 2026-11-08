const HELPER = "http://127.0.0.1:8787";
const DEFAULT_SETTINGS = {
  cookiesBrowser: "none",
  format: "video",
  quality: "best",
};

function withTimeout(promise, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return promise(controller.signal).finally(() => clearTimeout(timer));
}

async function helperFetch(pathname, options = {}, ms = 12000) {
  return withTimeout(async (signal) => {
    const response = await fetch(`${HELPER}${pathname}`, {
      ...options,
      signal,
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || `Helper returned HTTP ${response.status}.`);
    }
    return data;
  }, ms).catch((error) => {
    if (error.name === "AbortError") {
      throw new Error(`The helper did not answer within ${Math.round(ms / 1000)} seconds.`);
    }
    if (error instanceof TypeError && /fetch/i.test(error.message)) {
      throw new Error("Could not reach the helper. Start start-helper.cmd, then try again.");
    }
    throw error;
  });
}

async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...stored };
}

async function startDownload(input, options = {}) {
  const settings = await getSettings();
  const data = await helperFetch("/api/download", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      input,
      label: typeof options.label === "string" ? options.label : "",
      cookiesBrowser: settings.cookiesBrowser,
      format: options.format || settings.format,
      quality: options.quality || settings.quality,
    }),
  });
  return data.job;
}

async function setBadge(text, color) {
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text });
  if (text) {
    setTimeout(() => {
      chrome.action.setBadgeText({ text: "" }).catch(() => {});
    }, 5000);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "grab-download",
      title: "Download with Grab",
      contexts: ["link", "video", "page"],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "grab-download") return;
  // A link is the most specific target. For a video/image, its raw src is often a
  // blob or CDN URL, so the page URL is the useful YouTube/Instagram target.
  const input = info.linkUrl || info.pageUrl || info.srcUrl || tab?.url;
  if (!input) return;

  try {
    await startDownload(input);
    await setBadge("↓", "#4f8a3d");
  } catch (error) {
    console.error("[grab] context menu download failed:", error);
    await setBadge("!", "#a33b2e");
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return undefined;

  if (message.type === "grab:health") {
    helperFetch("/api/health", {}, 5000)
      .then((data) => sendResponse({ ok: true, health: data }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (message.type === "grab:start") {
    startDownload(message.input, {
      label: message.label,
      format: message.format,
      quality: message.quality,
    })
      .then((job) => sendResponse({ ok: true, job }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (message.type === "grab:search") {
    getSettings()
      .then((settings) =>
        helperFetch(
          "/api/search",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              input: message.input,
              cookiesBrowser: settings.cookiesBrowser,
            }),
          },
          30000
        )
      )
      .then((data) => sendResponse({ ok: true, query: data.query, results: data.results || [] }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (message.type === "grab:set-folder") {
    helperFetch(
      "/api/settings",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ downloadDir: message.downloadDir }),
      },
      15000
    )
      .then((data) => sendResponse({ ok: true, downloadDir: data.downloadDir }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (message.type === "grab:job-action") {
    const actions = new Set(["pause", "resume", "cancel"]);
    if (!actions.has(message.action)) {
      sendResponse({ ok: false, error: "Unknown download action." });
      return false;
    }

    helperFetch(
      `/api/jobs/${encodeURIComponent(message.id)}/${message.action}`,
      { method: "POST" },
      8000
    )
      .then((data) => sendResponse({ ok: true, job: data.job }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (message.type === "grab:jobs") {
    helperFetch("/api/jobs", {}, 5000)
      .then((data) => sendResponse({ ok: true, jobs: data.jobs || [] }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (message.type === "grab:job") {
    helperFetch(`/api/jobs/${encodeURIComponent(message.id)}`, {}, 5000)
      .then((data) => sendResponse({ ok: true, job: data.job }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (message.type === "grab:open-folder") {
    helperFetch("/api/open-folder", { method: "POST" }, 5000)
      .then((data) => sendResponse({ ok: true, downloadDir: data.downloadDir }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  return undefined;
});
