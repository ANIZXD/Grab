# Grab design notes

Grab is deliberately split into a browser extension and a localhost helper. This
document records why that split exists, how a request flows through the system, and
which failure modes are handled.

## Goals

- Accept a YouTube or Instagram link and save the best available video with audio.
- Accept a natural-language command such as `download <title> by <creator>` and show
  up to five YouTube results before downloading.
- Provide a toolbar popup, options page, and right-click entry point.
- Show format and quality choices, pause/resume/cancel, and an editable save folder.
- Show honest progress and errors instead of pretending a download worked.
- Keep all media, cookies, and files on the user's machine.
- Stay small enough to read and learn from: no framework, bundler, or runtime
  dependency.

## Non-goals

- Bypassing DRM, paywalls, or private access.
- Downloading playlists, channels, or entire Instagram profiles.
- Running a remote download service.
- Editing, transcoding, or uploading media after download.
- Hiding the fact that a separate helper process is required.

## Why a local helper

A Manifest V3 extension can call web APIs, but it cannot:

- reliably resolve the changing media URLs used by YouTube and Instagram;
- merge separate video and audio streams with FFmpeg;
- write a chosen filename into an arbitrary folder;
- read a browser cookie database in the way yt-dlp needs.

`yt-dlp` already handles extraction, format selection, retries, and cookies. `FFmpeg`
already handles muxing. The extension is the interface; the helper owns the operating
system work.

The tradeoff is that Grab is not a one-click store install. The helper must be running.
That is an honest boundary, and the UI states it plainly.

## Architecture

```text
┌──────────────────────────── Chrome / Edge ────────────────────────────┐
│                                                                       │
│  popup.html/js ──┐                                                    │
│  options.html/js ├── chrome.runtime.sendMessage ──┐                   │
│  context menu ───┘                                │                   │
│                                                   v                   │
│                                      background.js (service worker)   │
│                                                   │                   │
│                                                   │ fetch()           │
└───────────────────────────────────────────────────┼───────────────────┘
                                                    │
                                       http://127.0.0.1:8787
                                                    │
┌───────────────────────────────────────────────────v───────────────────┐
│ helper/server.mjs                                                     │
│                                                                       │
│  parse input ──> queue ──> spawn yt-dlp ──> parse stdout/stderr       │
│                                    │                                  │
│                                    v                                  │
│                         yt-dlp + FFmpeg                               │
│                                    │                                  │
│                                    v                                  │
│                    C:\Users\<you>\Downloads\Grab                      │
└───────────────────────────────────────────────────────────────────────┘
```

The background worker is the only extension code that talks to the helper. Popup and
options pages send messages to it. This keeps the helper URL, timeout handling, and
error formatting in one place.

## Request lifecycle

1. The popup sends `{ type: "grab:start", input }` to `background.js`.
2. The background reads `cookiesBrowser` from `chrome.storage.local`, then POSTs
   `{ input, cookiesBrowser }` to `/api/download`.
3. The helper calls `parseInput`.
   - A supported URL becomes `kind: "url"`.
   - A command becomes `kind: "search"` with a query.
4. The helper creates a job, pushes it onto the queue, and returns `202` with the public
   job immediately.
5. If no job is active, `pumpQueue` starts the next one.
6. `startJob` spawns `yt-dlp` with a fixed argument list.
7. Stdout is split into lines. Progress markers update percent/speed/ETA; a final
   `GRAB_FILE|...` marker records the exact output path.
8. When the process closes, the job becomes `done` or `error`, the active slot is
   cleared, and the next job starts.
9. While the popup is open, it asks the background for `/api/jobs` every 1.2 seconds and
   updates cards in place.

## Job state machine

```text
             enqueue
  (new) ───────────────> queued
                           │
                     pumpQueue / startJob
                           │
                           v
                        running
                        /     \
                  code 0       error / non-zero
                    │             │
                    v             v
                  done          error
```

A job is finished once. Node can emit both `error` and `close` for a failed spawn, so
`finishJob` checks `job.finished` before changing state or advancing the queue. Without
that guard, one failed spawn could start two queued jobs at the same time.

The active slot is also cleared only if it still belongs to the finishing job:

```js
if (activeJob === job) activeJob = null;
```

This matters if a later job starts before a late event arrives from an earlier child.

### Pause, resume, cancel

- **Pause** sets `job.intent = "pause"`, kills the yt-dlp process tree, and finishes the
  job as `paused`. The partial `.part` file stays on disk because yt-dlp's default
  `--continue` behavior resumes from it.
- **Resume** moves a `paused` job back to `queued`, clears its finished flag, and re-runs
  `pumpQueue`. The same job ID is reused, so the popup card keeps its identity.
