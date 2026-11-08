# Learning Grab

This is the “teach me the code” companion to Grab. Each section follows the same five
questions:

- **What** is this piece?
- **Why** does it exist?
- **Where** does it live?
- **How** does it work?
- **What if** we changed it?

You do not need to memorize anything. Read one layer, open that file, change one small
thing, and run the checks. That loop is how the code becomes yours.

---

## 0. The mental model

Grab is not one program. It is two programs with different jobs.

```text
Browser extension                    Local helper
-----------------                    ------------
draws the popup                      listens on localhost
captures input                       validates and queues work
shows progress                       runs yt-dlp and FFmpeg
stores one setting                   writes the video file
```

The browser is good at interfaces and permissions. It is bad at long-running native
processes. Node is good at processes and files. It is bad at being a browser panel. Grab
uses each for what it is good at.

The boundary is HTTP:

```js
fetch("http://127.0.0.1:8787/api/download", { method: "POST", ... })
```

That URL is the contract. Once you understand the request and the response, you can
replace either side.

**What if** we put everything in the extension? YouTube/Instagram extraction and FFmpeg
would be unreliable or impossible in the extension sandbox. **What if** we put
everything in the helper? You would need a separate desktop UI and lose the browser
context menu. The split is a feature.

---

## 1. The manifest: the extension's identity card

**Where:** `extension/manifest.json`

### What

Manifest V3 is the JSON file Chrome/Edge read before loading any extension code. It
declares the extension name, version, permissions, background worker, popup, options
page, and icons.

### Why

The browser does not trust code just because it is on disk. The manifest is an explicit,
reviewable list of capabilities. Users can see it, stores can inspect it, and the
browser can enforce it.

### How

```json
{
  "manifest_version": 3,
  "background": {
    "service_worker": "background.js",
    "type": "module"
  },
  "permissions": ["storage", "contextMenus", "tabs", "activeTab", "clipboardRead"],
  "host_permissions": ["http://127.0.0.1:8787/*"],
  "action": { "default_popup": "popup.html" },
  "options_ui": { "page": "options.html", "open_in_tab": true }
}
```

- `service_worker` is the extension's background process. It starts when needed and can
  be stopped by the browser.
- `"type": "module"` lets the worker use `import`/`export`.
- `storage` keeps the cookie choice.
- `contextMenus` adds **Download with Grab** to the right-click menu.
- `tabs` and `activeTab` are available for tab-related context menu work.
- `clipboardRead` lets the **Paste** button read clipboard text after a click.
- `host_permissions` allows `fetch` to the local helper. It does **not** grant access to
  YouTube or Instagram pages.

### What if

- **Add a new platform?** Add its host to the helper allowlist. You do not need page
  permissions, because yt-dlp downloads it outside the browser.
- **Change the port?** The manifest's host permission, `background.js`,
  `helper/server.mjs`, and UI copy must all agree.
- **Remove `clipboardRead`?** The Paste button fails; Ctrl+V in the textarea still works.
- **Forget an icon file?** `npm run check` fails because it verifies every manifest path.

The permission list is intentionally short. Every permission removed makes the
extension easier to trust.

---

## 2. The popup: HTML, CSS, JavaScript

**Where:** `extension/popup.html`, `styles/base.css`, `styles/popup.css`, `popup.js`

### 2.1 HTML is meaning, not just boxes

The popup has landmarks and labels:

```html
<header>...</header>
<section aria-labelledby="composerTitle">...</section>
<label class="sr-only" for="input">Video link or download command</label>
<textarea id="input"></textarea>
<div id="jobList" class="job-list"></div>
```

- The label is visually hidden with `.sr-only` but still announced by a screen reader.
- `aria-live="polite"` on the status messages lets assistive tech hear updates without
  interrupting.
- The queue itself is **not** `aria-live`. Its percent changes every second, which would
  become noise. The toast announces the important transitions.

### 2.2 CSS tokens keep the visual language consistent

**Where:** `extension/styles/base.css`

```css
:root {
  --accent: #d7ff75;
  --surface: #0f130f;
  --line: #2a352a;
  --muted: #93a094;
  --font: "Segoe UI", "Aptos", system-ui, sans-serif;
}
```

The page-specific CSS uses those tokens instead of inventing new colors. A token is a
variable for design decisions. It makes a redesign a one-file change.

