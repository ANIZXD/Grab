import path from "node:path";

export const DEFAULT_FORMAT = "video";
export const DEFAULT_QUALITY = "best";
export const FORMATS = new Set(["video", "audio"]);
export const QUALITIES = new Set(["best", "1080", "720", "480"]);

export function normalizeFormat(value) {
  return FORMATS.has(value) ? value : null;
}

export function normalizeQuality(value) {
  return QUALITIES.has(value) ? value : null;
}

export function videoSelector(quality) {
  const limit = quality === "best" ? 0 : Number(quality);
  if (!limit) return "bv*+ba/b";
  return `bv*[height<=${limit}]+ba/b[height<=${limit}]/b`;
}

export function buildDownloadArgs({
  target,
  format = DEFAULT_FORMAT,
  quality = DEFAULT_QUALITY,
  cookiesBrowser = "none",
  downloadDir,
}) {
  const qualityTag =
    format === "audio" ? " [MP3]" : quality === "best" ? "" : ` [${quality}p]`;

  const args = [
    "--newline",
    "--no-playlist",
    "--no-warnings",
    "--no-quiet",
    "--no-simulate",
    "--windows-filenames",
    "--trim-filenames",
    "140",
    "--concurrent-fragments",
    "4",
    "--retries",
    "3",
    "--fragment-retries",
    "3",
    "--socket-timeout",
    "20",
    "--progress-template",
    [
      "GRAB_PROGRESS",
      "%(progress._percent_str)s",
      "%(progress._speed_str)s",
      "%(progress._eta_str)s",
      "%(progress.downloaded_bytes)s",
      "%(progress.total_bytes)s",
      "%(progress.total_bytes_estimate)s",
    ].join("|"),
    "--print",
    "after_move:GRAB_FILE|%(filepath)s",
    "-o",
    path.join(downloadDir, `%(title).140B [%(id)s]${qualityTag}.%(ext)s`),
  ];

  if (format === "audio") {
    args.push("-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0");
  } else {
    args.push("--merge-output-format", "mp4", "-f", videoSelector(quality));
  }

  if (cookiesBrowser !== "none") {
    args.push("--cookies-from-browser", cookiesBrowser);
  }

  args.push(target);
  return args;
}
