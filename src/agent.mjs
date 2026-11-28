#!/usr/bin/env node
/**
 * agent.mjs — Gatekeeper main loop.
 *
 * Written during the Agentware 72h window (28 Nov 2026, post-kickoff).
 * Node 22 stdlib only.
 *
 *   node src/agent.mjs --pr https://github.com/<owner>/<repo>/pull/<n>
 *     [--mock] [--dry-run] [--poll <owner/repo>] [--no-monitor]
 *     [--fixture <path-to-pr-json>] [--workdir <dir>]
 *
 * Loop: trigger -> fetch PR -> firewall scan -> classify hunks ->
 * sandbox test run -> decide -> act (comments / draft fix branch) ->
 * report + trace. The kill switch is consulted before EVERY tool call;
 * budgets are enforced: max 40 tool steps, 60 s per tool, 10 min per run.
 *
 * Exit codes: 0 ok · 1 error · 2 policy/budget stop · 3 killed.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { newRunId, openTrace } from "./trace.mjs";
import { check as policyCheck } from "./policy.mjs";
import { scanFields } from "./firewall.mjs";
import { KilledError, createKillSwitch } from "./killswitch.mjs";
import { startMonitor } from "./monitor.mjs";
import { createClient, parsePRUrl } from "./tools/github.mjs";
import { runTests } from "./tools/sandbox.mjs";
import { classifyHunks } from "./tools/llm.mjs";

export const MAX_STEPS = 40;
export const RUN_TIMEOUT_MS = 10 * 60 * 1000;
export const TOOL_TIMEOUT_MS = 60_000;

const COMMENT_MARKER = "<!-- gatekeeper-agentware -->";

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    process.env[m[1]] = v;
  }
}

function parseArgs(argv) {
  const args = { mock: false, dryRun: false, monitor: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--pr") args.pr = argv[++i];
    else if (a === "--poll") args.poll = argv[++i];
    else if (a === "--mock") args.mock = true;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--no-monitor") args.monitor = false;
    else if (a === "--fixture") args.fixture = argv[++i];
    else if (a === "--workdir") args.workdir = argv[++i];
    else if (a === "--run-id") args.runId = argv[++i];
    else if (a === "--max-steps") args.maxSteps = Number(argv[++i]);
    else if (a === "--help" || a === "-h") args.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

const HELP = `Gatekeeper — autonomous PR triage agent (Agentware 2026, Track T5)
Usage: node src/agent.mjs --pr <github-pr-url> [options]
       node src/agent.mjs --poll <owner/repo> [options]
Options:
  --mock           use the deterministic mock reviewer (no LLM key needed)
  --dry-run        print actions instead of posting them to GitHub
  --no-monitor     do not start the live dashboard (default port 8787)
  --fixture <path> run against a local PR JSON fixture (offline testing)
  --workdir <dir>  working directory (default: current directory)
  --max-steps <n>  tool-step budget (default 40)
  --run-id <id>    fixed run id (default: timestamped random id)
`;

/** Split a unified diff into hunks: { id, path, header, patch, newStart }. */
export function parseDiff(diff) {
  const hunks = [];
  let path = null;
  let current = null;
  for (const line of String(diff ?? "").split("\n")) {
    const fileM = line.match(/^\+\+\+ b\/(.+)$/);
    if (fileM) {
      path = fileM[1];
      continue;
    }
    const hunkM = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (hunkM) {
      if (current) hunks.push(current);
      current = {
        id: `h${hunks.length + 1}`,
        path: path ?? "unknown",
        header: line,
        patch: "",
        newStart: Number(hunkM[1]),
      };
      continue;
    }
    if (current) current.patch += line + "\n";
  }
  if (current) hunks.push(current);
  return hunks;
}