The popup is a fixed-width surface (`372px`) because browser action popups need a
predictable size. The options page is responsive because it opens in a normal tab.

Focus states use `:focus-visible`, so keyboard users get a clear outline without a
permanent outline around every mouse click.

### 2.3 JavaScript starts when the module loads

```js
const els = { input: document.getElementById("input"), ... };

async function init() {
  bindEvents();
  await Promise.all([checkHealth(), refreshJobs()]);
  pollTimer = setInterval(() => refreshJobs(), 1200);
  healthTimer = setInterval(() => checkHealth({ quiet: true }), 8000);
}

init();
```

Key ideas:

- `document.getElementById` finds an element once and stores it. Repeating lookups
  everywhere is slower and easier to mistype.
- `bindEvents` registers all listeners in one place.
- `Promise.all` starts the health and queue requests at the same time instead of waiting
  for one to finish before starting the other.
- `setInterval` repeats work. Polling is simple and robust for a local tool. A WebSocket
  would be more efficient, but it would add reconnection logic for very little benefit.

### 2.4 Submitting with Enter

```js
els.input.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  submitDownload();
});
```

- `event.preventDefault()` stops Enter from inserting a newline.
- `Shift+Enter` still inserts a newline for a multi-line command.
- `event.isComposing` protects users typing with an IME (for example, Japanese input).
  Submitting in the middle of a composition would send incomplete text.

### 2.5 Keyed rendering

The popup polls every 1.2 seconds. If it called `jobList.replaceChildren()` every time,
the cards would be destroyed and recreated, progress bars would restart, and text
selection would be lost.

Instead:

```js
const jobNodes = new Map();

for (const job of jobs) {
  let node = jobNodes.get(job.id);
  if (!node) {
    node = createJobNode();
    jobNodes.set(job.id, node);
  }
  updateJobNode(node, job);
  els.jobList.append(node);
}
```

This is a tiny version of what React does with keys. The `job.id` is the identity. The
same DOM node is reused, so its CSS transition (“Saved” state, progress width) stays
continuous.

### What if

- **The helper is offline?** `checkHealth` catches the failed fetch, sets the pill to
  “Offline,” and reveals a banner with Retry.
- **The user submits a bad link?** The helper returns `{ ok: false, error }`, and the
  message appears under the input in coral.
- **There are 20 jobs?** `.job-list` has `max-height: 236px` and scrolls.
- **The popup closes mid-download?** The helper keeps running. Reopening the popup fetches
  the current state.
- **The browser stops the service worker?** The next `sendMessage` wakes it. Chrome does
  this automatically for event-driven workers.
- **The user clicks Pause twice?** The second click is disabled because `job.action` is
  set, and the helper returns `409` if the message arrives again.

### Job cards

Each card is built once and then updated in place:

```js
card.append(top, track, meta, actions);
card.refs = { kind, label, percent, bar, state, detail, actions, toggle, cancel };
```

The action buttons are part of the node, not recreated on every poll. `updateJobNode`
hides or enables them based on state:

- **Pause** shows on a running job, and becomes **Resume** on a paused job.
- **Cancel** shows on queued, running, and paused jobs.
- Both buttons are disabled while an action is in flight, so a double click cannot
  queue two stops.

---

## 3. The background worker: the extension's switchboard

**Where:** `extension/background.js`

### What

The service worker receives messages from the popup and options page, calls the helper,
and handles the context menu.

### Why

If every page talked to the helper directly, the helper URL, timeouts, JSON parsing, and
error messages would be duplicated. The background worker is one place to keep the
contract.

It also owns browser-level events such as `chrome.contextMenus.onClicked`.

### How

```js
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "grab:health") {
    helperFetch("/api/health", {}, 5000)
      .then((data) => sendResponse({ ok: true, health: data }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true; // keep the response channel open for the async work
  }
});
```

`return true` is the crucial line. Most `onMessage` handlers return immediately. If you
need to answer later, you must tell Chrome to keep the channel open. Forget it, and the
sender gets `undefined`.

`helperFetch` wraps `fetch` with:

- a JSON body parse;
- an HTTP status check;
- an `AbortController` timeout;
- `cache: "no-store"` because job state must be fresh.

### The context menu

```js
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "grab-download") return;
  const input = info.linkUrl || info.srcUrl || info.pageUrl || tab?.url;
  await startDownload(input);
});
```

The order matters: a right-click on a link should grab the link, not the page. A
right-click on a video should grab the video source. Otherwise the page URL is the
fallback.

