/**
 * killswitch.mjs — three independent stop paths for Gatekeeper.
 *
 * Written during the Agentware 72h window (28 Nov 2026, post-kickoff).
 * Node 22 stdlib only.
 *
 * 1. File flag: creating a file named `STOP` in the workdir halts the
 *    loop within ~250 ms. The agent checks before every tool call.
 * 2. HTTP: `POST /kill` on the monitor server (see monitor.mjs) calls
 *    kill() here; in-flight tool calls are cancelled via AbortController.
 * 3. Signal: SIGINT / SIGTERM trigger a graceful shutdown.
 *
 * Kill semantics: stop MID-RUN, cancel pending work, never start a new
 * action, and write a final KILLED trace entry (reason + step + what was
 * cancelled). A kill switch that only prevents the *next* run is not
 * enough — this one cancels the *current* one.
 *
 *   createKillSwitch({ workdir, onKill }) ->
 *     { kill(reason, source), isKilled(), assertAlive(), signal, waitForKill(), disarm(), info() }
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

export class KilledError extends Error {
  constructor(reason, source) {
    super(`killed (${source}): ${reason}`);
    this.name = "KilledError";
    this.code = "KILLED";
    this.reason = reason;
    this.source = source;
  }
}

export function createKillSwitch({ workdir, onKill } = {}) {
  const stopFile = join(workdir ?? process.cwd(), "STOP");
  let killed = null; // { reason, source, at }
  let pollTimer = null;
  const controller = new AbortController();
  const waiters = new Set();
  let onKillCalled = false;

  function kill(reason, source) {
    if (killed) return killed;
    killed = { reason, source, at: new Date().toISOString() };
    controller.abort(new KilledError(reason, source));
    for (const resolve of waiters) resolve(killed);
    waiters.clear();
    if (onKill && !onKillCalled) {
      onKillCalled = true;
      try {
        onKill(killed);
      } catch {
        // onKill must never break the kill path.
      }
    }
    return killed;
  }

  function pollFile() {
    if (killed) return;
    if (existsSync(stopFile)) {
      kill("STOP file created in workdir", "file");
    }
  }

  pollTimer = setInterval(pollFile, 250);
  pollTimer.unref?.();

  function onSignal(sig) {
    kill(`received ${sig}`, "signal");
  }
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  return {
    kill,
    isKilled: () => killed !== null,
    info: () => killed,
    signal: controller.signal,
    assertAlive() {
      // Also check the file synchronously: a STOP created between polls
      // must still be honoured before the next tool call.
      pollFile();
      if (killed) throw new KilledError(killed.reason, killed.source);
    },
    waitForKill() {
      if (killed) return Promise.resolve(killed);
      return new Promise((resolve) => waiters.add(resolve));
    },
    disarm() {
      clearInterval(pollTimer);
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    },
  };
}
