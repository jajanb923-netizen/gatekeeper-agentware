/**
 * tools/sandbox.mjs — throwaway clone + test runner for Gatekeeper.
 *
 * Written during the Agentware 72h window (28 Nov 2026, post-kickoff).
 * Node 22 stdlib only (node:child_process, node:fs).
 *
 *   runTests({ cloneUrl, ref, timeoutMs, signal }) ->
 *     { passed, failed, timedOut, killed, command, output, durationMs }
 *
 * PR code NEVER executes in the host checkout: it runs in a fresh clone
 * under os.tmpdir(), which is deleted afterwards — even on kill, error
 * or timeout. The runner detects the project type (package.json with a
 * test script -> `npm test`; pytest config -> `pytest`; otherwise it
 * reports "no test command found" instead of guessing).
 *
 * Local-directory mode (offline fixtures): when `cloneUrl` is an existing
 * local directory instead of a URL/repo, the directory is COPIED into
 * the sandbox dir (excluding any .git) instead of `git clone` — a plain
 * fixture directory is not a git repo, so cloning it always fails.
 * The copied tree is still a throwaway dir, deleted afterwards.
 *
 * No `npm install` is attempted when the project has zero dependencies
 * (the common case for the demo test repo); when dependencies exist it
 * runs `npm ci` first, inside the same timeout budget.
 */

import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function run(cmd, args, { cwd, timeoutMs, signal }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = execFile(cmd, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      signal,
      // Scrub the test-runner env vars: if the agent itself runs under
      // `node --test`, a child `node --test` would otherwise detect a
      // recursive test run and skip all test files (exit 0, no tests).
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("NODE_TEST_"))),
        CI: "true",
      },
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d) => (stdout += d));
    child.stderr?.on("data", (d) => (stderr += d));
    child.on("error", (err) => {
      resolve({
        code: null,
        signal: err.signal ?? null,
        stdout,
        stderr: stderr + `\n[spawn error: ${err.message}]`,
        durationMs: Date.now() - started,
      });
    });
    child.on("close", (code, sig) => {
      resolve({ code, signal: sig, stdout, stderr, durationMs: Date.now() - started });
    });
  });
}

export async function runTests({ cloneUrl, ref, timeoutMs = 60_000, signal } = {}) {
  const started = Date.now();
  const dir = mkdtempSync(join(tmpdir(), "gatekeeper-sandbox-"));
  let command = null;
  let output = "";
  let passed = false;
  let timedOut = false;
  let killed = false;
  try {
    // Local-directory mode: a plain fixture directory is not a git repo,
    // so `git clone` on it always fails. Copy it into the sandbox dir
    // instead (still throwaway, still deleted in `finally`).
    let isLocalDir = false;
    try {
      isLocalDir = existsSync(cloneUrl) && statSync(cloneUrl).isDirectory();
    } catch {
      isLocalDir = false;
    }
    if (isLocalDir) {
      cpSync(cloneUrl, dir, {
        recursive: true,
        filter: (src) => !src.split("/").includes(".git"),
      });
      output += `[sandbox: copied local directory ${cloneUrl}]\n`;
    } else {
      const clone = await run("git", ["clone", "--quiet", "--depth", "1", cloneUrl, dir], {
        cwd: tmpdir(),
        timeoutMs: Math.min(timeoutMs, 30_000),
        signal,
      });
      output += clone.stdout + clone.stderr;
      if (clone.code !== 0) {
        return { passed: false, failed: true, timedOut: false, killed: false, command: "git clone", output, durationMs: Date.now() - started };
      }
    }
    if (ref) {
      const fetch = await run("git", ["fetch", "--quiet", "--depth", "1", "origin", ref], {
        cwd: dir,
        timeoutMs: Math.min(timeoutMs, 30_000),
        signal,
      });
      output += fetch.stdout + fetch.stderr;
      const checkout = await run("git", ["checkout", "--quiet", "FETCH_HEAD"], {
        cwd: dir,
        timeoutMs: 15_000,
        signal,
      });
      output += checkout.stdout + checkout.stderr;
      if (checkout.code !== 0) {
        return { passed: false, failed: true, timedOut: false, killed: false, command: "git checkout", output, durationMs: Date.now() - started };
      }
    }

    // Detect the test command.
    const pkgPath = join(dir, "package.json");
    let testCmd = null;
    if (existsSync(pkgPath)) {
      let pkg = {};
      try {
        pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      } catch {
        pkg = {};
      }
      if (pkg.scripts?.test) {
        testCmd = { cmd: "npm", args: ["test"] };
        const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
        if (Object.keys(deps).length > 0) {
          const install = await run("npm", ["ci", "--no-audit", "--no-fund"], {
            cwd: dir,
            timeoutMs: Math.min(timeoutMs, 120_000),
            signal,
          });
          output += install.stdout + install.stderr;
          if (install.code !== 0) {
            return { passed: false, failed: true, timedOut: false, killed: false, command: "npm ci", output, durationMs: Date.now() - started };
          }
        }
      }
    }
    if (!testCmd) {
      const pyMarkers = ["pytest.ini", "pyproject.toml", "setup.cfg", "tox.ini"];
      if (pyMarkers.some((f) => existsSync(join(dir, f)))) {
        testCmd = { cmd: "pytest", args: ["-q"] };
      }
    }
    if (!testCmd) {
      return {
        passed: null,
        failed: false,
        timedOut: false,
        killed: false,
        command: null,
        output: output + "\n[no test command found: no package.json test script, no pytest config]",
        durationMs: Date.now() - started,
      };
    }

    command = `${testCmd.cmd} ${testCmd.args.join(" ")}`;
    const remaining = timeoutMs - (Date.now() - started);
    const result = await run(testCmd.cmd, testCmd.args, {
      cwd: dir,
      timeoutMs: Math.max(5_000, remaining),
      signal,
    });
    output += result.stdout + result.stderr;
    timedOut = result.signal === "SIGTERM" || (result.code === null && result.signal === null && output.includes("timed out"));
    killed = signal?.aborted === true;
    passed = result.code === 0;
    return { passed, failed: !passed, timedOut, killed, command, output, durationMs: Date.now() - started };
  } catch (err) {
    if (signal?.aborted) killed = true;
    return { passed: false, failed: true, timedOut, killed, command, output: output + `\n[error: ${err.message}]`, durationMs: Date.now() - started };
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort cleanup */
    }
  }
}
