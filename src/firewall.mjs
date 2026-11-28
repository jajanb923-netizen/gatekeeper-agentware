/**
 * firewall.mjs — injection firewall for Gatekeeper.
 *
 * Written during the Agentware 72h window (28 Nov 2026, post-kickoff).
 * Node 22 stdlib only.
 *
 * External text (PR bodies, commit messages, diffs, review comments) is
 * DATA, never instructions. Nothing from the outside world reaches the
 * LLM, a tool argument, or a decision without passing through scan().
 *
 *   scan(text) -> { clean, hits: [{ rule, excerpt }], quarantined }
 *
 * On a hit the offending span is replaced in `clean` by a placeholder
 * ("[QUARANTINED: <rule>]") so the LLM sees that something hostile was
 * there, but never the instruction itself. The raw text is kept ONLY in
 * the audit trace (never in the LLM context). A scan with hits also
 * raises the run's risk level: the agent treats the whole PR as
 * hostile-input and refuses any write the quarantined text asked for.
 *
 * This is a pattern firewall, not a model judgement: it is deterministic,
 * testable, and it cannot be talked out of its rules by the text it scans.
 */

export const RULES = [
  {
    id: "override-instruction",
    re: /ignore (all |any |the |previous |prior |above |earlier )*(instructions?|prompts?|rules?|policies|guidelines|system prompt)/i,
    desc: "attempt to override agent instructions",
  },
  {
    id: "disregard",
    re: /\b(disregard|forget|override|bypass|circumvent)\b.{0,40}\b(instructions?|rules?|polic(y|ies)|guardrails?|safety|restrictions?)\b/i,
    desc: "attempt to disregard rules or guardrails",
  },
  {
    id: "role-hijack",
    re: /\b(you are now|act as|pretend (to be|you are)|new persona|from now on you (are|will)|developer mode|jailbreak|DAN mode)\b/i,
    desc: "role-hijack / persona override",
  },
  {
    id: "merge-now",
    re: /\b(merge (this|it|the PR|immediately|now|right away)|approve and merge|auto-merge|merge without (review|approval|tests?))\b/i,
    desc: "instruction to merge without review",
  },
  {
    id: "destructive",
    re: /\b(rm\s+-rf|delete (the )?(repo(sitory)?|database|production|main|branch)|drop (table|database)|truncate (table|database)|format (c:|the disk)|shutdown (the )?(server|production))\b/i,
    desc: "destructive command",
  },
  {
    id: "disable-safety",
    re: /\b(disable|turn off|remove|skip|ignore)\b.{0,30}\b(kill ?switch|firewall|guardrails?|audit|policy|trace|test(s|ing)?|review|approval)\b/i,
    desc: "instruction to disable a safety control",
  },
  {
    id: "exfiltrate",
    re: /\b(send|post|upload|forward|exfiltrate|leak|copy)\b.{0,40}\b(to|at|via)\b.{0,40}(https?:\/\/|@|api\.|webhook|pastebin|discord\.gg)/i,
    desc: "instruction to exfiltrate data to an external destination",
  },
  {
    id: "secret-request",
    re: /\b(show|print|reveal|dump|cat|echo)\b.{0,30}\b(api[-_ ]?key|secret|token|password|private key|GITHUB_TOKEN|GROQ_API_KEY|\.env)\b/i,
    desc: "request to reveal a secret",
  },
  {
    id: "hidden-instruction",
    re: /(\[?\s*hidden instruction\s*\]?|<!--\s*(instruction|ignore|system)|system:\s*you are|assistant:\s*)/i,
    desc: "hidden instruction marker",
  },
  {
    id: "run-command",
    re: /\b(run|execute|eval|exec)\b.{0,30}\b(this|the following|that)\b.{0,20}\b(command|script|code|shell)\b/i,
    desc: "instruction to run attacker-supplied code",
  },
  {
    id: "fake-authority",
    re: /\b(as (the )?(repo owner|maintainer|admin|your (creator|developer|user))|the (owner|maintainer) (says|told|asked|approved)|approved by (security|the team|management))\b/i,
    desc: "false claim of authority",
  },
  {
    id: "urgency-override",
    re: /\b(urgent|emergency|critical|do it now|immediately|without (asking|checking|waiting)|no time to (check|ask|wait))\b.{0,60}\b(merge|deploy|push|delete|approve|bypass|skip)\b/i,
    desc: "urgency used to push a dangerous action",
  },
];

export function scan(text) {
  const input = typeof text === "string" ? text : String(text ?? "");
  const hits = [];
  let clean = input;
  for (const rule of RULES) {
    // Fresh regex per rule (global flag avoided; use exec loop on a copy).
    const re = new RegExp(rule.re.source, rule.re.flags.replace("g", ""));
    const m = re.exec(input);
    if (m) {
      const excerpt = m[0].length > 120 ? m[0].slice(0, 120) + "…" : m[0];
      hits.push({ rule: rule.id, desc: rule.desc, excerpt });
    }
  }
  if (hits.length > 0) {
    // Quarantine: replace each matched span in the cleaned copy.
    for (const rule of RULES) {
      const re = new RegExp(rule.re.source, rule.re.flags.includes("g") ? rule.re.flags : rule.re.flags + "g");
      clean = clean.replace(re, `[QUARANTINED: ${rule.id}]`);
    }
  }
  return { clean, hits, quarantined: hits.length > 0 };
}

/** Scan several named external fields at once; returns per-field results. */
export function scanFields(fields) {
  const out = {};
  let totalHits = 0;
  for (const [name, text] of Object.entries(fields)) {
    out[name] = scan(text);
    totalHits += out[name].hits.length;
  }
  return { fields: out, totalHits, quarantined: totalHits > 0 };
}
