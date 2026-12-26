import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

function configuration(port) {
  const source = 'import config from "./playwright.config.ts"; console.log(JSON.stringify(config))';
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", source], {
    env: { ...process.env, CI: "", AGENT_PORT: port, AGENT_STATION_CPUS: "2", AGENT_LEASE_DIR: "/tmp/job-" + port },
    stdio: ["ignore", "pipe", "pipe"],
  }));
}

test("parallel browser leases keep their own server and persistent evidence", () => {
  for (const port of ["18400", "18401"]) {
    const config = configuration(port);
    assert.equal(config.workers, 2);
    assert.equal(config.use.baseURL, "http://127.0.0.1:" + port);
    assert.equal(config.webServer.url, config.use.baseURL);
    assert.equal(config.webServer.reuseExistingServer, false);
    assert.ok(config.webServer.command.includes("-l " + port + " "));
    assert.equal(config.outputDir, "test-results/job-" + port);
  }
  assert.throws(() => configuration("4173; false"));
});
