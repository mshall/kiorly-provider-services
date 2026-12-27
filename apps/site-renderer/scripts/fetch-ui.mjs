#!/usr/bin/env node
// Builds ONLY @kiorly/ui-components (the renderer's one shared library) into ./vendor/ui-components at the commit pinned in the repository's libs.lock.json
// (single source of the pin; no second copy of it here). Used by the Dockerfile, CI and local setup. vendor/ is gitignored: nothing is committed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "..");
const lockPath = [path.resolve(APP, "../../libs.lock.json"), path.resolve(APP, "libs.lock.json")].find((p) => fs.existsSync(p));
if (!lockPath) { console.error("fetch-ui: libs.lock.json not found"); process.exit(1); }
const lib = JSON.parse(fs.readFileSync(lockPath, "utf8")).libs?.["ui-components"];
if (!lib || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\.git$/.test(lib.repo) || !/^[0-9a-f]{40}$/.test(lib.ref)) { console.error("fetch-ui: ui-components pin is missing or malformed"); process.exit(1); }
const dest = path.join(APP, "vendor/ui-components");
const stamp = path.join(dest, ".pinned-ref");
if (fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8").trim() === lib.ref && fs.existsSync(path.join(dest, "dist"))) { console.log(`fetch-ui: ui-components ${lib.ref.slice(0, 8)} already built`); process.exit(0); }
fs.rmSync(dest, { recursive: true, force: true });
fs.mkdirSync(dest, { recursive: true });
const run = (cmd, args) => execFileSync(cmd, args, { cwd: dest, stdio: "inherit" });
run("git", ["init", "-q"]);
run("git", ["fetch", "-q", "--depth", "1", lib.repo, lib.ref]);
run("git", ["checkout", "-q", "--detach", "FETCH_HEAD"]);
run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]);
run("npm", ["run", "build"]);
fs.rmSync(path.join(dest, "node_modules"), { recursive: true, force: true });
fs.rmSync(path.join(dest, ".git"), { recursive: true, force: true });
fs.writeFileSync(stamp, `${lib.ref}\n`);
console.log(`fetch-ui: ui-components ${lib.ref.slice(0, 8)} built`);