If the helper is offline or rejects the page, the badge shows `!`. The failed job also
appears in the popup queue, where the error is readable.

### What if

- **Add a “cancel” button?** Add a `grab:job-action` message and a
  `POST /api/jobs/:id/cancel` route. Kill the child, guard the close handler so a
  cancelled job stays cancelled, and clean up partial files. Pause and resume use the
  same route with different verbs.
- **Add notifications?** Request the `notifications` permission and call
  `chrome.notifications.create` when a job finishes. The helper would need to push or
  the popup would need a longer-lived poll.
- **Avoid the helper URL being hardcoded?** Store it in `chrome.storage` and add it to
  `host_permissions`. But the manifest is static, so a user-chosen port needs careful
  validation.
- **Two popup windows submit at once?** Both messages reach the same helper queue, so
  they are serialized. The background worker does not need its own lock.

---

## 4. The local HTTP helper

**Where:** `helper/server.mjs`

### What

A Node `http.createServer` process with five routes, an in-memory job map, a queue, and
child-process management.

### Why

This is the only part that needs native access. Keeping it local means:

- no hosting bill;
- no media upload;
- no account system;
- no third-party server that could log links or cookies.

### How

```js
const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    sendJson(req, res, 500, { ok: false, error: error.message });
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Listening: http://127.0.0.1:${PORT}`);
});
```

- `127.0.0.1` means “this computer only.” `0.0.0.0` would expose the helper to the local
  network.
- `handle` is `async`, so routes can await health checks or request bodies. A rejected
  promise is caught and turned into a JSON error.
- Every response sets `Content-Type`, `Cache-Control: no-store`, and `Vary: Origin`.

### CORS

A browser page on `chrome-extension://...` is a different origin from
`http://127.0.0.1:8787`. The helper must explicitly allow it:

```js
function isAllowedOrigin(origin) {
  return !origin ||
    origin.startsWith("chrome-extension://") ||
    origin.startsWith("edge-extension://");
}
```

A normal website cannot read the response because its `Origin` fails this check. The
preflight `OPTIONS` request is also handled only for allowed origins.

### Reading a request body

`readJson` collects chunks, rejects bodies over 32 KB, and parses JSON. Why the limit?
Without one, a local client could send an enormous body and exhaust memory. The helper is
small, but “localhost” is not the same as “trusted.”

### Status codes

- `200` — health, jobs, open folder.
- `202` — download accepted and queued.
- `400` — bad input/JSON.
- `403` — disallowed origin.
- `404` — unknown job or route.
- `500` — unexpected server error.

Status codes let the extension distinguish “you typed something wrong” from “the helper
crashed.”

### What if

- **The helper is already running on port 8787?** Node emits `EADDRINUSE`; the launcher
  prints that another window may be open.
- **A download takes ten minutes?** The POST returns immediately with a job ID. The HTTP
  request is not held open. The popup polls the job endpoint.
- **The user wants a history after restart?** Write jobs to a JSON file or SQLite before
  replying, and load that file on startup.
- **The helper should be a tray app?** Keep `server.mjs` as the engine and add a native
  shell that starts it. The extension contract does not change.

---

## 5. Parsing: the first line of defense

**Where:** `helper/lib/parse.mjs`, `tests/parse.test.mjs`

### What

Two pure functions do most of the thinking:

- `parseInput(raw)` returns either a URL target or a search target.
- `normalizeAllowedUrl(raw)` validates and cleans a URL.

A pure function depends only on its arguments and returns a value. It has no network,
files, or DOM. That makes it easy to test and safe to reuse.

### Why an allowlist?

A denylist (“block evil.com”) is endless. An allowlist (“only these hosts”) is finite.
Grab wants exactly YouTube and Instagram, so anything else is a mistake or an attack.

### How the URL check works

```js
const url = new URL(raw);
if (!["http:", "https:"].includes(url.protocol)) return error;
if (!ALLOWED_HOSTS.has(url.hostname.toLowerCase())) return error;
```

The WHATWG `URL` parser handles ports, case, encoded characters, and query strings
correctly. Do not try to validate URLs with one clever regex; parsers are better at it.

Lookalike hosts fail because `hostname` must match exactly:

```text
youtube.com              allowed
www.youtube.com          allowed
youtube.com.evil.test    rejected
evil.test/youtube.com    rejected
```

### How the command works