- **Cancel** sets `job.intent = "cancel"`, kills the process tree, and finishes the job as
  `cancelled`. `removeOwnedFiles` then deletes every file the job created.

The `intent` field prevents double actions: a second Pause or Cancel while one is in
flight returns `409`. The `close` handler reads `intent` to decide whether the stop was
intentional or a yt-dlp failure.

### Cancel cleanup by directory diff

yt-dlp prints Windows-safe paths that can differ from the real filenames on disk — for
example `|` becomes a fullwidth character. Path-based cleanup therefore misses files.
Instead, `startJob` snapshots the download folder into `job.baseline`, and
`removeOwnedFiles` diffs the folder again to find and delete everything the job created.

## Input grammar

### URL path

1. Look for an `http://` or `https://` URL.
2. If none exists, look for a known host with no protocol, such as
   `youtu.be/abc` or `instagram.com/reel/abc`.
3. Trim trailing sentence punctuation.
4. Parse with the WHATWG `URL` class.
5. Require `http:` or `https:`.
6. Require an exact allowed hostname. Lookalikes such as
   `youtube.com.evil.example` fail.
7. Remove tracking parameters and the fragment.

Allowed hosts are:

- `youtube.com`, `www.youtube.com`, `m.youtube.com`, `music.youtube.com`
- `youtu.be`
- `youtube-nocookie.com`, `www.youtube-nocookie.com`
- `instagram.com`, `www.instagram.com`
- `instagr.am`, `www.instagr.am`

### Command path

```text
download Interstellar trailer by Warner Bros
        └──────────┬──────────┘    └────┬────┘
                 title              creator
```

- Optional leading words: `please`, `download`, `save`, `grab`.
- Optional `the video` after the command word.
- Optional trailing `please`.
- The **last** ` by ` separates title from creator, so `Stand by Me trailer by Sony`
  keeps “Stand by Me” in the title.
- Title and creator are joined into one search phrase.
- The helper runs `ytsearch5:<query>` with `--flat-playlist --dump-single-json`,
  parses up to five results, and returns them to the popup. The user picks one; the
  helper then downloads the chosen URL with the same format and quality settings.

The chooser is a deliberate choice: a search command is ambiguous, so it should not
commit to a download until the user confirms. A one-line URL is unambiguous and downloads
immediately.

### Why not trust the browser input?

Never pass raw user text to a shell. Grab uses `spawn` with an argument array, not
`exec` with a command string. A query such as `; rm -rf /` is just a search phrase; it
cannot become a second process argument.

## yt-dlp arguments

```text
--newline
--no-playlist
--no-warnings
--no-quiet
--no-simulate
--windows-filenames
--merge-output-format mp4
-f bv*+ba/b
--trim-filenames 140
--concurrent-fragments 4
--retries 3
--fragment-retries 3
--socket-timeout 20
--progress-template GRAB_PROGRESS|...
--print after_move:GRAB_FILE|%(filepath)s
-o <download-dir>/%(title).140B [%(id)s]%(qualityTag).%(ext)s
```

The `qualityTag` suffix is empty for Best video, `[480p]`/`[720p]`/`[1080p]` for other
video qualities, and `[MP3]` for audio. Tagging prevents a second download of the same
video at a different quality from overwriting the first file, because yt-dlp otherwise
skips it as "already downloaded."

- `--no-playlist` prevents a URL with a `list=` parameter from downloading a whole
  playlist.
- `bv*+ba/b` prefers the best video plus best audio, then falls back to the best
  combined format.
- `--merge-output-format mp4` asks FFmpeg for an MP4 container.
- `--print` normally implies simulation and quiet mode, so `--no-simulate` and
  `--no-quiet` keep the actual download and progress output.
- `--progress-template` produces machine-readable lines.
- `--print after_move` gives the final path after merging/remuxing.
- `--cookies-from-browser <edge|chrome>` is added only when selected in Settings.

## Queue and memory

- One active job prevents two FFmpeg merges from competing for disk and CPU.
- `jobs` is a `Map` keyed by UUID; `queue` is an array of waiting jobs.
- Jobs are pruned after two hours and capped at 50.
- Restarting the helper loses the in-memory history. Files remain.
- The helper returns only public fields, so internal parsed data and logs do not leave
  the process.

## Security model

### Network

- Bind to `127.0.0.1`, not `0.0.0.0`.
- Reject requests whose `Origin` is not `chrome-extension://` or `edge-extension://`.
- Handle CORS preflight only for allowed origins.
- No wildcard CORS header on normal responses.
- The extension has host permission only for `http://127.0.0.1:8787/*`; it does not
  request access to YouTube or Instagram pages.

