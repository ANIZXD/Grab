import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import {
  DEFAULT_FORMAT,
  DEFAULT_QUALITY,
  buildDownloadArgs,
  normalizeFormat,
  normalizeQuality,
  videoSelector,
} from "../helper/lib/formats.mjs";

test("normalizeFormat accepts only video or audio", () => {
  assert.equal(normalizeFormat("video"), "video");
  assert.equal(normalizeFormat("audio"), "audio");
  assert.equal(normalizeFormat("mp3"), null);
  assert.equal(normalizeFormat(""), null);
  assert.equal(normalizeFormat(undefined), null);
  assert.equal(DEFAULT_FORMAT, "video");
});

test("normalizeQuality accepts only the four presets", () => {
  for (const value of ["best", "1080", "720", "480"]) {
    assert.equal(normalizeQuality(value), value);
  }

  assert.equal(normalizeQuality("2160"), null);
  assert.equal(normalizeQuality(1080), null);
  assert.equal(normalizeQuality(""), null);
  assert.equal(DEFAULT_QUALITY, "best");
});

test("videoSelector caps the height and falls back to the best stream", () => {
  assert.equal(videoSelector("best"), "bv*+ba/b");
  assert.equal(videoSelector("1080"), "bv*[height<=1080]+ba/b[height<=1080]/b");
  assert.equal(videoSelector("720"), "bv*[height<=720]+ba/b[height<=720]/b");
  assert.equal(videoSelector("480"), "bv*[height<=480]+ba/b[height<=480]/b");
});

test("buildDownloadArgs builds an MP4 download with byte progress by default", () => {
  const downloadDir = path.join("C:", "Videos", "Grab");
  const args = buildDownloadArgs({ target: "https://youtu.be/abc", downloadDir });

  assert.equal(args.at(-1), "https://youtu.be/abc");
  assert.ok(args.includes("--merge-output-format"));
  assert.equal(args[args.indexOf("-f") + 1], "bv*+ba/b");
  assert.equal(args[args.indexOf("-o") + 1], path.join(downloadDir, "%(title).140B [%(id)s].%(ext)s"));

  const template = args[args.indexOf("--progress-template") + 1];
  assert.equal(
    template,
    "GRAB_PROGRESS|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s"
  );
  assert.equal(args[args.indexOf("--print") + 1], "after_move:GRAB_FILE|%(filepath)s");
  assert.ok(!args.includes("--cookies-from-browser"));
});

test("buildDownloadArgs extracts MP3 audio and ignores the video quality", () => {
  const args = buildDownloadArgs({
    target: "https://youtu.be/abc",
    format: "audio",
    quality: "1080",
    downloadDir: "C:\\Videos\\Grab",
  });

  assert.ok(args.includes("-x"));
  assert.equal(args[args.indexOf("--audio-format") + 1], "mp3");
  assert.equal(args[args.indexOf("--audio-quality") + 1], "0");
  assert.ok(!args.includes("--merge-output-format"));
  assert.equal(args[args.indexOf("-f") + 1], "ba/b");
  assert.equal(
    args[args.indexOf("-o") + 1],
    path.join("C:\\Videos\\Grab", "%(title).140B [%(id)s] [MP3].%(ext)s")
  );
});

test("buildDownloadArgs tags non-best video files with their quality", () => {
  const args = buildDownloadArgs({
    target: "https://youtu.be/abc",
    quality: "720",
    downloadDir: "C:\\Videos\\Grab",
  });

  assert.equal(
    args[args.indexOf("-o") + 1],
    path.join("C:\\Videos\\Grab", "%(title).140B [%(id)s] [720p].%(ext)s")
  );
});

test("buildDownloadArgs forwards the selected browser cookies", () => {
  const args = buildDownloadArgs({
    target: "https://www.instagram.com/reel/abc/",
    quality: "720",
    cookiesBrowser: "edge",
    downloadDir: "C:\\Videos\\Grab",
  });

  assert.equal(args[args.indexOf("--cookies-from-browser") + 1], "edge");
  assert.equal(args[args.indexOf("-f") + 1], "bv*[height<=720]+ba/b[height<=720]/b");
});