```js
const by = query.match(/^(.+)\s+by\s+(.+)$/i);
if (by) query = `${by[1]} ${by[2]}`;
```

Greedy `.+` finds the **last** ` by `, so “Stand by Me trailer by Sony” keeps the title
intact. The search query becomes “Stand by Me trailer Sony”.

Then the helper decides what happens next:

- A URL becomes a download immediately.
- A search becomes a chooser. The helper runs `ytsearch5:<query>` with
  `--flat-playlist --dump-single-json`, parses up to five results with title, channel,
  duration, and thumbnail, and returns them. The popup shows the chooser; the user picks
  one; the helper then downloads the chosen URL with the same format and quality.

`ytsearch5:` is a yt-dlp pseudo-URL that searches YouTube. The flat variant returns
metadata without downloading, which is what a chooser needs.

### What if

- **Add Vimeo?** Add `vimeo.com` to `ALLOWED_HOSTS`, add a test, and update the error
  copy. No other code should need to change.
- **Show five results instead of one?** Already done. The chooser is in
  `helper/server.mjs` (`searchHandler`) and `extension/popup.js`. The second request
  still uses the chosen URL, so the download path is unchanged.
- **Support a playlist?** Remove `--no-playlist` and change the output template to
  include the playlist index. The queue and file naming need a plan.
- **Support `download <title> from <creator>`?** Add a second pattern, but be careful:
  “from” also appears in normal titles. The last-separator rule is a good default.

---

## 6. Starting a process safely

**Where:** `helper/server.mjs` (`startJob`)

### What

`spawn` launches `yt-dlp` as a child process and gives us streams for stdout, stderr,
and exit status.

### Why not `exec`?

`exec` builds a shell command string. A title containing `&`, `|`, or `;` could become a
shell operator. `spawn` with an array passes each argument directly to the process:

```js
spawn("yt-dlp", ["--no-playlist", url], { windowsHide: true });
```

There is no shell to reinterpret the URL or title. This is a security boundary and also
avoids quoting bugs on Windows.

### How output becomes UI

Network data arrives in chunks, not lines. A chunk can end in the middle of a line:

```js
outBuffer += chunk;
const lines = outBuffer.split(/\r?\n/);
outBuffer = lines.pop() || "";   // keep the incomplete tail
for (const line of lines) parseProgress(job, line);
```

`\r?\n` handles both Unix and Windows line endings. The leftover tail is processed when
the stream closes.

Progress lines look like:

```text
GRAB_PROGRESS| 42.3%| 1.20MiB/s|00:12
```

The final path looks like:

```text
GRAB_FILE|C:\Users\you\Downloads\Grab\Title [id].mp4
```

A marker is more reliable than guessing from `[download] Destination:` because a
video+audio job downloads two intermediate files and then merges them.

### The double-finish guard

If the executable is missing, Node emits an `error` event and then a `close` event. Both
handlers used to call `finishJob`, which could advance the queue twice. The `finished`
flag fixes it:

```js
if (job.finished) return;
job.finished = true;
if (activeJob === job) activeJob = null;
```

This is a general lesson: **events from the outside world are not guaranteed to arrive
once or in a convenient order.** Make state transitions idempotent.

### What if

- **yt-dlp hangs?** Add a timeout and kill the child after, say, 30 minutes. Be careful:
  large downloads are legitimately slow.
- **The user wants cancel?** Set `job.intent = "cancel"`, call `stopProcessTree`, and
  finish the job as `cancelled`. The `close` event reads `intent` and does not overwrite
  the state. Pause works the same way with `intent = "pause"`.
- **Cancel leaves files behind?** yt-dlp prints Windows-safe paths that can differ from
  the real filenames on disk. The helper snapshots the download folder at job start and
  diffs it on cancel, so every partial file the job created is removed.
- **Progress is wrong for two-stream downloads?** Track the current phase and show
  “video 40%” / “audio 80%” / “merging.” The current UI uses one bar for simplicity.
- **The output path is missing?** `findNewestFile(job.startedAt)` scans the folder for a
  new non-partial file. `findFileByVideoId` then looks for a file containing the video
  ID, which catches the case where yt-dlp skipped an already-downloaded file. Both are
  fallbacks; the primary mechanism is the `GRAB_FILE` marker.

---

## 7. The queue: a tiny state machine

**Where:** `helper/server.mjs`

The queue is intentionally not a library. It is three values:

