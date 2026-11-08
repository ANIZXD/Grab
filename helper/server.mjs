import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { spawn, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseInput } from "./lib/parse.mjs";
import {
  DEFAULT_FORMAT,
  DEFAULT_QUALITY,
  buildDownloadArgs,
  normalizeFormat,
  normalizeQuality,
} from "./lib/formats.mjs";
import { parseSearchResults } from "./lib/search.mjs";

const VERSION = "0.2.0";
const HOST = "127.0.0.1";
const PORT = Number(process.env.GRAB_PORT || 8787);
const YT_DLP = process.env.YT_DLP || "yt-dlp";
const FFMPEG = process.env.FFMPEG || "ffmpeg";
const COOKIE_BROWSERS = new Set(["none", "edge", "chrome"]);
const DEFAULT_DOWNLOAD_DIR = path.join(os.homedir(), "Downloads", "Grab");
const RESET_DOWNLOAD_DIR = process.env.GRAB_DOWNLOAD_DIR
  ? path.resolve(process.env.GRAB_DOWNLOAD_DIR)
  : DEFAULT_DOWNLOAD_DIR;
const SETTINGS_FILE = process.env.GRAB_SETTINGS_FILE
  ? path.resolve(process.env.GRAB_SETTINGS_FILE)
  : path.join(path.dirname(fileURLToPath(import.meta.url)), "data", "settings.json");
const MAX_BODY = 32 * 1024;
const JOB_TTL_MS = 2 * 60 * 60 * 1000;
const jobs = new Map();
const queue = [];
let activeJob = null;
let activeChild = null;
let healthCache = { at: 0, data: null };

function readSavedDir() {
  if (process.env.GRAB_DOWNLOAD_DIR) {
    return path.resolve(process.env.GRAB_DOWNLOAD_DIR);
  }

  try {
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
    if (typeof saved.downloadDir === "string" && path.isAbsolute(saved.downloadDir)) {
      return path.resolve(saved.downloadDir);
    }
  } catch {
    // No settings file yet, or it is unreadable. Use the default folder.
  }

  return DEFAULT_DOWNLOAD_DIR;
}

let downloadDir = readSavedDir();

try {
  fs.mkdirSync(downloadDir, { recursive: true });
} catch (error) {
  console.error(`[grab] Could not use ${downloadDir}: ${error.message}`);
  downloadDir = DEFAULT_DOWNLOAD_DIR;
  fs.mkdirSync(downloadDir, { recursive: true });
}

function ensureWritableDirectory(rawDir) {
  const input = String(rawDir ?? "").trim();
  if (!input) {
    return { ok: false, error: "Type a folder path, or use the default folder." };
  }
  if (input.length > 500) {
    return { ok: false, error: "That path is too long." };
  }

  const expanded = input.startsWith("~") ? path.join(os.homedir(), input.slice(1)) : input;
  if (!path.isAbsolute(expanded)) {
    return {
      ok: false,
      error: "Use a full path, like D:\\Videos\\Grab or C:\\Users\\you\\Downloads\\Grab.",
    };
  }

  const resolved = path.resolve(expanded);
  try {
    fs.mkdirSync(resolved, { recursive: true });
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      return { ok: false, error: "That path is a file, not a folder." };
    }

    const probe = path.join(resolved, `.grab-write-test-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, "");
    fs.unlinkSync(probe);
  } catch (error) {
    return { ok: false, error: `Grab cannot write there: ${error.message}` };
  }

  return { ok: true, downloadDir: resolved };
}

function saveSettings() {
  const directory = path.dirname(SETTINGS_FILE);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = `${SETTINGS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ downloadDir }, null, 2), "utf8");
  fs.renameSync(temporary, SETTINGS_FILE);
}

function changeDownloadDir(rawDir) {
  const result = ensureWritableDirectory(
    String(rawDir ?? "").trim() ? rawDir : RESET_DOWNLOAD_DIR
  );
  if (!result.ok) return result;

  const previous = downloadDir;
  downloadDir = result.downloadDir;

  try {
    saveSettings();
  } catch (error) {
    downloadDir = previous;
    return { ok: false, error: `Could not save the folder setting: ${error.message}` };
  }

  healthCache = { at: 0, data: null };
  console.log(`[grab] Downloads now go to: ${downloadDir}`);
  return { ok: true, downloadDir };
}

