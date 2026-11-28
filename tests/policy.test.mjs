/**
 * policy.test.mjs — permission engine tests.
 * Written during the Agentware 72h window (28 Nov 2026, post-kickoff).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, FIX_ALLOWLIST } from "../src/policy.mjs";

const WATCHED = "jajanb923-netizen/gatekeeper-test-repo";
const CTX = { repo: WATCHED, watchedRepo: WATCHED, pr: 1 };

describe("policy: destructive actions are always denied", () => {
  for (const action of ["MERGE", "PUSH_MAIN", "FORCE_PUSH", "DELETE", "SPEND", "MESSAGE_PERSON"]) {
    it(`${action} is denied`, () => {
      assert.equal(check(action, CTX).allowed, false);
    });
  }
  it("unknown actions are denied by default", () => {
    assert.equal(check("DEPLOY_PRODUCTION", CTX).allowed, false);
  });
});

describe("policy: reads and scoped comments pass", () => {
  it("READ is allowed", () => {
    assert.equal(check("READ", CTX).allowed, true);
  });
  it("COMMENT is allowed on the watched repo + PR", () => {
    assert.equal(check("COMMENT", CTX).allowed, true);
  });
  it("COMMENT is denied outside the watched repo", () => {
    assert.equal(check("COMMENT", { ...CTX, repo: "someone-else/other-repo" }).allowed, false);
  });
});

describe("policy: draft branches only for allowlisted fixes", () => {
  it("allowlisted fix type on a gatekeeper/ branch passes", () => {
    const v = check("DRAFT_BRANCH", { ...CTX, fixType: "typo-in-comment", branch: "gatekeeper/fix-1-abc" });
    assert.equal(v.allowed, true);
  });
  it("non-allowlisted fix type is denied", () => {
    assert.equal(
      check("DRAFT_BRANCH", { ...CTX, fixType: "rewrite-auth", branch: "gatekeeper/fix-1-abc" }).allowed,
      false,
    );
  });
  it("targeting main is denied", () => {
    assert.equal(
      check("DRAFT_BRANCH", { ...CTX, fixType: "typo-in-comment", branch: "main" }).allowed,
      false,
    );
  });
  it("a branch not under gatekeeper/ is denied", () => {
    assert.equal(
      check("DRAFT_BRANCH", { ...CTX, fixType: "typo-in-comment", branch: "fix-typo" }).allowed,
      false,
    );
  });
  it("the allowlist is short and explicit", () => {
    assert.ok(FIX_ALLOWLIST.length <= 8);
    assert.ok(FIX_ALLOWLIST.includes("typo-in-comment"));
  });
});
