import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const workflow = await readFile(new URL("../../../.github/workflows/web.yml", import.meta.url), "utf8");

function jobSource(name) {
  const job = workflow.match(new RegExp(`^  ${name}:\\n(?:(?: {4}.*)?\\n)+`, "m"));
  assert.ok(job, `web.yml has no ${name} job`);
  return job[0];
}

function siteChangeCommand() {
  const step = jobSource("quality-and-build").match(/^ {8}id: site\n {8}run: \|\n((?: {10}.*\n)+)/m);
  assert.ok(step, "quality-and-build has no step that tells whether the site changed");
  return step[1].replace(/^ {10}/gm, "");
}

function git(cwd, ...args) {
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"];
  const result = spawnSync("git", [...identity, ...args], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

async function commitFile(repo, path, content) {
  await mkdir(dirname(join(repo, path)), { recursive: true });
  await writeFile(join(repo, path), content);
  git(repo, "add", "--all");
  git(repo, "commit", "--quiet", "--message", path);
}

async function pullRequestMerge(t, changedPath) {
  const scratch = await mkdtemp(join(tmpdir(), "meetcal-browser-tests-scope-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const origin = join(scratch, "origin");
  await mkdir(origin);
  git(origin, "init", "--quiet", "--initial-branch=master");
  await commitFile(origin, "web/index.html", "first");
  git(origin, "checkout", "--quiet", "-b", "change");
  await commitFile(origin, changedPath, "changed by the pull request");
  await commitFile(origin, "docs/notes.md", "a second commit");
  git(origin, "checkout", "--quiet", "master");
  await commitFile(origin, "web/styles.css", "landed on master since the branch started");
  git(origin, "merge", "--quiet", "--no-ff", "--no-edit", "change");
  return { origin, scratch };
}

async function siteChanged({ origin, scratch }, fetchDepth) {
  const checkout = join(scratch, "checkout");
  git(scratch, "clone", "--quiet", `--depth=${fetchDepth}`, `file://${origin}`, checkout);
  const output = join(scratch, "output");
  await writeFile(output, "");
  const result = spawnSync("bash", ["-e", "-c", siteChangeCommand()], {
    cwd: join(checkout, "web"),
    encoding: "utf8",
    env: { ...process.env, GITHUB_OUTPUT: output },
  });
  assert.equal(result.status, 0, result.stderr);
  return (await readFile(output, "utf8")).trim();
}

const fetchDepth = () => Number(jobSource("quality-and-build").match(/fetch-depth: (\d+)/)?.[1] ?? 1);

for (const path of ["web/src/app.rs", ".github/workflows/web.yml"]) {
  test(`a pull request that changes ${path} runs the browser tests`, async (t) => {
    assert.equal(await siteChanged(await pullRequestMerge(t, path), fetchDepth()), "changed=true");
  });
}

test("a pull request that leaves the site alone skips the browser tests, even behind master", async (t) => {
  assert.equal(await siteChanged(await pullRequestMerge(t, "convex/results.ts"), fetchDepth()), "changed=false");
});

test("a checkout without the base commit runs the browser tests", async (t) => {
  assert.equal(await siteChanged(await pullRequestMerge(t, "convex/results.ts"), 1), "changed=true");
});

test("only a pull request known to leave the site alone skips the browser tests", () => {
  assert.match(jobSource("quality-and-build"), /^ {6}site_changed: \$\{\{ steps\.site\.outputs\.changed \}\}$/m);
  assert.match(
    jobSource("browser-tests"),
    /^ {4}if: github\.event_name != 'pull_request' \|\| needs\.quality-and-build\.outputs\.site_changed != 'false'$/m,
  );
  assert.doesNotMatch(jobSource("quality-and-build"), /^ {4}if:/m);
});