Any extension can use a `chrome-extension://` origin, not just Grab. If this helper is
distributed more widely, the next hardening step is a per-install secret generated by
the helper and stored by the extension, or an allowlist of extension IDs.

### File system

- The helper creates the download directory with `mkdirSync({ recursive: true })`.
- yt-dlp writes files itself; the extension never chooses an arbitrary path.
- The save folder is controlled by `GRAB_DOWNLOAD_DIR` or defaults to
  `Downloads\Grab`. It is not user-editable from the popup.
- The filename template is fixed and trimmed.

### Process

- `spawn` with an argument array, no `shell: true`.
- `windowsHide: true` avoids console flashes from each child.
- stdout and stderr are bounded in memory (partial line buffer plus a short log tail).
- Health checks are cached for 15 seconds to avoid repeatedly spawning version
  commands.

### Cookies

Browser cookies are an explicit opt-in. yt-dlp reads them locally. The helper does not
copy, store, or transmit them. That said, cookies grant account access, so users should
only select a browser profile they trust.

## Failure handling

| Failure | Behavior |
| --- | --- |
| Helper not running | Popup shows offline banner; fetch fails with a clear message. |
| yt-dlp or FFmpeg missing | Health marks `ok: false`; UI asks for the missing tool. |
| Unsupported URL | Request rejected with `400`; no job is created. |
| Spawn fails | `error` finishes the job once; `close` is ignored by the guard. |
| yt-dlp exits non-zero | Job shows the last useful stderr lines. |
| Output path unknown | Helper falls back to the newest file changed after the job started, then to a file matching the video ID. |
| Pause on a queued job | Rejected with `409`; wait until it starts. |
| Resume on a non-paused job | Rejected with `409`. |
| Cancel twice | Rejected with `409`; the first cancel wins. |
| Search returns nothing | Popup shows the parse error instead of creating a job. |
| User closes helper | Active process ends with the helper; UI goes offline. |
| Port 8787 already used | Helper prints a clear error and exits. |
| Duplicate search match | Popup shows five results; you pick one. |
| Browser tab reload | No extension context is needed; downloads run in the helper. |

## UI decisions

- **Popup first.** The common action is one paste and one Enter.
- **Queue visible immediately.** The popup does not wait for a full download to close.
- **Keyed job cards.** Polling updates existing DOM nodes instead of rebuilding the list,
  so progress transitions do not flash every second.
- **Text, not just color.** Statuses say Queued/Downloading/Saved/Failed, which helps
  color-blind users and screen readers.
- **Options page is a setup surface.** It explains the helper boundary instead of
  hiding it behind a spinner.

## Verification

Performed on 2026-11-08 with Edge, Node 24.21.0, yt-dlp 2026.10.26, and FFmpeg 9.0.2:

- `npm test` — **29/29** tests.
- `npm run check` — **12/12** scripts, manifest, icons, and HTML references.
- Integration test verifies CORS rejection, allowed extension origin, preflight, invalid
  input, unknown job, three queued spawn failures, invalid presets, folder settings, and
  finished-job action errors.
- `/api/health` returned both tools ready.
- A real YouTube download produced a 19-second MP4 using the final `GRAB_FILE` marker.
- Popup invalid-link handling returned the expected error and did not create a job.
- Enter-key submission of `download Me at the zoo` created a search job, picked the
  first result, and reached **Saved**.
- The context-menu handler was dispatched through the extension's service worker and
  produced a completed download and a `↓` badge.
- Options save/restore of the cookie choice, folder move, and helper re-check were
  exercised.
- **Search chooser** verified: `download Interstellar trailer by Warner Bros` showed five
  results with title, channel, and duration; clicking one downloaded it.
- **Pause / resume** verified: paused at 2.1 MB, partial `.part` kept, resumed, finished
  at the exact disk size.
- **Cancel** verified: partial files removed, job marked cancelled, folder clean.
- **Format and quality** verified: `[480p]`, `[720p]`, and `[MP3]` tags appear in saved
  filenames; Best stays untagged.

Not yet verified:

- Instagram downloads with a live signed-in cookie source.
- The native browser context menu surface itself (registration and handler work when
  dispatched; browser chrome is not part of page automation).
- Very large files and long-running progress on this machine.

## Future choices

- Search chooser for multiple results.
- Persist job history in the helper (or a small SQLite/JSON store).
- Add subtitle/audio-only modes.
- Add per-job cancel.
- Add a helper-generated token and lock CORS to one extension ID.
- Package the helper as a signed tray app so users do not need a terminal window.
