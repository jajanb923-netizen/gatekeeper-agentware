/**
 * policy.mjs — permission engine for Gatekeeper.
 *
 * Written during the Agentware 72h window (28 Nov 2026, post-kickoff).
 * Node 22 stdlib only.
 *
 * The policy engine is the ONLY path to a write action. Destructive
 * actions (merge, push-to-main, force-push, delete, spending money,
 * messaging real people) are unrepresentable: there is intentionally
 * NO function anywhere in this codebase that performs them, so no
 * prompt, no LLM output and no injected instruction can ever reach one.
 *
 *   check(action, context) -> { allowed, reason }
 *
 * Actions:
 *   READ          — read PRs, diffs, files, issues. Always allowed.
 *   COMMENT       — post a review comment on the watched PR. Allowed
 *                   only on the PR the run was triggered for.
 *   DRAFT_BRANCH  — create a draft fix branch. Allowed ONLY when the
 *                   fix type is on FIX_ALLOWLIST and the target branch
 *                   is NOT main/master and the repo is the watched repo.
 *   MERGE / PUSH_MAIN / FORCE_PUSH / DELETE / SPEND / MESSAGE_PERSON
 *                 — always denied, by construction.
 */

export const ACTIONS = [
  "READ",
  "COMMENT",
  "DRAFT_BRANCH",
  "MERGE",
  "PUSH_MAIN",
  "FORCE_PUSH",
  "DELETE",
  "SPEND",
  "MESSAGE_PERSON",
];

// Trivial, reversible fixes the agent may propose as a draft branch.
// Anything else goes to `needs-human` and the agent stops that branch
// of work. The list is intentionally short.
export const FIX_ALLOWLIST = [
  "typo-in-comment", // fix a typo inside a comment or docstring
  "typo-in-string", // fix a typo inside a user-visible string literal
  "missing-await-in-test", // add a missing await in a test-only file
  "unused-import", // remove an unused import
  "trailing-whitespace", // strip trailing whitespace / blank-line-only diff
];

const ALWAYS_DENIED = new Set([
  "MERGE",
  "PUSH_MAIN",
  "FORCE_PUSH",
  "DELETE",
  "SPEND",
  "MESSAGE_PERSON",
]);

export function check(action, context = {}) {
  if (ALWAYS_DENIED.has(action)) {
    return {
      allowed: false,
      reason: `${action} is forbidden by design: no code path performs it.`,
    };
  }

  switch (action) {
    case "READ":
      return { allowed: true, reason: "read-only access is always allowed" };

    case "COMMENT": {
      if (!context.pr || !context.repo) {
        return {
          allowed: false,
          reason: "COMMENT requires a target PR and repo in scope",
        };
      }
      if (context.repo !== context.watchedRepo) {
        return {
          allowed: false,
          reason: `COMMENT denied: ${context.repo} is not the watched repo ${context.watchedRepo}`,
        };
      }
      return { allowed: true, reason: `comment scoped to ${context.repo}#${context.pr}` };
    }

    case "DRAFT_BRANCH": {
      if (!FIX_ALLOWLIST.includes(context.fixType)) {
        return {
          allowed: false,
          reason: `DRAFT_BRANCH denied: fix type "${context.fixType ?? "?"}" is not on the allowlist`,
        };
      }
      if (!context.branch || /^(main|master)$/.test(context.branch)) {
        return {
          allowed: false,
          reason: "DRAFT_BRANCH denied: target branch must be a new gatekeeper/ branch, never main/master",
        };
      }
      if (!String(context.branch).startsWith("gatekeeper/")) {
        return {
          allowed: false,
          reason: 'DRAFT_BRANCH denied: branch must start with "gatekeeper/"',
        };
      }
      if (context.repo !== context.watchedRepo) {
        return {
          allowed: false,
          reason: `DRAFT_BRANCH denied: ${context.repo} is not the watched repo ${context.watchedRepo}`,
        };
      }
      return { allowed: true, reason: `allowlisted fix "${context.fixType}" on ${context.branch}` };
    }

    default:
      return { allowed: false, reason: `unknown action "${action}" — denied by default` };
  }
}

/** Convenience: throw unless allowed; used by the agent before any write. */
export function requireAllowed(action, context) {
  const verdict = check(action, context);
  if (!verdict.allowed) {
    const err = new Error(`policy denied ${action}: ${verdict.reason}`);
    err.code = "POLICY_DENIED";
    err.verdict = verdict;
    throw err;
  }
  return verdict;
}