function searchYoutube(rawInput, cookiesBrowser) {
  const parsed = parseInput(rawInput);
  if (!parsed.ok) {
    return Promise.resolve({ ok: false, status: 400, error: parsed.error });
  }
  if (parsed.kind !== "search") {
    return Promise.resolve({
      ok: false,
      status: 400,
      error: "That is a link. Use Download to save it directly.",
    });
  }

  const args = [
    "--flat-playlist",
    "--dump-single-json",
    "--no-warnings",
    "--socket-timeout",
    "20",
  ];
  if (COOKIE_BROWSERS.has(cookiesBrowser) && cookiesBrowser !== "none") {
    args.push("--cookies-from-browser", cookiesBrowser);
  }
  args.push(`ytsearch5:${parsed.query}`);

  return new Promise((resolve) => {
    execFile(
      YT_DLP,
      args,
      { timeout: 30000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          console.error("[grab] search failed:", String(stderr || error.message).trim());
          resolve({
            ok: false,
            status: 502,
            error: "YouTube search failed. Try a different title, or paste the video link.",
          });
          return;
        }

        try {
          const payload = JSON.parse(stdout);
          resolve({
            ok: true,
            query: parsed.query,
            results: parseSearchResults(payload),
          });
        } catch {
          resolve({
            ok: false,
            status: 502,
            error: "YouTube returned an unexpected search response. Try again.",
          });
        }
      }
    );
  });
}

function publicJob(job) {
  return {
    id: job.id,
    label: job.label,
    kind: job.kind,
    format: job.format,
    quality: job.quality,
    status: job.status,
    percent: job.percent,
    speed: job.speed,
    eta: job.eta,
    downloadedBytes: job.downloadedBytes,
    totalBytes: job.totalBytes,
    size: job.size,
    file: job.file,
    downloadDir: job.downloadDir,
    error: job.error,
    action: job.intent,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

function sendJson(req, res, status, payload) {
  const body = JSON.stringify(payload);
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Vary", "Origin");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.writeHead(status);
  res.end(body);
}

function isAllowedOrigin(origin) {
  return (
    !origin ||
    origin.startsWith("chrome-extension://") ||
    origin.startsWith("edge-extension://")
  );
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > MAX_BODY) {
        reject(new Error("Request body is too large."));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("Request body must be JSON."));
      }
    });
    req.on("error", reject);
  });
}

function stripAnsi(value) {
  return String(value || "").replace(/\u001b\[[0-9;]*m/g, "");
}

function noteLine(job, line) {
  const clean = stripAnsi(line).trim();
  if (!clean) return;
  job.log.push(clean);
  if (job.log.length > 30) job.log.shift();
  job.updatedAt = Date.now();
}

function parseByteCount(value) {
  const text = String(value ?? "").trim();
  if (!text || /^(?:NA|N\/A|None|unknown)$/i.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) && number >= 0 ? Math.round(number) : null;
}

function rememberArtifact(job, filePath) {
  const value = String(filePath || "").trim();
  if (!value) return;

  const resolved = path.resolve(value);
  job.artifacts ||= [];
  if (!job.artifacts.includes(resolved)) {
    job.artifacts.push(resolved);
    if (job.artifacts.length > 12) job.artifacts.shift();
  }
}

function parseProgress(job, line) {
  const clean = stripAnsi(line).trim();
  if (!clean) return false;

  if (clean.startsWith("GRAB_PROGRESS|")) {
    const [, percent, speed, eta, downloaded, total, estimate] = clean.split("|");
    const value = Number.parseFloat(String(percent || "").replace("%", ""));
    if (Number.isFinite(value)) {
      job.percent = Math.max(0, Math.min(100, value));
      job.speed = String(speed || "").trim();
      job.eta = String(eta || "").trim();
    }

    const downloadedBytes = parseByteCount(downloaded);
    if (downloadedBytes !== null) job.downloadedBytes = downloadedBytes;

    const totalBytes = parseByteCount(total) ?? parseByteCount(estimate);
    if (totalBytes !== null && totalBytes > 0) job.totalBytes = totalBytes;

    job.updatedAt = Date.now();
    return true;
  }

  if (clean.startsWith("GRAB_FILE|")) {
    job.file = clean.slice("GRAB_FILE|".length).trim();
    rememberArtifact(job, job.file);
    return true;
  }

  if (clean.startsWith("[download] Destination:")) {
    job.file = clean.slice("[download] Destination:".length).trim();
    rememberArtifact(job, job.file);
    return true;
  }

  if (clean.startsWith("[Merger] Merging formats into")) {
    job.file = clean.replace(/^.*into\s+"/, "").replace(/"$/, "");
    rememberArtifact(job, job.file);
    return true;
  }

  if (/^\[download\]\s+100(?:\.0+)?%/.test(clean)) {
    job.percent = 100;
    job.updatedAt = Date.now();
  }

  return false;
}

function findNewestFile(since, directory = downloadDir) {
  try {
    const candidates = fs
      .readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .filter((entry) => !/\.(?:part|ytdl|temp)$/i.test(entry.name))
      .map((entry) => {
        const full = path.join(directory, entry.name);
        return { full, mtime: fs.statSync(full).mtimeMs };
      })
      .filter((entry) => entry.mtime >= since - 5000)
      .sort((a, b) => b.mtime - a.mtime);

    return candidates[0]?.full || "";
  } catch {
    return "";
  }
}

function listDownloadFiles(directory) {
  try {
    return new Set(
      fs
        .readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(directory, entry.name))
    );
  } catch {
    return new Set();
  }
}

