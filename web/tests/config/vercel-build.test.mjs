import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const SCRIPT_TIMEOUT_MS = 20_000;
const buildScript = fileURLToPath(new URL("../../scripts/vercel-build.sh", import.meta.url));

async function writeCommand(directory, name, body) {
  const path = join(directory, name);
  await writeFile(path, `#!/usr/bin/env bash\n${body}\n`);
  await chmod(path, 0o755);
}

test("the deploy never runs a Trunk whose archive has another SHA-256", async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "meetcal-vercel-build-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const bin = join(scratch, "bin");
  const release = join(scratch, "release");
  const archive = join(scratch, "tampered.tar.gz");
  const downloads = join(scratch, "downloads");
  const trunkCalls = join(scratch, "trunk-calls");
  for (const directory of [bin, release, join(scratch, "public")]) await mkdir(directory);
  await writeCommand(release, "trunk", `echo "$@" >> "${trunkCalls}"`);
  const packed = spawnSync("tar", ["-czf", archive, "-C", release, "trunk"], { encoding: "utf8" });
  assert.equal(packed.status, 0, packed.stderr);
  await writeCommand(bin, "rustup", "exit 0");
  await writeCommand(bin, "cargo", "exit 0");
  await writeCommand(
    bin,
    "curl",
    `echo "$@" >> "${downloads}"\nwhile [ "$#" -gt 0 ] && [ "$1" != "-o" ]; do shift; done\ncp "${archive}" "$2"`,
  );

  const result = spawnSync("bash", [buildScript], {
    cwd: scratch,
    encoding: "utf8",
    timeout: SCRIPT_TIMEOUT_MS,
    env: { ...process.env, LC_ALL: "C", HOME: scratch, TMPDIR: scratch, PATH: `${bin}:${process.env.PATH}` },
  });

  assert.equal(result.error, undefined);
  assert.match(await readFile(downloads, "utf8"), /trunk-x86_64-unknown-linux-musl\.tar\.gz/);
  assert.match(result.stdout, /trunk\.tar\.gz: FAILED/, result.stderr);
  assert.notEqual(result.status, 0);
  assert.equal(await readFile(trunkCalls, "utf8").catch(() => ""), "");
});
