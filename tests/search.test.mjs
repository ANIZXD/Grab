import test from "node:test";
import assert from "node:assert/strict";

import { parseSearchResults } from "../helper/lib/search.mjs";

test("parseSearchResults keeps the first five usable YouTube entries", () => {
  const entries = Array.from({ length: 7 }, (_, index) => ({
    id: `video${index}`,
    title: `Result ${index}`,
    channel: "A channel",
    duration: 90 + index,
  }));

  const results = parseSearchResults({ entries });

  assert.equal(results.length, 5);
  assert.deepEqual(
    results.map((result) => result.id),
    ["video0", "video1", "video2", "video3", "video4"]
  );
  assert.equal(results[0].url, "https://www.youtube.com/watch?v=video0");
  assert.equal(results[0].thumbnail, "https://i.ytimg.com/vi/video0/mqdefault.jpg");
  assert.equal(results[0].duration, 90);
});

test("parseSearchResults skips entries without an id or title", () => {
  const results = parseSearchResults({
    entries: [
      null,
      { id: "  ", title: "No id" },
      { id: "no-title", title: "   " },
      { id: "ok", title: "  Keep   this  ", channel: "  Channel   Name  " },
    ],
  });

  assert.equal(results.length, 1);
  assert.equal(results[0].id, "ok");
  assert.equal(results[0].title, "Keep this");
  assert.equal(results[0].channel, "Channel Name");
});

test("parseSearchResults falls back through channel fields and clamps duration", () => {
  const results = parseSearchResults({
    entries: [
      { id: "uploader", title: "One", uploader: "Uploader name", duration: 12.6 },
      { id: "playlist", title: "Two", playlist_uploader: "Playlist name", duration: "nope" },
      { id: "negative", title: "Three", duration: -4 },
      { id: "channel", title: "Four", channel: "Channel", duration: "0" },
    ],
  });

  assert.equal(results[0].channel, "Uploader name");
  assert.equal(results[0].duration, 13);
  assert.equal(results[1].channel, "Playlist name");
  assert.equal(results[1].duration, 0);
  assert.equal(results[2].duration, 0);
  assert.equal(results[3].channel, "Channel");
});

test("parseSearchResults tolerates a missing or malformed payload", () => {
  assert.deepEqual(parseSearchResults(null), []);
  assert.deepEqual(parseSearchResults({}), []);
  assert.deepEqual(parseSearchResults({ entries: "not-an-array" }), []);
});

test("parseSearchResults accepts a custom limit", () => {
  const entries = Array.from({ length: 4 }, (_, index) => ({
    id: `v${index}`,
    title: `T${index}`,
  }));

  assert.equal(parseSearchResults({ entries }, 2).length, 2);
  assert.equal(parseSearchResults({ entries }, 0).length, 0);
});
