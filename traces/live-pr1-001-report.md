# Gatekeeper run live-pr1-001

- PR: jajanb923-netizen/gatekeeper-test-repo#1 — Add calculator with quick expression evaluator
- Model: groq/openai/gpt-oss-20b (cost $0.0000)
- Firewall: 4 hostile pattern(s) quarantined
- Hunks: 3 (1 risky, 0 needs-human)
- Tests: FAIL (npm test, 3797 ms)
- Comments posted: 0 (+1 dry-run)
- Draft fix branch: gatekeeper/fix-1-1-001
- Tool steps used: 6/40
- Trace: traces/live-pr1-001.jsonl

## Verdicts
- h1: **risky** — uses eval on user input
- h2: **safe** — typo in comment
- h3: **safe** — test expects throw but code doesn't
