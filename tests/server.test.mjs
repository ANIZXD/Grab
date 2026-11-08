import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const helperPath = path.join(root, "helper", "server.mjs");

function waitForListening(child) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("The helper did not start listening in time."));
    }, 5000);

    let output = "";
    const onData = (chunk) => {
      output += chunk.toString();
      if (output.includes("Listening:")) {
        clearTimeout(timer);
        child.stdout.off("data", onData);
        resolve();
      }
    };

    child.stdout.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`The helper exited during startup with code ${code}.`));
    });
  });
}

function stopChild(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }

    const timer = setTimeout(resolve, 2000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill();
  });
}

async function postDownload(base, input) {
  const response = await fetch(`${base}/api/download`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input, cookiesBrowser: "none" }),
  });
  assert.equal(response.status, 202);
  return (await response.json()).job;
}

async function postDownloadBody(base, body) {
  return fetch(`${base}/api/download`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cookiesBrowser: "none", ...body }),
  });
}

async function getJob(base, id) {
  const response = await fetch(`${base}/api/jobs/${encodeURIComponent(id)}`);
  assert.equal(response.status, 200);
  return (await response.json()).job;
}

async function waitForTerminal(base, id) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const job = await getJob(base, id);
    if (["done", "error", "cancelled"].includes(job.status)) return job;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error("The job did not reach a final state in time.");
}

test("helper reports missing tools and finishes every queued spawn failure", { timeout: 15000 }, async (t) => {
  const port = 19000 + Math.floor(Math.random() * 800);
  const base = `http://127.0.0.1:${port}`;
  const downloadDir = mkdtempSync(path.join(os.tmpdir(), "grab-test-"));

  const child = spawn(process.execPath, [helperPath], {
    cwd: root,
    env: {
      ...process.env,
      GRAB_PORT: String(port),
      GRAB_DOWNLOAD_DIR: downloadDir,
      YT_DLP: "grab_missing_yt_dlp_binary",
      FFMPEG: "grab_missing_ffmpeg_binary",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  t.after(async () => {
    await stopChild(child);
    rmSync(downloadDir, { recursive: true, force: true });
  });

  await waitForListening(child);

  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.ok, false);
  assert.equal(health.ytDlp.ok, false);
  assert.equal(health.ffmpeg.ok, false);
  assert.equal(health.downloadDir, downloadDir);

  const blocked = await fetch(`${base}/api/health`, {
    headers: { Origin: "https://example.com" },
  });
  assert.equal(blocked.status, 403);

  const allowed = await fetch(`${base}/api/health`, {
    headers: { Origin: "chrome-extension://grab-test" },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("access-control-allow-origin"), "chrome-extension://grab-test");

  const preflight = await fetch(`${base}/api/download`, {
    method: "OPTIONS",
    headers: {
      Origin: "chrome-extension://grab-test",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "Content-Type",
    },
  });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("access-control-allow-methods") || "", /POST/);

  const rejected = await fetch(`${base}/api/download`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input: "https://vimeo.com/123", cookiesBrowser: "none" }),
  });
  assert.equal(rejected.status, 400);

  const missing = await fetch(`${base}/api/jobs/does-not-exist`);
  assert.equal(missing.status, 404);

  const jobs = await Promise.all([
    postDownload(base, "https://youtu.be/first"),
    postDownload(base, "https://youtu.be/second"),
    postDownload(base, "https://youtu.be/third"),
  ]);

  assert.equal(new Set(jobs.map((job) => job.id)).size, 3);

  let states = [];
  for (let attempt = 0; attempt < 40; attempt += 1) {
    states = await Promise.all(jobs.map((job) => getJob(base, job.id)));
    if (states.every((job) => job.status === "error" || job.status === "done")) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  assert.deepEqual(
    states.map((job) => job.status),
    ["error", "error", "error"],
    "each queued spawn failure should reach error exactly once"
  );

  for (const job of states) {
    assert.match(job.error, /Could not start yt-dlp|ENOENT/i);
  }

  const after = await (await fetch(`${base}/api/health`)).json();
  assert.equal(after.queue, 0);
});

test("helper validates presets, settings, and job actions", { timeout: 20000 }, async (t) => {
  const port = 19800 + Math.floor(Math.random() * 800);
  const base = `http://127.0.0.1:${port}`;
  const sandbox = mkdtempSync(path.join(os.tmpdir(), "grab-settings-test-"));
  const downloadDir = path.join(sandbox, "initial");
  const settingsFile = path.join(sandbox, "data", "settings.json");
  const secondDir = path.join(sandbox, "nested", "second folder");

  const child = spawn(process.execPath, [helperPath], {
    cwd: root,
    env: {
      ...process.env,
      GRAB_PORT: String(port),
      GRAB_DOWNLOAD_DIR: downloadDir,
      GRAB_SETTINGS_FILE: settingsFile,
      YT_DLP: "grab_missing_yt_dlp_binary",
      FFMPEG: "grab_missing_ffmpeg_binary",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  t.after(async () => {
    await stopChild(child);
    rmSync(sandbox, { recursive: true, force: true });
  });

  await waitForListening(child);

  const badFormat = await postDownloadBody(base, {
    input: "https://youtu.be/abc",
    format: "mp3",
  });
  assert.equal(badFormat.status, 400);

  const badQuality = await postDownloadBody(base, {
    input: "https://youtu.be/abc",
    quality: "2160",
  });
  assert.equal(badQuality.status, 400);

  const audio = await postDownloadBody(base, {
    input: "https://youtu.be/abc",
    format: "audio",
    quality: "2160",
  });
  assert.equal(audio.status, 202);
  const audioJob = (await audio.json()).job;
  assert.equal(audioJob.format, "audio");
  assert.equal(audioJob.quality, "best");
  assert.equal(audioJob.action, "");

  const failed = await waitForTerminal(base, audioJob.id);
  assert.equal(failed.status, "error");

  for (const action of ["pause", "resume", "cancel"]) {
    const response = await fetch(`${base}/api/jobs/${audioJob.id}/${action}`, {
      method: "POST",
    });
    assert.equal(response.status, 409, `${action} should reject a finished job`);
  }

  const missingAction = await fetch(`${base}/api/jobs/does-not-exist/pause`, {
    method: "POST",
  });
  assert.equal(missingAction.status, 404);

  let settings = await (await fetch(`${base}/api/settings`)).json();
  assert.equal(settings.downloadDir, downloadDir);

  const saved = await fetch(`${base}/api/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ downloadDir: secondDir }),
  });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).downloadDir, path.resolve(secondDir));

  settings = await (await fetch(`${base}/api/settings`)).json();
  assert.equal(settings.downloadDir, path.resolve(secondDir));
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, "utf8")), {
    downloadDir: path.resolve(secondDir),
  });

  const relative = await fetch(`${base}/api/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ downloadDir: "relative\\folder" }),
  });
  assert.equal(relative.status, 400);

  const wrongType = await fetch(`${base}/api/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ downloadDir: 42 }),
  });
  assert.equal(wrongType.status, 400);

  const reset = await fetch(`${base}/api/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(reset.status, 200);
  assert.equal((await reset.json()).downloadDir, downloadDir);
});
