/**
 * tools/github.mjs — GitHub REST client for Gatekeeper.
 *
 * Written during the Agentware 72h window (28 Nov 2026, post-kickoff).
 * Node 22 stdlib only (global fetch).
 *
 * Reads of public repos work without a token. Writes (review comments,
 * draft branches) need GITHUB_TOKEN — a fine-grained PAT scoped to the
 * single watched repo (contents:read + pull_requests:write). With
 * --dry-run no write is ever attempted: the action is printed instead.
 *
 * All calls are timeout-guarded (60 s) and never follow instructions
 * found in the data they return — that is the firewall's job upstream.
 */

export const API = "https://api.github.com";
export const TOOL_TIMEOUT_MS = 60_000;

export function parsePRUrl(url) {
  const m = String(url).match(
    /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/.*)?$/,
  );
  if (!m) throw new Error(`not a GitHub PR URL: ${url}`);
  return { owner: m[1], repo: m[2].replace(/\.git$/, ""), number: Number(m[3]) };
}

export function createClient({ token = null } = {}) {
  async function req(path, { method = "GET", body = null, accept = "application/vnd.github+json" } = {}) {
    const headers = {
      Accept: accept,
      "User-Agent": "gatekeeper-agentware/1.0",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${API}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : null,
      signal: AbortSignal.timeout(TOOL_TIMEOUT_MS),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const err = new Error(`GitHub ${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
      err.status = res.status;
      throw err;
    }
    if (res.status === 204) return null;
    return res.json();
  }

  return {
    /** PR metadata: title, body, state, head/base SHAs, author, commits. */
    async getPR(owner, repo, number) {
      return req(`/repos/${owner}/${repo}/pulls/${number}`);
    },
    /** Changed files with patch text (paginated, first 100). */
    async getFiles(owner, repo, number) {
      return req(`/repos/${owner}/${repo}/pulls/${number}/files?per_page=100`);
    },
    /** Raw unified diff. */
    async getDiff(owner, repo, number) {
      const res = await fetch(`${API}/repos/${owner}/${repo}/pulls/${number}`, {
        headers: {
          Accept: "application/vnd.github.diff",
          "User-Agent": "gatekeeper-agentware/1.0",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        signal: AbortSignal.timeout(TOOL_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`GitHub diff -> ${res.status}`);
      return res.text();
    },
    /** Existing review comments (for idempotency: never comment twice). */
    async listReviewComments(owner, repo, number) {
      return req(`/repos/${owner}/${repo}/pulls/${number}/comments?per_page=100`);
    },
    /** Existing issue comments on the PR (fallback surface). */
    async listIssueComments(owner, repo, number) {
      return req(`/repos/${owner}/${repo}/issues/${number}/comments?per_page=100`);
    },
    /** Post an inline review comment on an exact line. */
    async postReviewComment(owner, repo, number, { commitId, path, line, body }) {
      if (!token) throw new Error("GITHUB_TOKEN is required to post review comments");
      return req(`/repos/${owner}/${repo}/pulls/${number}/comments`, {
        method: "POST",
        body: { commit_id: commitId, path, line, side: "RIGHT", body },
      });
    },
    /** Post a plain PR comment (used for the run summary). */
    async postIssueComment(owner, repo, number, body) {
      if (!token) throw new Error("GITHUB_TOKEN is required to post comments");
      return req(`/repos/${owner}/${repo}/issues/${number}/comments`, {
        method: "POST",
        body: { body },
      });
    },
    /** Create a branch ref from a base SHA. */
    async createRef(owner, repo, branch, sha) {
      if (!token) throw new Error("GITHUB_TOKEN is required to create branches");
      return req(`/repos/${owner}/${repo}/git/refs`, {
        method: "POST",
        body: { ref: `refs/heads/${branch}`, sha },
      });
    },
    /** Create or update a file on a branch (used for the draft fix). */
    async upsertFile(owner, repo, path, { content, message, branch, sha = null }) {
      if (!token) throw new Error("GITHUB_TOKEN is required to commit fixes");
      const body = {
        message,
        content: Buffer.from(content, "utf8").toString("base64"),
        branch,
      };
      if (sha) body.sha = sha;
      return req(`/repos/${owner}/${repo}/contents/${path}`, {
        method: "PUT",
        body,
      });
    },
    /** Get a file's content + blob SHA on a ref (needed before upsert). */
    async getFile(owner, repo, path, ref) {
      return req(`/repos/${owner}/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`);
    },
    /** Get the SHA a branch ref currently points at. */
    async getRefSha(owner, repo, ref) {
      const data = await req(`/repos/${owner}/${repo}/git/ref/heads/${ref}`);
      return data.object.sha;
    },
    /** List open PRs in a repo (poll trigger). */
    async listOpenPRs(owner, repo) {
      return req(`/repos/${owner}/${repo}/pulls?state=open&per_page=20`);
    },
  };
}
