import test from "node:test";
import assert from "node:assert/strict";

import { buildTarget, normalizeAllowedUrl, parseInput } from "../helper/lib/parse.mjs";

test("parseInput keeps a YouTube link and removes tracking parameters", () => {
  const parsed = parseInput(
    "https://www.youtube.com/watch?v=BaW_jenozKc&si=share-token&feature=share&t=12s"
  );

  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, "url");
  assert.equal(parsed.url, "https://www.youtube.com/watch?v=BaW_jenozKc&t=12s");
  assert.equal(parsed.label, parsed.url);
});

test("parseInput accepts youtu.be links without a protocol", () => {
  const parsed = parseInput("youtu.be/BaW_jenozKc?si=tracking");

  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, "url");
  assert.equal(parsed.url, "https://youtu.be/BaW_jenozKc");
});

test("parseInput accepts Instagram reels and removes share noise", () => {
  const parsed = parseInput(
    "https://www.instagram.com/reel/C8abcDEF123/?igsh=tracking#comments"
  );

  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, "url");
  assert.equal(parsed.url, "https://www.instagram.com/reel/C8abcDEF123/");
});

test("parseInput accepts YouTube Music and no-cookie hosts", () => {
  assert.equal(parseInput("https://music.youtube.com/watch?v=abc").ok, true);
  assert.equal(parseInput("https://www.youtube-nocookie.com/embed/abc").ok, true);
});

test("parseInput trims sentence punctuation after a bare link", () => {
  const parsed = parseInput("download youtube.com/watch?v=abc, please");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, "url");
  assert.equal(parsed.url, "https://youtube.com/watch?v=abc");
});

test("parseInput rejects links from unsupported hosts", () => {
  const parsed = parseInput("https://vimeo.com/123456");
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /YouTube and Instagram/i);
});

test("parseInput rejects a lookalike host", () => {
  const parsed = parseInput("https://youtube.com.evil.example/watch?v=abc");
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /Only YouTube and Instagram/i);
});

test("normalizeAllowedUrl rejects non-HTTP protocols", () => {
  const parsed = normalizeAllowedUrl("ftp://youtube.com/watch?v=abc");
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /http and https/i);
});

test("parseInput turns a download command into a YouTube search", () => {
  const parsed = parseInput("download Interstellar trailer by Warner Bros");

  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, "search");
  assert.equal(parsed.query, "Interstellar trailer Warner Bros");
  assert.equal(parsed.label, "YouTube search: Interstellar trailer Warner Bros");
});

test("parseInput removes command words and a trailing please", () => {
  const parsed = parseInput("please grab the video Dune part two please");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, "search");
  assert.equal(parsed.query, "Dune part two");
});

test("parseInput treats only the last by as the creator separator", () => {
  const parsed = parseInput("download Stand by Me trailer by Sony Pictures");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, "search");
  assert.equal(parsed.query, "Stand by Me trailer Sony Pictures");
});

test("parseInput rejects a creator with no title", () => {
  const parsed = parseInput("download by Warner Bros");
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /title before/i);
});

test("parseInput rejects empty input", () => {
  assert.equal(parseInput("   ").ok, false);
  assert.equal(parseInput(null).ok, false);
});

test("parseInput rejects very long input and very long searches", () => {
  assert.equal(parseInput("x".repeat(501)).ok, false);

  const search = parseInput(`download ${"long ".repeat(50)}`);
  assert.equal(search.ok, false);
  assert.match(search.error, /too long/i);
});

test("buildTarget produces a URL or ytsearch1 target", () => {
  const url = parseInput("https://youtu.be/BaW_jenozKc");
  const search = parseInput("download Interstellar trailer by Warner Bros");

  assert.equal(buildTarget(url), "https://youtu.be/BaW_jenozKc");
  assert.equal(buildTarget(search), "ytsearch1:Interstellar trailer Warner Bros");
  assert.equal(buildTarget({ ok: false }), "");
  assert.equal(buildTarget(null), "");
});
