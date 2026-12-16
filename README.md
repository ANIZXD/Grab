# Grab

Grab is a Chrome/Edge extension that downloads YouTube and Instagram videos from a
pasted link, a right-click menu, or a short command such as
**“download Interstellar trailer by Warner Bros.”**

It is two small programs working together:

1. a Manifest V3 extension for the interface;
2. a local Node helper that runs `yt-dlp` and `FFmpeg` on your machine.

![Grab popup](docs/popup.png)

## What it does

- **Exact links** — paste a YouTube, YouTube Music, YouTube Shorts, youtu.be, or
  Instagram link.
- **Short commands** — `download <title> by <creator>` searches YouTube and you
  pick from up to five results.
- **Right-click** — choose **Download with Grab** on a page, link, or video.
- **Format and quality** — Video MP4 at Best/1080p/720p/480p, or Audio MP3.
- **Pause, resume, cancel** — keep a partial file and continue later, or stop and
  clean up before it finishes.
- **Visible queue** — downloads run one at a time with progress, speed, and errors.
- **Local only** — no Grab account, cloud service, or analytics. Files land in
  `C:\Users\<you>\Downloads\Grab` by default, and you can move the folder in Settings.
- **Optional browser cookies** — when Instagram requires a sign-in, yt-dlp can read
  cookies from Edge or Chrome.

![Grab setup](docs/setup.png)

## Why there is a helper

A Chrome extension is deliberately boxed in. It cannot run `ffmpeg`, write arbitrary
files outside its download permissions, or reliably resolve YouTube/Instagram media
URLs that change constantly.

`yt-dlp` already solves the hard media problem, and `FFmpeg` already solves the merge
problem. Grab gives those tools a clean local interface instead of pretending the
browser can do their job. The extension talks to `http://127.0.0.1:8787`, and that
helper listens only on localhost.

## Requirements

- Windows 10/11 (the helper also runs on macOS/Linux manually).
- Chrome or Edge with extension developer mode.
- Node.js 20 or newer.
- `yt-dlp` and `FFmpeg` available in `PATH`.

This machine already has:

- Node `v24.21.0`
- yt-dlp `2026.10.26`
- FFmpeg `9.0.2`

## Run it

### 1. Start the helper

Double-click **`start-helper.cmd`** in `C:\Users\ay660\grab`.

Keep the black window open while you download. It prints the localhost address and the
download folder. Closing the window stops downloads.

You can also start it from a terminal:

```powershell
cd C:\Users\ay660\grab
npm start
```

### 2. Load the extension

1. Open `chrome://extensions` or `edge://extensions`.
2. Turn on **Developer mode**.
3. Choose **Load unpacked**.
4. Select `C:\Users\ay660\grab\extension`.
5. Pin **Grab** to the toolbar.

Reload the extension from the extensions page after changing extension files. The
helper does not need to reload for extension changes.

### 3. Download

- Paste a link and press **Enter**.
- Or type a command and press **Enter**.
- Or right-click a YouTube/Instagram page, link, or video and choose
  **Download with Grab**.
- Open **Settings** for the cookie source and connection status.

## Commands

| Input | What happens |
| --- | --- |
| `https://youtu.be/BaW_jenozKc` | Downloads that exact video. |
| `youtube.com/watch?v=...` | Protocol is added automatically. |
| `https://www.instagram.com/reel/...` | Downloads the Instagram reel. |
| `download Interstellar trailer by Warner Bros` | Searches YouTube, shows five results, and waits for you to pick one. |
| `save Dune part two please` | Searches YouTube for “Dune part two” and waits for a pick. |
| `download Stand by Me trailer by Sony Pictures` | Uses the **last** “by” as the creator separator. |

Supported hosts are YouTube (`youtube.com`, `youtu.be`, `m.youtube.com`,
`music.youtube.com`, `youtube-nocookie.com`) and Instagram (`instagram.com`,
`instagr.am`). Other links are rejected before yt-dlp sees them.

Tracking parameters such as `si`, `feature`, `igsh`, and URL fragments are stripped.
Downloaded files use `title [video-id].ext` and are capped at 140 characters. Best
video keeps no tag; 1080p/720p/480p add `[1080p]`/`[720p]`/`[480p]` so different
qualities do not overwrite each other; audio adds `[MP3]`.

## Queue behavior

- Jobs are accepted immediately and return a job ID.
- Only one yt-dlp process runs at a time.
- The next job starts when the current one finishes, fails, or cannot spawn.
- **Pause** stops yt-dlp and keeps the partial `.part` file. **Resume** re-queues the
  same job so yt-dlp continues from the partial file.
- **Cancel** stops yt-dlp and removes every partial file the job created.
- The popup polls every 1.2 seconds while it is open.
- Finished jobs stay visible for two hours (up to 50 jobs in memory).
- Restarting the helper clears the history, not the downloaded files.

## Instagram cookies

Public videos usually need no cookies. For private or login-gated Instagram content:

1. Sign in to Instagram in Edge or Chrome.
2. Open Grab **Settings**.
3. Choose **Read from Microsoft Edge** or **Read from Google Chrome**.
4. Save, then start the download again.

yt-dlp reads the browser cookie database locally. Grab never uploads cookies. If the
browser holds a lock on the database, close the browser or choose the other browser.

## Project map

