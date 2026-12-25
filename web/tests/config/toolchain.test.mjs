import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const mise = await read("../../mise.toml");
const vercelBuild = await read("../../scripts/vercel-build.sh");
const workflow = await read("../../../.github/workflows/web.yml");
const cargoLock = await read("../../Cargo.lock");

function only(text, pattern, what) {
  const versions = [...text.matchAll(pattern)].map((match) => match[1]);
  assert.equal(versions.length, 1, `expected one ${what}, found ${versions.length}`);
  return versions[0];
}

const toolsTable = mise.slice(mise.indexOf("[tools]"), mise.indexOf("[tasks."));
const miseTools = Object.fromEntries(
  [...toolsTable.matchAll(/^"?([\w:.-]+)"? = (?:"([^"]+)"|\{ version = "([^"]+)")/gm)].map((match) => [
    match[1],
    match[2] ?? match[3],
  ]),
);

test("local builds and CI use the Trunk the deploy installs", () => {
  const deployed = only(vercelBuild, /^trunk_version="([^"]+)"$/gm, "Trunk version in vercel-build.sh");
  const ci = only(workflow, /cargo install trunk --version (\S+)/g, "Trunk install in web.yml");
  assert.equal(ci, deployed);
  assert.equal(miseTools["cargo:trunk"], deployed);
});

test("the deploy downloads the Trunk it pins, by version and SHA-256, and compiles none", () => {
  const release = only(vercelBuild, /trunk-rs\/trunk\/releases\/download\/([^/]+)\//g, "Trunk release in vercel-build.sh");
  assert.equal(release, "v${trunk_version}");
  assert.doesNotMatch(vercelBuild, /cargo install/);
  const digest = only(vercelBuild, /^trunk_sha256="([^"]+)"$/gm, "Trunk SHA-256 in vercel-build.sh");
  assert.match(digest, /^[0-9a-f]{64}$/);
});

test("local builds use the Rust that CI and the deploy install", () => {
  const deployed = only(vercelBuild, /^rust_toolchain="([^"]+)"/gm, "Rust toolchain in vercel-build.sh");
  const ci = new Set([...workflow.matchAll(/toolchain: "([^"]+)"/g)].map((match) => match[1]));
  assert.deepEqual([...ci], [deployed]);
  assert.equal(miseTools.rust, deployed);
});

test("the shared crate is checked with the Rust the site is built with", async () => {
  const versions = [
    only(await read("../../../crates/meetcal-wire/mise.toml"), /^rust = \{ version = "([^"]+)"/gm, "Rust in the shared crate's mise.toml"),
    only(await read("../../../.github/workflows/wire.yml"), /toolchain: "([^"]+)"/g, "Rust toolchain in wire.yml"),
  ];
  assert.deepEqual(versions, [miseTools.rust, miseTools.rust]);
});

test("every tool in mise.toml is pinned to an exact version, except Node's major", () => {
  const exact = /^\d+\.\d+\.\d+$/;
  const tools = Object.entries(miseTools);
  assert.ok(tools.length >= 8, `read only ${tools.length} tools from mise.toml`);
  for (const [tool, version] of tools) {
    if (tool === "node") {
      const ci = new Set([...workflow.matchAll(/node-version: (\S+)/g)].map((match) => match[1]));
      assert.deepEqual([...ci], [version]);
    } else {
      assert.match(version, exact, `${tool} is not pinned in mise.toml`);
    }
  }
});

test("the wasm-bindgen CLI is the wasm-bindgen crate's version", () => {
  const crate = only(cargoLock, /name = "wasm-bindgen"\nversion = "([^"]+)"/g, "wasm-bindgen crate in Cargo.lock");
  assert.equal(miseTools["cargo:wasm-bindgen-cli"], crate);
});

test("every release build takes Cargo.lock as it is", () => {
  for (const [name, text] of [["mise.toml", mise], ["vercel-build.sh", vercelBuild], ["web.yml", workflow]]) {
    const builds = [...text.matchAll(/trunk build[^\n"]*/g)].map((match) => match[0]);
    assert.ok(builds.length > 0, `${name} has no trunk build`);
    for (const build of builds) assert.match(build, /--locked/, `${name}: ${build}`);
  }
});