```js
const jobs = new Map();
const queue = [];
let activeJob = null;
```

- `enqueue` stores the job and pushes it.
- `pumpQueue` does nothing if a job is active; otherwise it shifts the next job.
- `finishJob` clears the active slot and calls `pumpQueue` again.

A state machine is just a rule for what can happen next. Here:

```text
queued -> running -> done
                  -> error
```

There is no path from `done` back to `running`, and a job cannot be in the queue and
active at the same time. Writing those rules down prevents duplicate work.

Pause and resume add two more transitions:

```text
paused ──resume──> queued
```

A paused job is not active and not in the queue. Resume re-queues it and clears the
finished flag, so the same job ID can run again. Cancel is terminal: a cancelled job
cannot be resumed, and a second cancel returns `409`.

**What if** we allow two downloads at once? Remove the single `activeJob` guard and track
a `Set` of active jobs, or run a small worker pool. Also add per-job resource limits:
two FFmpeg merges can turn a fast download into a slow one.

---

## 8. Settings: one value, one source of truth

**Where:** `extension/background.js`, `extension/options.js`, `helper/server.mjs`

Two settings live in different stores and must stay in sync:

- `cookiesBrowser` in `chrome.storage.local` — chosen on the options page, sent with
  every download request.
- `downloadDir` in `helper/data/settings.json` — edited on the options page, persisted
  by the helper. `GRAB_SETTINGS_FILE` overrides the path and `GRAB_DOWNLOAD_DIR`
  overrides the startup value, which is how tests sandbox the folder.

The options page validates both before saving: the folder must be an absolute path, and
the cookie choice must be one of `none`, `edge`, or `chrome`. Values from storage are
untrusted too: a user or another tool could edit them. Validate at the boundary where
the value is used, not only at the UI.

**What if** we add more settings? Keep a `DEFAULT_SETTINGS` object and a `cleanSettings`
function. Do not scatter defaults across files. If a setting changes behavior in the
helper, it must be sent with the download request.

---

## 9. Testing: what to test and why

**Where:** `tests/parse.test.mjs`, `scripts/check.mjs`

### Unit tests

The parser is the riskiest pure logic: host validation, protocol handling, command
grammar, tracking parameters. The tests cover happy paths and attacks:

```js
assert.equal(parseInput("https://youtube.com.evil.example/watch?v=abc").ok, false);
assert.equal(parseInput("youtu.be/BaW_jenozKc?si=tracking").url, "https://youtu.be/BaW_jenozKc");
```

Run them with:

```powershell
npm test
```

Node's built-in test runner is enough. No Jest, no config, no dependency tree.

### Build checks

`scripts/check.mjs` does three things:

1. `node --check` every `.js`/`.mjs` file for syntax errors.
2. Parses `manifest.json` and verifies every referenced entry point and icon exists.
3. Reads extension HTML and verifies every local `href`/`src` file exists.

This catches the most common “why won't the extension load?” problems before you open
the browser.

### Manual integration tests

Automation is poor at native browser chrome and real account flows. Test these by hand:

- Start the helper, open the popup, and confirm **Ready**.
- Paste a 15–30 second public YouTube link.
- Confirm a file appears in `Downloads\Grab` and plays with audio.
- Queue two downloads and confirm they run one after the other.
- Try an unsupported link and confirm no job is created.
- Right-click a YouTube link and choose **Download with Grab**.
- For Instagram, sign in and test public, then private, content.

### What if a test fails?

Do not “fix” the assertion first. Ask:

- Is the input what I think it is?
- Is the failure in parsing, messaging, the helper, or yt-dlp?
- What is the smallest reproducible input?

`console.log` in the helper is visible in the helper window. Extension errors are visible
in the popup's DevTools (`Right-click → Inspect`) and the service worker's DevTools on the
extensions page.

---

## 10. Security in one page

Grab touches three sensitive things: URLs, cookies, and child processes.

1. **URLs** are parsed by `new URL`, checked against an exact host allowlist, and passed
   as a single `spawn` argument. No shell.
2. **Cookies** are opt-in. yt-dlp reads a browser profile locally. Grab does not upload
   or persist them.
3. **The helper** binds to `127.0.0.1` and allows only extension origins. Any local
   program can still call localhost; the Origin check protects against websites, not
   against malware already on the machine.
4. **The extension** requests only `localhost` host access. It does not inject scripts
   into YouTube or Instagram.