```text
grab/
├─ extension/              Chrome/Edge UI and service worker
│  ├─ manifest.json        permissions and entry points
│  ├─ background.js        context menu + helper API client
│  ├─ popup.html/js/css    input, queue, progress
│  ├─ options.html/js      cookies, folder, helper setup
│  ├─ styles/base.css      shared visual language
│  └─ icons/               toolbar icons
├─ helper/
│  ├─ server.mjs           localhost HTTP API, queue, yt-dlp process
│  └─ lib/parse.mjs        URL and command parsing (unit tested)
├─ tests/parse.test.mjs    15 parser tests
├─ tests/server.test.mjs   helper security and queue integration test
├─ scripts/check.mjs       syntax + manifest/file checks
├─ scripts/make-icons.ps1  regenerates the PNG icons
├─ start-helper.cmd        Windows launcher
├─ docs/DESIGN.md          architecture and tradeoffs
├─ docs/LEARNING.md        what / why / where / how / what-if guide
├─ docs/popup.png
└─ docs/setup.png
```

## Helper API

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Tool versions, port, queue size, save folder. |
| `GET` | `/api/jobs` | Last 20 jobs, newest first. |
| `GET` | `/api/jobs/:id` | One job. |
| `POST` | `/api/download` | `{ input, cookiesBrowser, format, quality }` → queued job. |
| `POST` | `/api/jobs/:id/pause` | Stop yt-dlp and keep the partial file. |
| `POST` | `/api/jobs/:id/resume` | Re-queue a paused job. |
| `POST` | `/api/jobs/:id/cancel` | Stop and remove partial files. |
| `POST` | `/api/settings` | `{ downloadDir }` — move the save folder. |
| `POST` | `/api/open-folder` | Opens the download folder. |

The helper accepts only `chrome-extension://` and `edge-extension://` origins. It
binds to `127.0.0.1`, so other machines on the network cannot reach it.

## Verify the build

```powershell
cd C:\Users\ay660\grab
npm test
npm run check
```

Current status:

- `npm test` — **29/29** tests pass.
- `npm run check` — **12/12** scripts pass syntax checks; manifest and HTML references
  resolve.
- Helper integration tests cover origin blocking, CORS preflight, invalid input, unknown
  jobs, three queued spawn failures, invalid presets, folder settings, and finished-job
  action errors.
- Helper `/api/health` reports yt-dlp and FFmpeg ready.
- Live download verified: `Me at the zoo` → 19 s MP4 in
  `C:\Users\ay660\Downloads\Grab`.
- Popup link submission, Enter-key submission, invalid-link error, search command, job
  progress, and saved-file display verified in a loaded unpacked extension.
- Context-menu handler dispatched through the extension service worker and downloaded a
  real video; the badge changed to `↓`.
- Options cookie save/restore and helper re-check verified.
- **Search chooser** verified: `download Interstellar trailer by Warner Bros` shows five
  results with title, channel, and duration; clicking one downloads it.
- **Pause / resume** verified: paused at 2.1 MB, partial `.part` kept, resumed, finished
  at the exact disk size.
- **Cancel** verified: partial files removed, job marked cancelled, folder clean.
- **Format and quality** verified: `[480p]`, `[720p]`, and `[MP3]` tags appear in saved
  filenames; Best stays untagged.

Not yet verified with live accounts:

- private Instagram downloads with browser cookies;
- the native right-click menu surface itself (the handler is verified, but the browser's
  menu chrome is not part of normal page automation).

## Troubleshooting

**Helper is offline**
Start `start-helper.cmd`. Then press **Retry** in the popup or **Check helper** in
Settings. If the port is already in use, another helper window is probably open.

**Tools missing**
Run `yt-dlp --version` and `ffmpeg -version` in a terminal. If either fails, fix `PATH`
and restart the helper. The helper checks both for every connection.

**Instagram says login is required**
Choose a cookie source in Settings and restart the download. Keep the browser signed
in to the account that can view the reel.

**Search picked the wrong video**
Type a more specific query, or paste the exact link. The current MVP always chooses the
first YouTube result so a command completes in one action.

**A download fails halfway**
Open the popup. The failed card shows the last useful lines from yt-dlp. The helper
window also prints the full process output.

**The extension changed but the popup looks old**
Open the extensions page and press the reload icon on Grab, then reopen the popup.

## Known limitations

- **YouTube breaks periodically.** YouTube changes its player signature regularly; when
  a download fails, update yt-dlp first — `yt-dlp -U` for the standalone binary, or
  `pip install -U yt-dlp`. Grab is a thin interface over yt-dlp, so it moves at yt-dlp's
  pace.
- **Instagram usually needs cookies.** Sign-in-walled posts fail until you enable
  "read cookies from browser" in Settings.
- **Windows is the tested path.** The helper runs on macOS/Linux manually, but the
  install scripts are Windows only.
- **One download at a time.** Deliberate: parallel jobs on one yt-dlp process were less
  reliable, and the queue makes pause/resume predictable.

## Rights and limits

Grab does not bypass DRM or paid access. It downloads media that yt-dlp can already
access with your connection/cookies. Download only what you have permission to keep,
and follow the platform's terms and the creator's rights.

## Learning notes

The code is intentionally small and dependency-free. If you want to understand it
rather than just run it, read [docs/LEARNING.md](docs/LEARNING.md). It explains each
layer with **what / why / where / how / what-if** sections. For the architecture and
security decisions, read [docs/DESIGN.md](docs/DESIGN.md).