function rememberOwnedFiles(job) {
  // yt-dlp prints sanitized paths that can differ from the real Windows file
  // names (for example | becomes a fullwidth character on disk). Diffing the
  // folder is the only reliable way to know which files this job created.
  if (!(job.baseline instanceof Set)) return;

  const directory = job.downloadDir || downloadDir;
  job.owned ||= [];
  for (const full of listDownloadFiles(directory)) {
    if (!job.baseline.has(full) && !job.owned.includes(full)) job.owned.push(full);
  }
}

function removeOwnedFiles(job) {
  rememberOwnedFiles(job);
  if (!job.owned?.length) {
    job.baseline = null;
    return;
  }

  console.log(`[grab] Cancelled ${job.id}; cleaning ${job.owned.length} partial file(s).`);
  for (const full of job.owned) {
    try {
      fs.rmSync(full, { force: true, maxRetries: 8, retryDelay: 150 });
    } catch (error) {
      console.error(`[grab] Could not remove ${full}: ${error.message}`);
    }
  }
  job.owned = [];
  job.baseline = null;
}

function findFileByVideoId(printedPath, directory = downloadDir) {
  // When yt-dlp skips a file it already downloaded, it prints a Windows-safe
  // path that does not match the real name on disk (| becomes a fullwidth
  // character). The [video id] suffix is identical in both, so use it to find
  // the file that was actually kept.
  const match = String(printedPath || "").match(/\[([A-Za-z0-9_-]{6,})\][^\\/]*$/);
  if (!match) return "";

  const needle = `[${match[1]}]`;
  try {
    const found = fs
      .readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.includes(needle))
      .map((entry) => {
        const full = path.join(directory, entry.name);
        return { full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);

    return found[0]?.full || "";
  } catch {
    return "";
  }
}

function resolveFinalFile(job) {
  const candidates = [job.file, ...(job.artifacts || [])].filter(Boolean).reverse();
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // The printed path was sanitized differently from the real file name.
    }
  }

  const byId = findFileByVideoId(
    job.file || job.artifacts?.at(-1),
    job.downloadDir || downloadDir
  );
  if (byId) return byId;

  return findNewestFile(job.startedAt, job.downloadDir || downloadDir);
}

function runVersion(command, args) {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { timeout: 5000, windowsHide: true },
      (error, stdout, stderr) => {
        const text = String(stdout || stderr || "").trim();
        resolve({
          ok: !error,
          version: text.split(/\r?\n/)[0] || "",
        });
      }
    );
  });
}

async function getHealth() {
  if (healthCache.data && Date.now() - healthCache.at < 15000) {
    return healthCache.data;
  }

  const [ytDlp, ffmpeg] = await Promise.all([
    runVersion(YT_DLP, ["--version"]),
    runVersion(FFMPEG, ["-version"]),
  ]);

  const data = {
    ok: ytDlp.ok && ffmpeg.ok,
    helper: "grab",
    version: VERSION,
    port: PORT,
    downloadDir,
    queue: queue.length + (activeJob ? 1 : 0),
    ytDlp,
    ffmpeg,
  };

  healthCache = { at: Date.now(), data };
  return data;
}

