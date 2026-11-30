# Gatekeeper demo video — BUILD LOG

Final: `gatekeeper-demo.mp4` — 1920×1080, H.264 + AAC, **95.7 s** (< 3 min),
~2.6 MB. Verified: full decode OK, audio mean −28.3 dB / max −5.1 dB (real
narration throughout), no secrets in any frame.

Built: Sun 29 Nov 2026, ~09:50 WIB. Cost: $0. No Groq calls for the video
itself (the runs shown used 2 Groq calls total, free tier, $0.00).

Script: `../DEMO-SCRIPT.md` (followed; deviations below are honest fallbacks).
Renderer: `work/render-video.py` (PIL frames + ffmpeg, adapted from the
FlagPilot video renderer — same proven pattern). Narration: `/opt/hatch/bin/tts`
(default voice), one MP3 per scene in `audio/`.

## What the video shows (all real)

1. **Title (9.8 s)** — "Gatekeeper", one real unattended run, live vs a real PR.
2. **Live run (15.8 s)** — the REAL command
   `python3 harness/run-live.py --pr …/pull/1 --dry-run` and the REAL
   timestamped output of run 20261129-014124-1pbwh
   (`demo/transcript-kill-run.jsonl`): monitor, PR #1, firewall 4
   quarantined, classified 1 risky / 2 safe. Lines appear at their real
   relative times.
3. **Kill (14.4 s)** — second terminal, REAL `curl -X POST
   http://127.0.0.1:8787/kill` + REAL HTTP 200 body
   (`demo/kill-run-result.json`); card: exit code 3, killed not crashed.
3b. **KILLED line (10.5 s)** — back on the agent terminal, the REAL
   `[gatekeeper] KILLED (http)` line in red.
4. **Trace (10.2 s)** — REAL `cat traces/20261129-014124-1pbwh.jsonl`
   (all 10 events, long lines wrapped for display only).
5. **Evidence (14.4 s)** — the completed twin run 20261129-014100-00o0x:
   tests FAIL, summary comment issuecomment-7248993812, fix branch
   gatekeeper/fix-1-00o0x (fd43ddb). Card states the killed run posted
   nothing (stopped before acting, by design).
6. **Tests (6.6 s)** — REAL `node --test tests/*.test.mjs` tail: 41 pass, 0 fail.
7. **Close (13.9 s)** — repo URL, 41 tests · 0 dependencies · $0.00.

## Honest fallbacks / notes

1. **No dashboard footage.** Headless VM, no screen recorder; the monitor
   dashboard (SSE at 127.0.0.1:8787) is described in narration, not shown.
   The kill is proven by the HTTP 200 body + the KILLED log line + the
   trace + exit code 3 — all real.
2. **The run is `--dry-run`.** The live runs had no `GITHUB_TOKEN`, so the
   agent printed its actions instead of posting them. The summary comment
   and fix branch were posted by the operator via the GitHub connector
   with the agent's exact output (same pattern as Day 1). The video says
   this on the evidence card and in the narration of scene 5.
3. **The review comment itself was never posted** (dry-run only). The
   video does not show a posted review comment; it shows the posted
   summary comment id instead.
4. **No win-probability / rollout footage** — not applicable; this is a
   triage agent, not an experiment.
5. **Command wrapping.** The long run command is wrapped across two
   terminal lines (shell continuation style) so nothing runs off the
   right edge; the command text itself is unchanged.

## Files

- `gatekeeper-demo.mp4` — final video (this folder).
- `scene1.mp4` … `scene7.mp4` (+ `scene3b.mp4`) — per-scene segments.
- `audio/scene1.mp3` … `audio/scene7.mp3` (+ `scene3b.mp3`) — narration takes.
- `work/render-video.py` — the frame renderer + assembler (re-runnable).
- `work/check/` — spot-check frames from the final MP4.
- `../transcript-kill-run.jsonl`, `../kill-run-result.json`,
  `../live-kill-run.log`, `../live-completed-run.log`,
  `../unit-tests-output.txt` — the real sources the video was built from.

## Still needed for submission (not done by this build)

- Upload `gatekeeper-demo.mp4` to YouTube channel "Jajan Bae"
  (public or unlisted) and submit at the Unstop event page before
  **Tue 1 Dec 2026 01:00 WIB** — needs the parent agent / user
  (browser + YouTube). Video file is ready to upload as-is.