5. **Files** are written under one configured folder using a fixed filename template.

The biggest future hardening step is a shared secret between the exact extension ID and
the helper. That prevents a different extension origin from queuing downloads.

---

## 11. What-if projects (practice)

Try one at a time. Each is small enough to finish in a session.

### A. Add a new allowed host (easy)

Add Vimeo to `ALLOWED_HOSTS`, add a test, update the UI copy. You will learn how far a
small allowlist change travels.

### B. Add audio-only mode (medium) — DONE

The Audio MP3 preset is in `helper/lib/formats.mjs`: `-x --audio-format mp3
--audio-quality 0`, `-f ba/b`, and a `[MP3]` quality tag. The popup exposes it as a
format toggle alongside Video MP4.

### C. Add cancel (medium) — DONE

`POST /api/jobs/:id/cancel` sets `job.intent = "cancel"`, calls `stopProcessTree`, and
finishes the job as `cancelled`. Pause and resume share the same route with different
verbs. The popup shows Pause/Resume/Cancel buttons on every job card.

### D. Persist history (medium)

Write a `jobs.json` after each state change, load it on boot, and expire old entries.
You will meet concurrency: two writes from two events can overwrite each other. A queue
or atomic rename is needed.

### E. Search chooser (harder) — DONE

`helper/server.mjs` runs `ytsearch5:<query>` with `--flat-playlist --dump-single-json`,
parses up to five results with title, channel, duration, and thumbnail, and returns them.
The popup shows a chooser; clicking a result downloads that URL with the chosen format
and quality. The second request reuses the normal download path, so the queue, progress,
and file naming are unchanged.

### G. Resolve a skipped file (medium)

When yt-dlp sees a file it already downloaded, it prints a Windows-safe path that does
not match the real name on disk (for example `|` becomes a fullwidth character). Add a
`findFileByVideoId` helper that scans the folder for a file containing the `[video id]`
suffix and returns it. The final-file resolution tries the printed path, then the video
ID, then the newest file.

### F. Package the helper (harder)

Wrap `server.mjs` in a tray app using Electron, Tauri, or a small native shell. The HTTP
contract stays the same. You will learn about installers, auto-start, and process
lifecycle.

---

## 12. Reading order

If you have 30 minutes:

1. `extension/manifest.json` — what the browser is allowed to do.
2. `helper/lib/parse.mjs` — how input becomes a target.
3. `tests/parse.test.mjs` — examples of every parser rule.
4. `helper/server.mjs` — start at `handle`, then `startJob`, then `finishJob`.
5. `extension/background.js` — how the browser reaches the helper.
6. `extension/popup.js` — how a job becomes a card.

If you have an afternoon:

- Change the accent color in `base.css` and see every page update.
- Add a Vimeo link and follow the failure until it succeeds.
- Add a `--simulate` health route that runs yt-dlp without downloading.
- Write an integration test that starts the helper on a random port and downloads a
  local test file.

The point is not to memorize Grab. The point is to recognize the pattern:

```text
validate input → do one side effect → report state honestly
```

That pattern is most of application programming.

---

## Glossary

**Manifest V3** — the current Chrome extension platform. Background code runs in an
event-driven service worker.

**Service worker** — an extension background script that can be started and stopped by
the browser. It must not rely on global state surviving forever.

**Host permission** — permission to make requests to a matching URL pattern, separate
from API permissions such as `storage`.

**CORS** — the browser rule that decides whether a page at one origin may read a
response from another origin. The helper opts in extension origins only.

**Preflight** — an `OPTIONS` request the browser sends before certain cross-origin
requests, such as a JSON `POST`.

**Spawn** — start a child process with an argument array, without a shell.

**stdout / stderr** — the child's normal output and error output streams.

**Idempotent** — an operation that has the same effect whether it runs once or twice.
`finishJob` is idempotent thanks to `job.finished`.

**Pure function** — a function whose result depends only on its arguments and which has
no side effects. `parseInput` is pure and therefore easy to test.

**Allowlist** — a list of things that are permitted. Everything else is denied.

**Queue** — a first-in, first-out list of work waiting for a single active slot.

**Mux / merge** — combine separate video and audio streams into one file. FFmpeg does
this.

**Remux** — change the container without re-encoding the codecs. Fast and lossless.

**ytsearch1** — a yt-dlp pseudo-URL that searches YouTube and returns one result.