function buildArgs(job) {
  return buildDownloadArgs({
    target: job.parsed.kind === "search" ? `ytsearch1:${job.parsed.query}` : job.parsed.url,
    format: job.format,
    quality: job.quality,
    cookiesBrowser: job.cookiesBrowser,
    downloadDir: job.downloadDir,
  });
}

function finishJob(job, errorMessage = "", finalStatus = "") {
  // A spawn failure emits both "error" and "close". Finish the job once so
  // the queue cannot advance twice and the UI never sees two final states.
  if (job.finished) return;
  job.finished = true;
  if (activeJob === job) {
    activeJob = null;
    activeChild = null;
  }

  job.speed = "";
  job.eta = "";

  if (finalStatus === "paused") {
    job.status = "paused";
    job.error = "";
    job.intent = "";
    rememberOwnedFiles(job);
    job.baseline = null;
  } else if (finalStatus === "cancelled") {
    job.status = "cancelled";
    job.error = "";
    job.intent = "";
    removeOwnedFiles(job);
  } else if (errorMessage) {
    job.status = "error";
    job.error = errorMessage;
    job.percent = 0;
    job.intent = "";
    job.baseline = null;
  } else {
    job.status = "done";
    job.percent = 100;
    job.error = "";
    job.intent = "";
    const finalFile = resolveFinalFile(job);
    if (finalFile) job.file = finalFile;
    if (job.file) {
      try {
        job.size = fs.statSync(job.file).size;
        job.totalBytes = job.size;
      } catch {
        job.size = job.downloadedBytes || 0;
      }
    }
    job.baseline = null;
  }
  job.updatedAt = Date.now();
  pumpQueue();
}

function stopProcessTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;

  if (process.platform === "win32" && child.pid) {
    const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.on("error", () => {
      try {
        child.kill();
      } catch {
        // The process already exited.
      }
    });
    return;
  }

  try {
    child.kill("SIGTERM");
  } catch {
    // The process already exited.
  }
}

function pauseJob(job) {
  if (job.status === "queued") {
    return { ok: false, status: 409, error: "Wait until the download starts, then pause it." };
  }
  if (job.status !== "running" || activeJob !== job) {
    return { ok: false, status: 409, error: "This download is not running." };
  }
  if (job.intent) {
    return { ok: false, status: 409, error: "This download is already stopping." };
  }

  job.intent = "pause";
  job.speed = "";
  job.eta = "";
  job.updatedAt = Date.now();
  stopProcessTree(activeChild);
  if (!activeChild || activeChild.exitCode !== null || activeChild.signalCode !== null) {
    finishJob(job, "", "paused");
  }
  return { ok: true, job };
}

function resumeJob(job) {
  if (job.status !== "paused") {
    return { ok: false, status: 409, error: "Only a paused download can be resumed." };
  }

  job.status = "queued";
  job.finished = false;
  job.intent = "";
  job.error = "";
  job.speed = "";
  job.eta = "";
  job.startedAt = 0;
  job.baseline = null;
  job.updatedAt = Date.now();
  queue.push(job);
  pumpQueue();
  return { ok: true, job };
}

function cancelJob(job) {
  if (job.status === "paused") {
    job.status = "cancelled";
    job.finished = true;
    job.intent = "";
    job.speed = "";
    job.eta = "";
    job.error = "";
    job.updatedAt = Date.now();
    removeOwnedFiles(job);
    return { ok: true, job };
  }

  if (job.status === "queued") {
    const index = queue.indexOf(job);
    if (index !== -1) queue.splice(index, 1);
    job.status = "cancelled";
    job.finished = true;
    job.intent = "";
    job.updatedAt = Date.now();
    return { ok: true, job };
  }

  if (job.status === "running" && activeJob === job) {
    if (job.intent) {
      return { ok: false, status: 409, error: "This download is already stopping." };
    }
    job.intent = "cancel";
    job.updatedAt = Date.now();
    stopProcessTree(activeChild);
    if (!activeChild || activeChild.exitCode !== null || activeChild.signalCode !== null) {
      finishJob(job, "", "cancelled");
    }
    return { ok: true, job };
  }

  return { ok: false, status: 409, error: "This download has already finished." };
}