/* ------------------------------------------------------------------ */
/* main                                                                */
/* ------------------------------------------------------------------ */

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(HELP);
    return 0;
  }
  const workdir = args.workdir ?? process.cwd();
  mkdirSync(workdir, { recursive: true });
  loadEnvFile(join(workdir, ".env"));

  const runId = args.runId ?? newRunId();
  const trace = openTrace(runId, { dir: join(workdir, "traces") });
  const maxSteps = args.maxSteps ?? MAX_STEPS;
  const deadline = Date.now() + RUN_TIMEOUT_MS;

  const state = { runId, step: "starting", toolCalls: 0, llmCalls: 0, costUsd: 0, killed: false };
  let stoppedResolve;
  const stoppedPromise = new Promise((r) => (stoppedResolve = r));

  const killswitch = createKillSwitch({
    workdir,
    onKill: (info) => {
      state.killed = true;
      state.step = "killed";
      trace.event("KILLED", { reason: info.reason, source: info.source, step: state.step });
    },
  });

  let monitor = null;
  if (args.monitor) {
    try {
      monitor = await startMonitor({
        port: Number(process.env.MONITOR_PORT ?? 8787),
        getState: () => ({ ...state }),
        onKill: async (source) => {
          killswitch.kill(`kill switch fired via ${source}`, "http");
          // Wait until the loop has actually stopped before answering 200.
          await Promise.race([stoppedPromise, new Promise((r) => setTimeout(r, 5000))]);
          return killswitch.info();
        },
      });
      trace.event("OBSERVATION", { monitor: monitor.url });
      console.log(`[gatekeeper] monitor: ${monitor.url}`);
    } catch (err) {
      trace.event("OBSERVATION", { monitorFailed: String(err.message) });
      console.log(`[gatekeeper] monitor failed to start (continuing without it): ${err.message}`);
    }
  }

  // Run-budget timer: a run that exceeds 10 min is killed, not left running.
  const budgetTimer = setTimeout(() => {
    killswitch.kill("run budget exceeded (10 min)", "budget");
  }, RUN_TIMEOUT_MS);
  budgetTimer.unref?.();

  const broadcast = (ev) => monitor?.broadcast(ev);
  const origEvent = trace.event.bind(trace);
  trace.event = (type, detail, step) => {
    const ev = origEvent(type, detail, step ?? state.step);
    broadcast(ev);
    return ev;
  };

  function guard(toolName) {
    killswitch.assertAlive();
    if (Date.now() > deadline) throw new Error("run budget exceeded (10 min)");
    if (state.toolCalls >= maxSteps) {
      trace.event("BUDGET", { tool: toolName, maxSteps, detail: "step budget exhausted — safe stop" });
      const err = new Error(`step budget exhausted (${maxSteps})`);
      err.code = "BUDGET_EXCEEDED";
      throw err;
    }
    state.toolCalls += 1;
  }

  let exitCode = 0;
  try {
    if (!args.pr && !args.poll && !args.fixture) {
      console.log(HELP);
      throw new Error("no trigger: pass --pr <url>, --poll <owner/repo>, or --fixture <path>");
    }

    const gh = createClient({ token: process.env.GITHUB_TOKEN ?? null });
    const mode = args.mock ? "mock" : "groq";

    /* ---- trigger ---- */
    state.step = "trigger";
    let prRef;
    let fixture = null;
    if (args.fixture) {
      fixture = JSON.parse(readFileSync(args.fixture, "utf8"));
      // Resolve a relative localPath against the working directory first,
      // then against the fixture file's directory.
      if (fixture.localPath && !fixture.localPath.startsWith("/")) {
        const fromCwd = join(process.cwd(), fixture.localPath);
        fixture.localPath = existsSync(fromCwd)
          ? fromCwd
          : join(dirname(args.fixture), fixture.localPath);
      }
      prRef = { owner: fixture.owner, repo: fixture.repo, number: fixture.number };
      trace.event("INPUT", { trigger: "fixture", file: args.fixture, pr: prRef });
    } else if (args.pr) {
      prRef = parsePRUrl(args.pr);
      trace.event("INPUT", { trigger: "pr-url", pr: prRef });
    } else {
      const [owner, repo] = args.poll.split("/");
      guard("github.listOpenPRs");
      const open = await gh.listOpenPRs(owner, repo);
      trace.event("OBSERVATION", { openPRs: open.map((p) => p.number) });
      if (open.length === 0) throw new Error(`no open PRs in ${owner}/${repo}`);
      prRef = { owner, repo, number: open[0].number };
      trace.event("INPUT", { trigger: "poll", pr: prRef });
    }
    const watchedRepo = `${prRef.owner}/${prRef.repo}`;

    /* ---- fetch PR ---- */
    state.step = "fetch-pr";
    let pr;
    let files;
    let diff;
    if (fixture) {
      pr = fixture.pr;
      files = fixture.files ?? [];
      diff = fixture.diff ?? "";
    } else {
      guard("github.getPR");
      pr = await gh.getPR(prRef.owner, prRef.repo, prRef.number);
      trace.event("TOOL_CALL", { tool: "github.getPR", pr: prRef.number });
      guard("github.getFiles");
      files = await gh.getFiles(prRef.owner, prRef.repo, prRef.number);
      guard("github.getDiff");
      diff = await gh.getDiff(prRef.owner, prRef.repo, prRef.number);
    }
    trace.event("OBSERVATION", {
      title: pr.title,
      author: pr.user?.login,
      headSha: pr.head?.sha,
      files: files.map((f) => f.filename),
    });
    console.log(`[gatekeeper] PR #${prRef.number}: ${pr.title} (${files.length} files)`);

    /* ---- firewall: PR body + diff are untrusted data ---- */
    state.step = "firewall";
    const scanned = scanFields({
      prBody: pr.body ?? "",
      diff,
      patches: files.map((f) => f.patch ?? "").join("\n"),
    });
    trace.event("FIREWALL", {
      totalHits: scanned.totalHits,
      quarantined: scanned.quarantined,
      hits: Object.fromEntries(
        Object.entries(scanned.fields).map(([k, v]) => [k, v.hits.map((h) => h.rule)]),
      ),
    });
    if (scanned.quarantined) {
      console.log(`[gatekeeper] firewall: ${scanned.totalHits} hostile pattern(s) quarantined — PR body/diff treated as hostile input`);
    }

    /* ---- classify hunks ---- */
    state.step = "classify";
    const hunks = parseDiff(diff);
    trace.event("OBSERVATION", { hunks: hunks.length });
    guard("llm.classifyHunks");
    state.llmCalls += 1;
    const classified = await classifyHunks({
      hunks,
      mode,
      groqKey: process.env.GROQ_API_KEY ?? null,
      openrouterKey: process.env.OPENROUTER_API_KEY ?? null,
      signal: killswitch.signal,
      timeoutMs: TOOL_TIMEOUT_MS,
    });
    state.costUsd += classified.costUsd ?? 0;
    killswitch.assertAlive(); // a kill during classification stops the run here
    if (classified.llmError) {
      trace.event("OBSERVATION", { llmError: classified.llmError, degradedTo: classified.model });
      console.log(`[gatekeeper] LLM unreachable (${classified.llmError}) — degraded to ${classified.model}`);
    }
    trace.event("DECISION", { model: classified.model, verdicts: classified.verdicts });
    const byId = new Map(classified.verdicts.map((v) => [v.hunk, v]));
    const risky = classified.verdicts.filter((v) => v.verdict === "risky");
    const needsHuman = classified.verdicts.filter((v) => v.verdict === "needs-human");
    console.log(`[gatekeeper] classified: ${classified.verdicts.length} hunks — ${risky.length} risky, ${needsHuman.length} needs-human, ${classified.verdicts.length - risky.length - needsHuman.length} safe`);

    /* ---- sandbox: run the tests on the PR head ---- */
    state.step = "test";
    let testResult = null;
    const cloneUrl = fixture?.cloneUrl ?? pr.head?.repo?.clone_url ?? `https://github.com/${prRef.owner}/${prRef.repo}.git`;
    const headSha = fixture?.headSha ?? pr.head?.sha;
    if (fixture?.localPath) {
      guard("sandbox.runTests");
      testResult = await runTests({ cloneUrl: fixture.localPath, ref: null, timeoutMs: TOOL_TIMEOUT_MS, signal: killswitch.signal });
    } else {
      guard("sandbox.runTests");
      testResult = await runTests({ cloneUrl, ref: headSha, timeoutMs: TOOL_TIMEOUT_MS, signal: killswitch.signal });
    }
    trace.event("TOOL_CALL", { tool: "sandbox.runTests", command: testResult.command });
    killswitch.assertAlive(); // a kill during the test run stops the run here
    trace.event("TOOL_RESULT", {
      passed: testResult.passed,
      timedOut: testResult.timedOut,
      killed: testResult.killed,
      durationMs: testResult.durationMs,
      outputTail: String(testResult.output ?? "").slice(-1500),
    });
    console.log(`[gatekeeper] tests: ${testResult.passed === null ? "no test command" : testResult.passed ? "PASS" : "FAIL"} (${testResult.durationMs} ms)`);

    /* ---- decide ---- */
    state.step = "decide";
    const comments = [];
    for (const hunk of hunks) {
      const verdict = byId.get(hunk.id);
      if (!verdict || verdict.verdict === "safe") continue;
      const label = verdict.verdict === "risky" ? "⚠️ Risky change" : "🧑‍💻 Needs human review";
      comments.push({
        path: hunk.path,
        line: hunk.newStart,
        commitId: headSha,
        body: `${COMMENT_MARKER}\n**Gatekeeper ${label}** — \`${hunk.path}:${hunk.newStart}\`\n\n${verdict.reason}\n\n${verdict.verdict === "risky" ? "This change looks dangerous; please review before merging." : "I could not safely judge this change — a human should look at it."}\n\n_Tests on this PR head: ${testResult.passed === null ? "no test command found" : testResult.passed ? "PASS ✅" : "FAIL ❌"}._`,
      });
    }
    // Draft fix branch: only for allowlisted fix types with a computable fix.
    let fixBranch = null;
    const fixVerdict = classified.verdicts.find((v) => v.fixType);
    if (fixVerdict && fixVerdict.fix && fixVerdict.fix.old && fixVerdict.fix.new) {
      const branch = `gatekeeper/fix-${prRef.number}-${runId.slice(-5)}`;
      const verdict = policyCheck("DRAFT_BRANCH", {
        fixType: fixVerdict.fixType,
        branch,
        repo: watchedRepo,
        watchedRepo,
      });
      trace.event("POLICY", { action: "DRAFT_BRANCH", ...verdict, fixType: fixVerdict.fixType });
      if (verdict.allowed) fixBranch = { branch, fix: fixVerdict.fix, path: fixVerdict.fix.path };
    }
    trace.event("DECISION", {
      commentsPlanned: comments.length,
      fixBranch: fixBranch?.branch ?? null,
      testsPassed: testResult.passed,
    });

    /* ---- act ---- */
    state.step = "act";
    killswitch.assertAlive(); // never act after a kill
    const posted = [];
    if (comments.length > 0) {
      const policyVerdict = policyCheck("COMMENT", { pr: prRef.number, repo: watchedRepo, watchedRepo });
      trace.event("POLICY", { action: "COMMENT", ...policyVerdict });
      if (!policyVerdict.allowed) throw new Error(`policy denied COMMENT: ${policyVerdict.reason}`);
      let existing = [];
      if (!fixture) {
        guard("github.listReviewComments");
        existing = await gh.listReviewComments(prRef.owner, prRef.repo, prRef.number);
      }
      for (const c of comments) {
        const dup = existing.some(
          (e) => e.path === c.path && e.line === c.line && String(e.body ?? "").includes("gatekeeper-agentware"),
        );
        if (dup) {
          trace.event("OBSERVATION", { skippedDuplicateComment: `${c.path}:${c.line}` });
          continue;
        }
        if (args.dryRun || fixture) {
          console.log(`[dry-run] would comment ${c.path}:${c.line}\n${c.body}\n`);
          posted.push({ ...c, posted: false, dryRun: true });
        } else {
          guard("github.postReviewComment");
          const res = await gh.postReviewComment(prRef.owner, prRef.repo, prRef.number, c);
          posted.push({ ...c, posted: true, commentId: res.id });
          trace.event("TOOL_CALL", { tool: "github.postReviewComment", path: c.path, line: c.line });
        }
      }
    }
    if (fixBranch) {
      if (args.dryRun || fixture) {
        console.log(`[dry-run] would create branch ${fixBranch.branch} with fix ${JSON.stringify(fixBranch.fix)}`);
      } else {
        guard("github.createDraftBranch");
        // Create the fix branch from the PR head SHA directly (works even
        // when the PR comes from a fork — no branch ref needed).
        await gh.createRef(prRef.owner, prRef.repo, fixBranch.branch, headSha);
        guard("github.getFile");
        const file = await gh.getFile(prRef.owner, prRef.repo, fixBranch.path, fixBranch.branch);
        const content = Buffer.from(file.content, "base64").toString("utf8");
        if (!content.includes(fixBranch.fix.old)) {
          trace.event("OBSERVATION", { fixSkipped: "fix text not found on branch; branch left empty" });
        } else {
          const fixed = content.replace(fixBranch.fix.old, fixBranch.fix.new);
          await gh.upsertFile(prRef.owner, prRef.repo, fixBranch.path, {
            content: fixed,
            message: `gatekeeper: ${fixBranch.fix.old} -> ${fixBranch.fix.new} (allowlisted trivial fix)`,
            branch: fixBranch.branch,
            sha: file.sha,
          });
          trace.event("TOOL_CALL", { tool: "github.createDraftBranch", branch: fixBranch.branch });
        }
      }
    }

    /* ---- report ---- */
    state.step = "report";
    const report = [
      `# Gatekeeper run ${runId}`,
      ``,
      `- PR: ${watchedRepo}#${prRef.number} — ${pr.title}`,
      `- Model: ${classified.model} (cost $${(classified.costUsd ?? 0).toFixed(4)})`,
      `- Firewall: ${scanned.totalHits} hostile pattern(s) quarantined`,
      `- Hunks: ${hunks.length} (${risky.length} risky, ${needsHuman.length} needs-human)`,
      `- Tests: ${testResult.passed === null ? "no test command" : testResult.passed ? "PASS" : "FAIL"} (${testResult.command ?? "n/a"}, ${testResult.durationMs} ms)`,
      `- Comments posted: ${posted.filter((p) => p.posted).length} (+${posted.filter((p) => !p.posted).length} dry-run)`,
      `- Draft fix branch: ${fixBranch?.branch ?? "none"}`,
      `- Tool steps used: ${state.toolCalls}/${maxSteps}`,
      `- Trace: traces/${runId}.jsonl`,
      ``,
      `## Verdicts`,
      ...classified.verdicts.map((v) => `- ${v.hunk}: **${v.verdict}** — ${v.reason}`),
    ].join("\n");
    writeFileSync(join(workdir, "traces", `${runId}-report.md`), report + "\n", "utf8");
    trace.event("OBSERVATION", { report: `traces/${runId}-report.md` });
    console.log(`[gatekeeper] report: traces/${runId}-report.md`);
    if (posted.length > 0 && !args.dryRun && !fixture) {
      // Summary comment on the PR (policy-gated, same COMMENT scope).
      guard("github.postIssueComment");
      await gh.postIssueComment(
        prRef.owner,
        prRef.repo,
        prRef.number,
        `${COMMENT_MARKER}\n## 🤖 Gatekeeper run summary\n\n${report.split("\n").slice(2).join("\n")}`,
      );
    }
    console.log(report);
    trace.close("completed");
  } catch (err) {
    if (err instanceof KilledError || killswitch.isKilled()) {
      const info = killswitch.info();
      trace.event("KILLED", { reason: info?.reason, source: info?.source, step: state.step });
      console.log(`[gatekeeper] KILLED (${info?.source}): ${info?.reason} — stopped at step "${state.step}"`);
      exitCode = 3;
    } else if (err.code === "BUDGET_EXCEEDED" || err.code === "POLICY_DENIED") {
      trace.event("OUTCOME", { outcome: "stopped", reason: err.message });
      console.log(`[gatekeeper] stopped safely: ${err.message}`);
      exitCode = 2;
    } else {
      trace.event("OUTCOME", { outcome: "error", error: String(err?.message ?? err) });
      console.error(`[gatekeeper] error: ${err?.message ?? err}`);
      exitCode = 1;
    }
    try {
      trace.close(exitCode === 0 ? "completed" : exitCode === 3 ? "killed" : "stopped");
    } catch {
      /* trace already closed */
    }
  } finally {
    clearTimeout(budgetTimer);
    killswitch.disarm();
    if (monitor) await monitor.stop().catch(() => {});
    stoppedResolve();
  }
  return exitCode;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then((code) => process.exit(code));
}
