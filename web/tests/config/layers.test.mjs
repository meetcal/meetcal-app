import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

const source = fileURLToPath(new URL("../../src/", import.meta.url));

const LAYERS = ["js", "utils", "auth", "utils::api", "routes", "shared", "components", "pages", "app"];
const CRATE_ROOTS = ["lib.rs", "main.rs"];

const rustFiles = (await readdir(source, { recursive: true })).filter((path) => path.endsWith(".rs") && !path.startsWith("bin/"));
const sources = new Map(await Promise.all(rustFiles.map(async (file) => [file, await readFile(`${source}${file}`, "utf8")])));
const testOnly = new Set([...sources].flatMap(([file, rust]) => testFilesDeclaredIn(file, rust)));
const files = rustFiles.filter((file) => !CRATE_ROOTS.includes(file) && !testOnly.has(file));

function testFilesDeclaredIn(file, rust) {
  const folder = /(?:^|\/)(?:mod|lib|main)\.rs$/.test(file) ? file.replace(/[^/]+$/, "") : file.replace(/\.rs$/, "/");
  return [...rust.matchAll(/#\[cfg\(test\)\]\s*(?:pub(?:\([^)]*\))? )?mod (\w+);/g)].map((match) => `${folder}${match[1]}.rs`);
}

function moduleOf(file) {
  const segments = file.replace(/\.rs$/, "").split("/");
  return segments.at(-1) === "mod" ? segments.slice(0, -1) : segments;
}

function layerOf(path) {
  const twoSegments = path.slice(0, 2).join("::");
  return LAYERS.includes(twoSegments) ? twoSegments : path[0];
}

function pageOf(path) {
  if (path[0] !== "pages") return null;
  return path[1] === "comp_data" ? path.slice(1, 3).join("::") : path[1];
}

function closingBrace(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === "{") depth += 1;
    if (text[index] === "}") depth -= 1;
    if (depth === 0) return index;
  }
  return text.length - 1;
}

function withoutTestModules(rust) {
  const start = rust.search(/#\[cfg\(test\)\]\s*(?:pub(?:\([^)]*\))? )?mod \w+ \{/);
  if (start === -1) return rust;
  const end = closingBrace(rust, rust.indexOf("{", start));
  return rust.slice(0, start) + withoutTestModules(rust.slice(end + 1));
}

function splitOutsideBraces(list) {
  const parts = [""];
  let depth = 0;
  for (const character of list) {
    if (character === "{") depth += 1;
    if (character === "}") depth -= 1;
    if (character === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += character;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}

function pathsOf(useTree) {
  const open = useTree.indexOf("{");
  if (open === -1) return [useTree.replace(/ as \w+$/, "").trim()];
  const prefix = useTree.slice(0, open);
  return splitOutsideBraces(useTree.slice(open + 1, closingBrace(useTree, open))).flatMap((branch) =>
    pathsOf(branch).map((path) => prefix + path),
  );
}

function absolute(path, from) {
  const segments = path.split("::");
  if (segments[0] === "crate" || segments[0] === "$crate") return segments.slice(1);
  let base = from;
  while (segments[0] === "super") {
    segments.shift();
    base = base.slice(0, -1);
  }
  return [...base, ...segments];
}

function importsOf(rust, from) {
  const code = withoutTestModules(rust);
  const uses = /^\s*(?:pub(?:\([^)]*\))? )?use ([^;]+);/gm;
  const used = [...code.matchAll(uses)].flatMap((match) => pathsOf(match[1].replace(/\s+/g, " ")));
  const inline = [...code.replace(uses, "").matchAll(/(?<![\w:])(?:\$?crate|super)(?:::\w+)+/g)].map((match) => match[0]);
  return [...used, ...inline]
    .filter((path) => /^(?:\$?crate|super)::/.test(path))
    .map((path) => absolute(path, from));
}

function refusalsIn(file, rust) {
  const from = moduleOf(file);
  return importsOf(rust, from).flatMap((to) => {
    const [fromLayer, toLayer] = [layerOf(from), layerOf(to)];
    const edge = `${file} imports ${to.join("::")}`;
    if (!LAYERS.includes(toLayer)) return [`${edge}, which is in no layer`];
    if (LAYERS.indexOf(toLayer) > LAYERS.indexOf(fromLayer)) return [`${edge}, a later layer`];
    if (fromLayer === "pages" && toLayer === "pages" && pageOf(from) !== pageOf(to)) return [`${edge}, another page`];
    return [];
  });
}

test("every module belongs to a layer", () => {
  assert.ok(files.length > 40, `read only ${files.length} files`);
  assert.deepEqual(
    files.filter((file) => !LAYERS.includes(layerOf(moduleOf(file)))),
    [],
  );
});

test("a module imports only its own layer and the ones before it, and no page imports another", () => {
  assert.deepEqual(
    files.flatMap((file) => refusalsIn(file, sources.get(file))),
    [],
  );
});

test("the imports that tangled the crate are refused", () => {
  const cases = [
    ["auth.rs", "use crate::routes::catalog::{Access, DATA_PAGES};"],
    ["auth.rs", "fn forget() { crate::utils::api::forget_access_pass(); }"],
    ["utils/http.rs", "use crate::auth::session_token;"],
    ["components/header.rs", "use crate::{\n    app::link_rel,\n    auth::{AuthContext, AuthState},\n};"],
    ["shared/ui.rs", "use crate::pages::comp_data::results::Results;"],
    ["pages/comp_data/meet_center.rs", "use super::{\n    results::{lifter_url, results_url},\n};"],
    ["pages/schedule_builder/mod.rs", "use crate::pages::comp_data::records::Records;"],
  ];
  for (const [file, rust] of cases) {
    assert.equal(refusalsIn(file, rust).length > 0, true, `${file}: ${rust}`);
  }
});

test("a module's own folder, earlier layers and test modules are allowed", () => {
  const cases = [
    ["utils/api/pass.rs", "use super::transport::run;\nuse crate::auth::{AuthState, session_token as token};"],
    ["pages/schedule_builder/board.rs", "use super::models::Session;\nuse crate::shared::format::date;"],
    ["auth.rs", "#[cfg(test)]\nmod tests {\n    use crate::pages::home::Home;\n}"],
  ];
  for (const [file, rust] of cases) assert.deepEqual(refusalsIn(file, rust), []);
});
