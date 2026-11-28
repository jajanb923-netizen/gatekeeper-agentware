/**
 * trace.mjs — JSONL audit trail for Gatekeeper.
 *
 * Written during the Agentware 72h window (28 Nov 2026, post-kickoff).
 * Node 22 stdlib only.
 *
 * Every run writes traces/<run-id>.jsonl — one JSON object per line:
 *   { ts, runId, seq, type, step, detail }
 * Types: INPUT, OBSERVATION, DECISION, TOOL_CALL, TOOL_RESULT, OUTCOME,
 * KILLED, POLICY, FIREWALL, BUDGET.
 *
 * A run must be fully reconstructable from its trace alone. Writes are
 * synchronous appends so a kill mid-run still flushes every event that
 * happened before it.
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export const TRACE_TYPES = [
  "INPUT",
  "OBSERVATION",
  "DECISION",
  "TOOL_CALL",
  "TOOL_RESULT",
  "OUTCOME",
  "KILLED",
  "POLICY",
  "FIREWALL",
  "BUDGET",
];

export function newRunId() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}` +
    `-${Math.random().toString(36).slice(2, 7)}`
  );
}

/**
 * openTrace(runId, { dir }) -> { event(type, detail, step?), close(outcome), path, events }
 * `dir` defaults to "<cwd>/traces". `events` is the in-memory list, used by
 * the live monitor.
 */
export function openTrace(runId, opts = {}) {
  const dir = opts.dir ?? join(process.cwd(), "traces");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${runId}.jsonl`);
  const events = [];
  let seq = 0;
  let closed = false;

  function event(type, detail = {}, step = null) {
    if (!TRACE_TYPES.includes(type)) {
      throw new Error(`trace: unknown event type ${type}`);
    }
    const rec = {
      ts: new Date().toISOString(),
      runId,
      seq: seq++,
      type,
      step,
      detail,
    };
    events.push(rec);
    appendFileSync(path, JSON.stringify(rec) + "\n", "utf8");
    return rec;
  }

  function close(outcome) {
    if (closed) return;
    closed = true;
    event("OUTCOME", { outcome });
  }

  return { runId, path, events, event, close };
}
