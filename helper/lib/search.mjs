export function parseSearchResults(payload, limit = 5) {
  const entries = Array.isArray(payload?.entries) ? payload.entries : [];
  const max = Number.isFinite(Number(limit)) ? Math.max(0, Math.floor(Number(limit))) : 5;
  const results = [];

  if (max === 0) return results;

  for (const entry of entries) {
    if (!entry || typeof entry.id !== "string" || !entry.id.trim()) continue;

    const id = entry.id.trim();
    const title = String(entry.title || "").replace(/\s+/g, " ").trim();
    if (!title) continue;

    const duration = Number(entry.duration);
    results.push({
      id,
      title,
      url: `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`,
      channel: String(
        entry.channel || entry.uploader || entry.playlist_uploader || ""
      )
        .replace(/\s+/g, " ")
        .trim(),
      duration: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0,
      thumbnail: `https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg`,
    });

    if (results.length >= max) break;
  }

  return results;
}
