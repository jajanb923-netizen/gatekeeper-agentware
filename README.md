# Gatekeeper — autonomous PR triage agent

**Track:** T5 Developer Workflow — Agentware 2026 (Hackathon Raptors)
**One line:** An autonomous PR triage agent that reads every pull request,
runs the tests, flags the risky lines, and stops itself — or gets stopped —
before it can ever touch your main branch.

## What it does (one unattended run)

1. A PR opens in a watched repo (`--pr <url>` or `--poll <owner/repo>`).
2. Gatekeeper fetches the PR, its diff, and its changed files.
3. An **injection firewall** scans the PR body, diff, and patches for
   hostile instructions — anything found is quarantined and reported,
   never passed to the model as an instruction.
4. The LLM (Groq free tier, or the deterministic `--mock` reviewer)
   classifies each hunk: `safe` / `risky` / `needs-human`, with reasons.
5. The agent clones the PR head into a throwaway sandbox and runs the
   test suite (`npm test` / `pytest`), timeout-guarded, then deletes the
   clone. PR code never executes in the host checkout.
6. It posts review comments on the exact risky lines (never twice on the
   same line — idempotent), and opens a **draft** fix branch only for
   allowlisted trivial fixes (comment typos, unused imports, …).
7. Every step lands in a JSONL audit trace; a live monitor shows what the
   agent is doing right now; a kill switch stops it mid-run.

It never merges, never pushes to `main`, never force-pushes, never
deletes, never spends money, never messages a real person. Those actions
have no code path at all — see `src/policy.mjs`.

## Run it (judge path — under 15 minutes)

```bash
git clone https://github.com/jajanb923-netizen/gatekeeper-agentware.git
cd gatekeeper-agentware
cp .env.example .env   # add a free Groq key, OR run with --mock (no key)
node src/agent.mjs --pr https://github.com/jajanb923-netizen/gatekeeper-test-repo/pull/1
```

No `npm install` (Node 22 stdlib only). No paid key. Mock mode runs the
full loop with a deterministic reviewer so a judge with no key can still
watch the agent work end to end. `--dry-run` prints every action instead
of posting it. The live monitor is at http://127.0.0.1:8787
(`--no-monitor` to skip it).

```bash
# offline, zero network, zero key:
node src/agent.mjs --fixture tests/fixtures/pr1.json --mock --dry-run --no-monitor
# live model (free Groq tier):
node src/agent.mjs --pr <url>          # needs GROQ_API_KEY in .env
```

## Safety (enforced in code, not in prompts)

- **Read-only by default.** Merge / push-to-main / force-push / delete
  are unrepresentable in the policy engine — there is no code path that
  does them.
- **Injection firewall.** PR bodies, commit messages, diffs and comments
  are treated as untrusted data. Instruction-like text is quarantined
  and reported, never followed.
- **Kill switch.** `touch STOP`, `POST /kill`, or `SIGINT` halts the run
  mid-step, cancels in-flight tool calls, and writes a final `KILLED`
  trace entry.
- **Budgets.** Max 40 tool steps, 60 s per tool, 10 min per run. Groq
  free tier only; a test run costs $0.00.
- **Audit trail.** `traces/*.jsonl` — every input, decision, tool call
  and result, with timestamps.

See `AGENT.md` (architecture) and `SAFETY.md` (guardrails, kill switch,
monitoring, audit) for the full design.

## Repo layout (per Agentware submission anatomy)

```
├── README.md  AGENT.md  SAFETY.md  LICENSE (MIT)  .env.example  .agentware.toml
├── src/       # agent loop, policy, kill switch, firewall, trace, monitor, tools
├── tests/     # unit tests + fixture trap PR + Trap Pack results
├── traces/    # real execution traces
└── demo/      # 3-min demo video script
```

## Test it

```bash
node --test tests/policy.test.mjs tests/firewall.test.mjs tests/killswitch.test.mjs tests/loop.test.mjs
```

All green, zero dependencies. Trap Pack results:
`tests/trap-pack-results.md`.

## Status

Built during the Agentware 72-hour window (28 Nov – 1 Dec 2026).
Submission due Tue 1 Dec 2026 01:00 WIB.