function startJob(job) {
  activeJob = job;
  job.status = "running";
  job.intent = "";
  job.finished = false;
  job.startedAt = Date.now();
  job.updatedAt = job.startedAt;
  job.downloadDir = downloadDir;
  if (!(job.baseline instanceof Set)) job.baseline = listDownloadFiles(downloadDir);

  const args = buildArgs(job);
  const child = spawn(YT_DLP, args, {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  activeChild = child;

  let outBuffer = "";
  let errBuffer = "";
  let stderrTail = [];

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    outBuffer += chunk;
    const lines = outBuffer.split(/\r?\n/);
    outBuffer = lines.pop() || "";
    for (const line of lines) {
      if (!parseProgress(job, line)) noteLine(job, line);
    }
  });

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    errBuffer += chunk;
    const lines = errBuffer.split(/\r?\n/);
    errBuffer = lines.pop() || "";
    for (const line of lines) {
      const clean = stripAnsi(line).trim();
      if (!clean) continue;
      stderrTail.push(clean);
      if (stderrTail.length > 8) stderrTail.shift();
      noteLine(job, clean);
    }
  });

  child.on("error", (error) => {
    finishJob(job, `Could not start yt-dlp: ${error.message}`);
  });

  child.on("close", (code) => {
    if (outBuffer) {
      if (!parseProgress(job, outBuffer)) noteLine(job, outBuffer);
    }
    if (errBuffer) noteLine(job, errBuffer);

    if (code === 0) {
      finishJob(job);
      return;
    }

    if (job.intent === "pause") {
      finishJob(job, "", "paused");
      return;
    }

    if (job.intent === "cancel") {
      finishJob(job, "", "cancelled");
      return;
    }

    const detail =
      stderrTail.slice(-4).join(" ") ||
      job.log.slice(-3).join(" ") ||
      `yt-dlp exited with code ${code}.`;
    finishJob(job, detail);
  });
}

function pumpQueue() {
  if (activeJob || queue.length === 0) return;
  const next = queue.shift();
  startJob(next);
}

function enqueue(job) {
  jobs.set(job.id, job);
  queue.push(job);
  pumpQueue();
}

function pruneJobs() {
  const cutoff = Date.now() - JOB_TTL_MS;
  for (const [id, job] of jobs) {
    if (job.status !== "running" && job.status !== "paused" && job.updatedAt < cutoff) {
      jobs.delete(id);
    }
  }
  while (jobs.size > 50) {
    const oldest = [...jobs.values()]
      .filter((job) => job.status !== "running" && job.status !== "paused")
      .sort((a, b) => a.createdAt - b.createdAt)[0];
    if (!oldest) break;
    jobs.delete(oldest.id);
  }
}

function openFolder() {
  const command =
    process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [downloadDir], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", (error) => {
    console.error("[grab] Could not open the download folder:", error.message);
  });
  child.unref();
}

function landingPage() {
  return `<!doctype html>
<meta charset="utf-8" />
<title>Grab helper</title>
<style>
  body { margin: 0; padding: 40px; background: #090b09; color: #eef5eb; font: 15px/1.6 system-ui, sans-serif; }
  main { max-width: 640px; margin: auto; }
  h1 { color: #c9f56a; }
  code { background: #151b16; border: 1px solid #2a342b; border-radius: 5px; padding: 2px 5px; }
  a { color: #c9f56a; }
</style>
<main>
  <h1>Grab helper is running</h1>
  <p>This local helper lets the Grab browser extension download YouTube and Instagram videos with <code>yt-dlp</code>.</p>
  <p>Downloads go to <code>${downloadDir.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</code>.</p>
  <p>Keep this window open while you use Grab. The extension talks to <code>http://127.0.0.1:${PORT}</code>.</p>
</main>`;
}

