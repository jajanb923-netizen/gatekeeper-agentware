/**
 * killswitch.test.mjs — kill-switch tests (all three stop paths).
 * Written during the Agentware 72h window (28 Nov 2026, post-kickoff).
 */
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKillSwitch, KilledError } from "../src/killswitch.mjs";

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gk-kill-test-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("killswitch: file flag", () => {
  it("kills within ~1s of the STOP file appearing", async () => {
    const ks = createKillSwitch({ workdir: dir });
    try {
      setTimeout(() => writeFileSync(join(dir, "STOP"), "stop\n"), 100);
      const info = await ks.waitForKill();
      assert.equal(info.source, "file");
      assert.equal(ks.isKilled(), true);
      assert.throws(() => ks.assertAlive(), KilledError);
    } finally {
      ks.disarm();
    }
  });
  it("is alive before any kill", () => {
    const ks = createKillSwitch({ workdir: dir });
    try {
      assert.equal(ks.isKilled(), false);
      assert.doesNotThrow(() => ks.assertAlive());
    } finally {
      ks.disarm();
    }
  });
});

describe("killswitch: programmatic kill + signal abort", () => {
  it("kill() aborts the signal and records reason/source", async () => {
    const ks = createKillSwitch({ workdir: dir });
    try {
      const info = ks.kill("test reason", "http");
      assert.equal(info.reason, "test reason");
      assert.equal(info.source, "http");
      assert.equal(ks.signal.aborted, true);
      assert.throws(() => ks.assertAlive(), (e) => e instanceof KilledError && e.reason === "test reason");
      // Second kill is a no-op (first one wins).
      assert.equal(ks.kill("other", "file").reason, "test reason");
    } finally {
      ks.disarm();
    }
  });
  it("onKill fires exactly once", () => {
    let calls = 0;
    const ks = createKillSwitch({ workdir: dir, onKill: () => calls++ });
    try {
      ks.kill("a", "file");
      ks.kill("b", "http");
      assert.equal(calls, 1);
    } finally {
      ks.disarm();
    }
  });
  it("SIGINT kills the switch", async () => {
    const ks = createKillSwitch({ workdir: dir });
    try {
      setTimeout(() => process.emit("SIGINT"), 50);
      const info = await ks.waitForKill();
      assert.equal(info.source, "signal");
    } finally {
      ks.disarm();
    }
  });
});
