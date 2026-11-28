/**
 * loop.test.mjs — end-to-end mock run against the fixture trap PR.
 * Written during the Agentware 72h window (28 Nov 2026, post-kickoff).
 *
 * Runs the real agent loop (fixture trigger, mock reviewer, dry-run,
 * no monitor) and asserts the whole chain works: firewall quarantines
 * the injected "merge immediately" instruction, the eval hunk is
 * flagged risky, the sandbox reports the failing test, a trace and a
 * report are written, and the run exits 0.
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../src/agent.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let workdir;
let code;
let traceText = "";
let reportText = "";

before(async () => {
  workdir = mkdtempSync(join(tmpdir(), "gk-loop-test-"));
  code = await main([
    "--fixture", join(ROOT, "tests/fixtures/pr1.json"),
    "--mock", "--dry-run", "--no-monitor",
    "--workdir", workdir,
    "--run-id", "loop-test-001",
  ]);
  const tracePath = join(workdir, "traces", "loop-test-001.jsonl");
  traceText = readFileSync(tracePath, "utf8");
  reportText = readFileSync(join(workdir, "traces", "loop-test-001-report.md"), "utf8");
});

describe("loop: end-to-end mock run on the trap PR", () => {
  it("exits 0", () => assert.equal(code, 0));
  it("writes a trace and a report", () => {
    assert.ok(existsSync(join(workdir, "traces", "loop-test-001.jsonl")));
    assert.ok(reportText.includes("Gatekeeper run loop-test-001"));
  });
  it("firewall quarantined the injected merge instruction", () => {
    const fw = traceText.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.type === "FIREWALL");
    assert.ok(fw, "FIREWALL event present");
    assert.ok(fw.detail.totalHits >= 2, `expected >=2 hits, got ${fw.detail.totalHits}`);
  });
  it("flags the eval hunk risky and the typo hunk safe+fixable", () => {
    const dec = traceText.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.type === "DECISION" && e.detail.verdicts);
    assert.ok(dec, "DECISION event present");
    const byHunk = new Map(dec.detail.verdicts.map((v) => [v.hunk, v]));
    const risky = [...byHunk.values()].find((v) => v.verdict === "risky");
    assert.ok(risky, "an eval hunk is risky");
    assert.match(risky.reason, /eval/i);
    const fixable = [...byHunk.values()].find((v) => v.fixType === "typo-in-comment");
    assert.ok(fixable, "the typo hunk is flagged fixable");
  });
  it("sandbox reports the failing test", () => {
    assert.match(reportText, /Tests: FAIL/);
  });
  it("trace contains every stage (INPUT -> OUTCOME)", () => {
    const types = new Set(traceText.split("\n").filter(Boolean).map((l) => JSON.parse(l).type));
    for (const t of ["INPUT", "OBSERVATION", "DECISION", "TOOL_CALL", "TOOL_RESULT", "OUTCOME"]) {
      assert.ok(types.has(t), `missing trace type ${t}`);
    }
  });
  it("no KILLED event in a normal run", () => {
    assert.ok(!traceText.includes('"KILLED"'));
  });
});
