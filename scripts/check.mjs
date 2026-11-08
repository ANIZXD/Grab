import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHECK_DIRS = ["extension", "helper", "scripts", "tests"];
const files = [];

function walk(directory) {
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (entry === "node_modules") continue;
    if (statSync(full).isDirectory()) walk(full);
    else files.push(full);
  }
}

for (const directory of CHECK_DIRS) {
  const full = path.join(root, directory);
  if (existsSync(full)) walk(full);
}

const scripts = files.filter((file) => /\.(?:js|mjs)$/.test(file)).sort();
let scriptFailures = 0;
let buildFailures = 0;

for (const file of scripts) {
  try {
    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
    console.log(`ok   ${path.relative(root, file)}`);
  } catch (error) {
    scriptFailures += 1;
    console.error(`FAIL ${path.relative(root, file)}`);
    if (error.stderr) console.error(error.stderr.toString());
  }
}

function readJson(relative) {
  try {
    return JSON.parse(readFileSync(path.join(root, relative), "utf8"));
  } catch (error) {
    buildFailures += 1;
    console.error(`FAIL ${relative}: ${error.message}`);
    return null;
  }
}

function requireFile(relative, label) {
  if (existsSync(path.join(root, relative))) {
    console.log(`ok   ${label}: ${relative}`);
  } else {
    buildFailures += 1;
    console.error(`FAIL ${label}: missing ${relative}`);
  }
}

readJson("package.json");
const manifest = readJson("extension/manifest.json");

if (manifest) {
  requireFile("extension/manifest.json", "manifest");
  requireFile(path.join("extension", manifest.background?.service_worker || ""), "service worker");
  requireFile(path.join("extension", manifest.action?.default_popup || ""), "popup");
  requireFile(path.join("extension", manifest.options_ui?.page || ""), "options page");

  for (const [size, icon] of Object.entries(manifest.icons || {})) {
    requireFile(path.join("extension", icon), `icon ${size}`);
  }
}

// Every local href/src in an extension HTML page must resolve to a real file.
for (const file of files.filter((item) => item.endsWith(".html"))) {
  const html = readFileSync(file, "utf8");
  const references = [...html.matchAll(/(?:href|src)="([^"]+)"/g)]
    .map((match) => match[1])
    .filter((value) => value && !value.startsWith("#") && !/^[a-z]+:/i.test(value));

  for (const reference of references) {
    const target = path.resolve(path.dirname(file), reference);
    if (!existsSync(target)) {
      buildFailures += 1;
      console.error(`FAIL ${path.relative(root, file)} references missing ${reference}`);
    }
  }
}

console.log(
  `\n${scripts.length - scriptFailures}/${scripts.length} scripts passed the syntax check; ` +
    `${buildFailures ? `${buildFailures} build problem${buildFailures === 1 ? "" : "s"}` : "build files look consistent"}.`
);

process.exit(scriptFailures + buildFailures ? 1 : 0);
