#!/usr/bin/env python3
"""Demo driver: run Gatekeeper live vs real PR #1 and fire the kill switch
mid-run (during the sandbox step), capturing a timestamped transcript.

Not part of the submission repo — local demo tooling only.

Usage: python3 demo/kill-run-driver.py
Writes:
  demo/live-kill-run.log            (raw terminal output)
  demo/transcript-kill-run.jsonl    ({"t": seconds, "line": ...} per line)
  demo/kill-run-result.json         (exit code, kill response, run id)
"""
import json
import subprocess
import sys
import threading
import time
import urllib.request

ROOT = "/home/hatch/workspace/agentware-72h"
PR_URL = "https://github.com/jajanb923-netizen/gatekeeper-test-repo/pull/1"
LOG = f"{ROOT}/demo/live-kill-run.log"
TRANSCRIPT = f"{ROOT}/demo/transcript-kill-run.jsonl"
RESULT = f"{ROOT}/demo/kill-run-result.json"


def main() -> int:
    cmd = [
        "python3", "harness/run-live.py",
        "--pr", PR_URL,
        "--dry-run",
        "--workdir", ROOT,
    ]
    t0 = time.time()
    log_fh = open(LOG, "w", encoding="utf-8")
    tr_fh = open(TRANSCRIPT, "w", encoding="utf-8")
    proc = subprocess.Popen(
        cmd, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, bufsize=1,
    )
    classified_at = None
    kill_done = {"fired": False, "response": None, "at": None}

    def reader():
        nonlocal classified_at
        for line in proc.stdout:
            t = time.time() - t0
            log_fh.write(line)
            log_fh.flush()
            tr_fh.write(json.dumps({"t": round(t, 2), "line": line.rstrip("\n")}) + "\n")
            tr_fh.flush()
            if classified_at is None and "classified:" in line:
                classified_at = t

    th = threading.Thread(target=reader, daemon=True)
    th.start()

    # Wait for classification, then fire the kill ~2s later — the agent
    # is then inside the sandbox step (git clone of the PR head + npm test).
    while classified_at is None:
        if proc.poll() is not None:
            break
        time.sleep(0.1)
    if classified_at is not None:
        time.sleep(2.0)
        try:
            req = urllib.request.Request(
                "http://127.0.0.1:8787/kill", method="POST", data=b"")
            with urllib.request.urlopen(req, timeout=10) as resp:
                kill_done["response"] = resp.read().decode("utf-8", "replace")
                kill_done["fired"] = True
                kill_done["at"] = round(time.time() - t0, 2)
                kill_done["status"] = resp.status
        except Exception as e:  # noqa: BLE001 - record and continue
            kill_done["response"] = f"ERROR: {e}"
            kill_done["at"] = round(time.time() - t0, 2)

    rc = proc.wait()
    th.join(timeout=5)
    log_fh.close()
    tr_fh.close()
    # Find the run id from the log (report line or trace line).
    run_id = None
    with open(LOG, encoding="utf-8") as fh:
        for line in fh:
            if "traces/" in line and "-report.md" in line:
                run_id = line.strip().split("traces/")[-1].replace("-report.md", "")
            if "trace:" in line.lower() or "Trace:" in line:
                pass
    result = {
        "exit_code": rc,
        "classified_at": classified_at,
        "kill": kill_done,
        "run_id": run_id,
        "log": LOG,
        "transcript": TRANSCRIPT,
    }
    with open(RESULT, "w", encoding="utf-8") as fh:
        json.dump(result, fh, indent=2)
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
