const ALLOWED_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
  "instagram.com",
  "www.instagram.com",
  "instagr.am",
  "www.instagr.am",
]);

const BARE_URL = /(?:^|\s)((?:www\.|m\.|music\.)?(?:youtube\.com|youtube-nocookie\.com|instagram\.com|instagr\.am)\/\S+|youtu\.be\/\S+)/i;

const MAX_INPUT = 500;
const MAX_QUERY = 220;

export function parseInput(raw) {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();

  if (!text) {
    return { ok: false, error: "Paste a YouTube/Instagram link, or type a search." };
  }

  if (text.length > MAX_INPUT) {
    return { ok: false, error: "That input is too long. Paste a link or a short search." };
  }

  const urlMatch = text.match(/https?:\/\/[^\s<>"']+/i) || text.match(BARE_URL);
  if (urlMatch) {
    const matched = urlMatch[0].trim().replace(/[),.;!?]+$/, "");
    const normalized = normalizeAllowedUrl(
      /^https?:\/\//i.test(matched) ? matched : `https://${matched}`
    );
    if (!normalized.ok) return normalized;
    return {
      ok: true,
      kind: "url",
      url: normalized.url,
      label: normalized.url,
    };
  }

  let query = text
    .replace(/^(?:please\s+)?(?:download|save|grab)\s+/i, "")
    .replace(/^(?:the\s+)?video\s+/i, "")
    .replace(/\s+please$/i, "")
    .trim();

  // "download Interstellar trailer by Warner Bros" becomes a YouTube
  // search for "Interstellar trailer Warner Bros". The last "by" is treated
  // as the creator separator, so titles such as "Stand by Me" still work.
  const by = query.match(/^(.+)\s+by\s+(.+)$/i);
  if (by) query = `${by[1]} ${by[2]}`;

  if (/^by\s+/i.test(query)) {
    return { ok: false, error: "Add a video title before “by”." };
  }

  query = query.replace(/\s+/g, " ").trim();
  if (!query) {
    return { ok: false, error: "Add a video title, or paste a link." };
  }

  if (query.length > MAX_QUERY) {
    return { ok: false, error: "That search is too long. Keep it under 220 characters." };
  }

  return {
    ok: true,
    kind: "search",
    query,
    label: `YouTube search: ${query}`,
  };
}

export function normalizeAllowedUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || "").trim());
  } catch {
    return { ok: false, error: "That does not look like a valid link." };
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "Only http and https links are supported." };
  }

  const host = url.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) {
    return { ok: false, error: "Only YouTube and Instagram links are supported." };
  }

  // Strip tracking noise while keeping the parameters yt-dlp needs.
  const keep = new Set(["v", "list", "index", "t"]);
  for (const key of [...url.searchParams.keys()]) {
    if (!keep.has(key)) url.searchParams.delete(key);
  }

  // Instagram's share suffix and YouTube's "si"/"feature" markers are not
  // required to resolve the media. Removing them keeps labels readable.
  url.hash = "";
  return { ok: true, url: url.toString() };
}

export function buildTarget(parsed) {
  if (!parsed?.ok) return "";
  if (parsed.kind === "url") return parsed.url;
  return `ytsearch1:${parsed.query}`;
}