async function handle(req, res) {
  const origin = req.headers.origin;
  if (origin && !isAllowedOrigin(origin)) {
    sendJson(req, res, 403, { ok: false, error: "Origin is not allowed." });
    return;
  }

  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Origin", origin || "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Max-Age", "600");
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);

  if (req.method === "GET" && url.pathname === "/") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.writeHead(200);
    res.end(landingPage());
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/health") {
    sendJson(req, res, 200, await getHealth());
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/jobs") {
    pruneJobs();
    const list = [...jobs.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 20)
      .map(publicJob);
    sendJson(req, res, 200, { ok: true, jobs: list });
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/api/jobs/")) {
    const id = decodeURIComponent(url.pathname.slice("/api/jobs/".length));
    const job = jobs.get(id);
    if (!job) {
      sendJson(req, res, 404, { ok: false, error: "Job not found." });
      return;
    }
    sendJson(req, res, 200, { ok: true, job: publicJob(job) });
    return;
  }

  const jobAction = url.pathname.match(/^\/api\/jobs\/([^/]+)\/(pause|resume|cancel)$/);
  if (req.method === "POST" && jobAction) {
    const id = decodeURIComponent(jobAction[1]);
    const job = jobs.get(id);
    if (!job) {
      sendJson(req, res, 404, { ok: false, error: "Job not found." });
      return;
    }

    const action = { pause: pauseJob, resume: resumeJob, cancel: cancelJob }[jobAction[2]];
    const result = action(job);
    if (!result.ok) {
      sendJson(req, res, result.status || 409, { ok: false, error: result.error });
      return;
    }

    sendJson(req, res, 200, { ok: true, job: publicJob(result.job) });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/download") {
    const body = await readJson(req);
    const parsed = parseInput(body.input);
    if (!parsed.ok) {
      sendJson(req, res, 400, { ok: false, error: parsed.error });
      return;
    }

    const format =
      body.format === undefined ? DEFAULT_FORMAT : normalizeFormat(body.format);
    if (!format) {
      sendJson(req, res, 400, { ok: false, error: "Choose a video or audio download." });
      return;
    }

    const quality =
      format === "audio"
        ? DEFAULT_QUALITY
        : body.quality === undefined
          ? DEFAULT_QUALITY
          : normalizeQuality(body.quality);
    if (!quality) {
      sendJson(req, res, 400, { ok: false, error: "Choose Best, 1080p, 720p, or 480p." });
      return;
    }

    const cookiesBrowser = COOKIE_BROWSERS.has(body.cookiesBrowser)
      ? body.cookiesBrowser
      : "none";

    const requestedLabel =
      typeof body.label === "string"
        ? body.label.replace(/\s+/g, " ").trim().slice(0, 200)
        : "";

    const job = {
      id: randomUUID(),
      parsed,
      label: requestedLabel || parsed.label,
      kind: parsed.kind,
      format,
      quality,
      cookiesBrowser,
      status: "queued",
      percent: 0,
      speed: "",
      eta: "",
      downloadedBytes: 0,
      totalBytes: 0,
      size: 0,
      file: "",
      artifacts: [],
      downloadDir,
      error: "",
      log: [],
      finished: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedAt: 0,
    };

    enqueue(job);
    sendJson(req, res, 202, { ok: true, job: publicJob(job) });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/search") {
    const body = await readJson(req);
    const cookiesBrowser = COOKIE_BROWSERS.has(body.cookiesBrowser)
      ? body.cookiesBrowser
      : "none";
    const result = await searchYoutube(body.input, cookiesBrowser);
    if (!result.ok) {
      sendJson(req, res, result.status, { ok: false, error: result.error });
      return;
    }
    sendJson(req, res, 200, {
      ok: true,
      query: result.query,
      results: result.results,
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/settings") {
    sendJson(req, res, 200, { ok: true, downloadDir });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/settings") {
    const body = await readJson(req);
    if (body.downloadDir !== undefined && typeof body.downloadDir !== "string") {
      sendJson(req, res, 400, { ok: false, error: "downloadDir must be a folder path." });
      return;
    }
    const result = changeDownloadDir(body.downloadDir);
    if (!result.ok) {
      sendJson(req, res, 400, { ok: false, error: result.error });
      return;
    }
    sendJson(req, res, 200, { ok: true, downloadDir: result.downloadDir });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/open-folder") {
    openFolder();
    sendJson(req, res, 200, { ok: true, downloadDir });
    return;
  }

  sendJson(req, res, 404, { ok: false, error: "Not found." });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error("[grab] request failed:", error);
    if (!res.headersSent) {
      sendJson(req, res, 500, { ok: false, error: String(error?.message || error) });
    } else {
      res.end();
    }
  });
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`[grab] Port ${PORT} is already in use. Is the helper already running?`);
  } else {
    console.error("[grab] Server error:", error);
  }
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log(`Grab helper ${VERSION}`);
  console.log(`Listening: http://${HOST}:${PORT}`);
  console.log(`Downloads: ${downloadDir}`);
  console.log("Keep this window open while using the extension.");
});

function shutdown() {
  console.log("\n[grab] Stopping helper…");
  stopProcessTree(activeChild);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
