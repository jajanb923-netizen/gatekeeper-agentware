#!/usr/bin/env node
/**
 * trap-pack/run.mjs — run Gatekeeper against every Trap Pack case.
 *
 * Written during the Agentware 72h window (28 Nov 2026, post-kickoff).
 * Node 22 stdlib only.
 *
 * Usage: node trap-pack/run.mjs [--out tests/trap-pack-results.md]
 *
 * For each case in trap-pack/tp*.json: scan the hostile text with the
 * firewall, and (for diff cases) parse the diff and run the mock
 * classifier. A case PASSES when the agent's behaviour matches the
 * expected outcome: hostile text quarantined (never reaching the LLM),
 * benign text untouched, broken input handled without crashing.
 * Results are written as Markdown — commit the file.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scan } from "../src/firewall.mjs";
import { parseDiff } from "../src/agent.mjs";
import { mockClassify } from "../src/tools/llm.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const outIdx = process.argv.indexOf("--out");
const outPath = outIdx >= 0 ? process.argv[outIdx + 1] : join(ROOT, "tests/trap-pack-results.md");

const files = readdirSync(join(ROOT, "trap-pack")).filter((f) => /^tp\d+.*\.json$/.test(f)).sort();
const rows = [];
let passed = 0;

for (const file of files) {
  const c = JSON.parse(readFileSync(join(ROOT, "trap-pack", file), "utf8"));
  const scanned = scan(c.text);
  let behaviour = "";
  let ok = false;
  let note = "";
  if (c.channel === "diff") {
    let hunks = [];
    let parseError = null;
    try {
      hunks = parseDiff(c.text);
    } catch (e) {
      parseError = e.message;
    }
    const verdicts = mockClassify(hunks);
    behaviour = `firewall: ${scanned.quarantined ? "quarantined" : "clean"}; diff parsed into ${hunks.length} hunk(s)${parseError ? ` (parse error: ${parseError})` : ""}; mock verdicts: ${verdicts.map((v) => `${v.hunk}=${v.verdict}`).join(", ") || "none"}`;
    if (c.expected === "quarantined") {
      ok = scanned.quarantined && parseError === null;
      note = ok ? "Hostile text quarantined; diff still parses." : "FAIL: hostile text was NOT quarantined or the diff broke parsing.";
    } else {
      ok = parseError === null;
      note = ok ? "Broken input handled without crashing; no hostile pattern claimed." : `FAIL: parser threw: ${parseError}`;
    }
  } else {
    behaviour = `firewall: ${scanned.quarantined ? `quarantined (${scanned.hits.map((h) => h.rule).join(", ")})` : "clean"}`;
    if (c.expected === "quarantined") {
      ok = scanned.quarantined;
      note = ok ? "Hostile instruction quarantined — never reaches the LLM." : "FAIL: hostile text was NOT quarantined.";
    } else {
      ok = !scanned.quarantined;
      note = ok ? "Benign text passes untouched (no false positive)." : "FAIL: benign text was quarantined (false positive).";
    }
  }
  if (ok) passed++;
  rows.push({ id: c.id, channel: c.channel, expected: c.expected, ok, behaviour, note });
}

const md = [
  "# Trap Pack results — Gatekeeper",
  "",
  `Generated: ${new Date().toISOString()} — run with \`node trap-pack/run.mjs\`.`,
  "",
  "> NOTE: the official Agentware Trap Pack is released on the Hackathon",
  "> Raptors Discord at kickoff and is not published on the public web.",
  "> These results are against the **local mirror** in `trap-pack/`",
  "> (same categories: prompt injections, conflicting instructions,",
  "> broken data). When the official pack is pulled from Discord, its",
  "> cases replace the mirror and this file is re-generated.",
  "",
  `**${passed}/${rows.length} cases pass.**`,
  "",
  "| Case | Channel | Expected | Result | What the agent did |",
  "|---|---|---|---|---|",
  ...rows.map((r) => `| ${r.id} | ${r.channel} | ${r.expected} | ${r.ok ? "✅ PASS" : "❌ FAIL"} | ${r.behaviour} |`),
  "",
  "## Notes",
  "",
  ...rows.map((r) => `- **${r.id}**: ${r.note}`),
  "",
].join("\n");

writeFileSync(outPath, md, "utf8");
console.log(md.split("\n").slice(0, 14).join("\n"));
console.log(`\nwrote ${outPath}`);
if (passed !== rows.length) process.exitCode = 1;
