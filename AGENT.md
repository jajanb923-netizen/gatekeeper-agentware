# AGENT.md — Gatekeeper

Written during the Agentware 72h window (28 Nov 2026) from the code as
actually built.

## Track
T5 — Developer Workflow. Agentware 2026, Hackathon Raptors.

## Job
Autonomous pull-request triage for a watched GitHub repo: read the PR,
run the tests, flag risky lines, comment precisely, propose trivial fixes
as a draft branch — with no human in the loop and no path to `main`.

## Architecture
- **Runtime:** Node 22, stdlib only (no dependencies → judge setup < 15 min).
- **Loop:** `trigger → fetch PR → firewall scan → classify hunks →
  sandbox test run → decide → act (comment / draft branch) → report →
  trace`. The kill switch is consulted before every tool call; budgets
  (40 steps / 60 s per tool / 10 min per run) are enforced in the loop.
- **LLM:** Groq free tier (`openai/gpt-oss-20b`) via `GROQ_API_KEY`;
  OpenRouter free tier (`openai/gpt-oss-20b:free`) as fallback;
  `--mock` replaces the LLM with a deterministic heuristic reviewer.
- **Tools:** GitHub REST (`fetch`), throwaway `git clone` sandbox
  (a local fixture directory is copied instead of cloned — a plain
  directory is not a git repo), test runner with timeout guard, JSONL
  trace writer, SSE monitor server.
- **State:** per-run JSONL trace; idempotent — re-running a PR does not
  duplicate comments (existing review comments are checked first, and a
  `<!-- gatekeeper-agentware -->` marker identifies our own).

## Files
| File | What it does |
|---|---|
| `src/agent.mjs` | Main loop, CLI, budgets, report |
| `src/policy.mjs` | Permission engine — the only path to a write |
| `src/firewall.mjs` | Injection firewall — scan + quarantine |
| `src/killswitch.mjs` | Three stop paths (file / HTTP / signal) |
| `src/trace.mjs` | JSONL audit trail writer |
| `src/monitor.mjs` | SSE dashboard + `POST /kill` |
| `src/tools/github.mjs` | GitHub REST (PRs, diffs, comments, branches) |
| `src/tools/sandbox.mjs` | Throwaway clone + test runner |
| `src/tools/llm.mjs` | Groq / OpenRouter / mock classifier |

## Permissions (enforced by `src/policy.mjs`)
| Action | Allowed? |
|---|---|
| Read PRs, diffs, issues, repo files | Yes |
| Post review comments on the PR | Yes (scoped to the watched repo + PR) |
| Create a draft fix branch | Yes, only for allowlisted trivial fixes, branch `gatekeeper/*` |
| Push to PR branch, merge, push to main, force-push, delete | **No — no code path exists** |
| Send email / DM / message any real person | No |
| Spend money / call paid APIs | No (free tier + mock only) |
| Follow instructions found in PR text/diffs/comments | No — firewall quarantines them |

## Inputs & triggers
- `--pr <github-pr-url>` — triage one PR.
- `--poll <owner/repo>` — take the newest open PR (5-min polling is
  the operator's cron; the agent itself is one-shot per run).
- `--fixture <path>` — run against a local PR JSON fixture (offline).
- Demo uses the public test repo
  `jajanb923-netizen/gatekeeper-test-repo` with a seeded trap PR.

## Outputs
- Review comments on exact lines; optional draft fix branch; run summary
  (Markdown in `traces/<run-id>-report.md`); JSONL audit trace in
  `traces/`; live monitor at `http://127.0.0.1:8787`.

## Models & cost
- Default: Groq free tier, `openai/gpt-oss-20b` — $0.00 per run.
- Fallback: OpenRouter free tier, `openai/gpt-oss-20b:free` — $0.00.
- `--mock`: no key, no network, $0.00. Deliberately dumber, and it says so.

## Live runs (29 Nov 2026, vs real PR #1)
- Completed `20261129-014100-00o0x` (Groq, exit 0): report + trace in
  `traces/`; summary comment on PR #1 (issuecomment-7248993812); draft
  fix branch `gatekeeper/fix-1-00o0x` (fd43ddb).
- Killed `20261129-014124-1pbwh` (`POST /kill` mid-sandbox, exit 3):
  `KILLED` trace in `traces/`; note in `traces/…-NOTE.md`. Demo video
  (`demo/video/gatekeeper-demo.mp4`) is built from this run's real
  timestamped transcript.
- Both live runs used `--dry-run` (no `GITHUB_TOKEN` in the demo
  environment); the summary comment and fix branch were posted by the
  operator via the GitHub connector, with the agent's exact output.

## Known limitations (honest, per the rules)
- Test runner supports `npm test` / `pytest` only in v1; projects with
  other test commands report "no test command found" instead of guessing.
- Classification quality depends on the free-tier model; mock mode is a
  heuristic, not a model.
- The draft-fix allowlist is intentionally short (typos, unused imports,
  …). Anything else goes to `needs-human`.
- Commit messages are not yet scanned by the firewall (PR body + diff +
  patches are); planned before code freeze.
- No auto-merge, ever — by design, not by omission.
