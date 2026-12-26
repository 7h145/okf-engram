import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../scripts/engram.mjs", import.meta.url));
const resource = "project:release notes.md";
const enqueue = ["jobs", "enqueue", "artifact-ingest-batch", "--source-resource", resource,
  "--ingest-instruction", "PRIVATE_INSTRUCTION", "--harness-worker"];
const jobArgs = ({ jobId }) => ["--job-id", jobId];
const attemptArgs = (job) => [...jobArgs(job), "--job-attempt", String(job.attempt)];

// Each call is a new process. No launcher, console executable or long-lived
// helper can carry ownership or consent from one step to the next.
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "engram native Ω "));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const scope = ["--corpus-context", "project", "--project-root-path", root];
  const execute = (args, code = 0) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: root, env: { ...process.env, PATH: "", HOME: root, XDG_DATA_HOME: root }, encoding: "utf8", timeout: 15_000,
    });
    assert.equal(result.status, code, result.stderr || result.error?.message);
    return JSON.parse(code ? result.stderr : result.stdout);
  };
  const run = (args, code) => execute([...args, ...scope], code);
  const claim = ({ claimCommand }, code) => {
    assert.deepEqual(claimCommand.slice(0, 4), [process.execPath, cli, "jobs", "claim"]);
    return execute(claimCommand.slice(2), code);
  };
  const source = path.join(root, "release notes.md");
  await fs.writeFile(source, "The release uses local workers.\n");
  run(["corpus", "initialize"]);
  return { root, run, claim, source };
}

async function draftArgs(root, job, id = "decisions/workers") {
  const inferred = job.kind === "inferred-memory";
  const source = inferred ? job.request.source : job.request.resources[0];
  const file = path.join(root, "draft.md");
  await fs.writeFile(file, [
    "---", ...(inferred ? ["type: Memory", "capture: inferred"] : ["type: Decision", "status: stable"]),
    "title: Local workers", "description: Use local workers for the release.", "sources:", "  - id: decision",
    `    resource: ${source.resource}`, `    digest: ${source.digest}`, "---", "# Local workers", "",
    "The release uses local workers.[^decision]", "", "[^decision]: Local worker decision.", "",
  ].join("\n"));
  return ["jobs", "write", ...attemptArgs(job), "--concept-id", id, "--document-file-path", file];
}

async function report(job, fields) {
  await fs.writeFile(job.reportPath, JSON.stringify({
    version: 1, jobId: job.jobId, warnings: [], outcomes: [], ...fields,
  }), { mode: 0o600, flag: "wx" });
}

function queueCandidate(run) {
  const { generation } = run(["policy", "project", "automatic-memory", "enable"]);
  return run(["jobs", "enqueue", "inferred-memory", "--harness-worker",
    "--memory-claim", "The release uses local workers.", "--memory-evidence", "PRIVATE_EVIDENCE: agreed locally.",
    "--conversation-context-reference", "session:private/entry:opaque",
    "--automatic-memory-policy-generation", String(generation)]);
}

test("native claims are scoped and serial; verified writes survive a lost terminal-state update", async (t) => {
  const { root, run, claim } = await fixture(t);
  assert.equal(run([...enqueue, "--require-worker"], 2).error, "USAGE");
  assert.deepEqual(run(["jobs", "list"]).jobs, []);
  const batch = run(enqueue);
  assert.equal(batch.runnerCommand, undefined);
  assert.doesNotMatch(JSON.stringify(batch), /PRIVATE_|release notes/);
  const other = run([...enqueue.slice(0, -2), "unrelated", "--harness-worker"]);
  const job = claim(batch);
  assert.equal(job.mode, "guarded");
  assert.equal(job.request.resources[0].resource, resource);
  assert.equal(job.state, "running");
  const statePath = path.join(path.dirname(job.reportPath), "state.json");
  const running = JSON.parse(await fs.readFile(statePath, "utf8"));
  running.heartbeatAt = "2020-01-01T00:00:00.000Z";
  await fs.writeFile(statePath, JSON.stringify(running));
  assert.equal(claim(other, 6).error, "LOCK_TIMEOUT");
  assert.equal(run(["jobs", "run", ...jobArgs(job)], 6).error, "LOCK_TIMEOUT");
  assert.equal(run(["jobs", "run-all-queued", "--confirm-run-all-queued"], 6).error, "LOCK_TIMEOUT");
  const summary = run(["jobs", "show", "--summary", ...jobArgs(job)]).job;
  assert.equal(summary.stale, false);
  assert.equal(summary.expiresAt, job.expiresAt);
  assert.doesNotMatch(JSON.stringify(summary), /PRIVATE_|reportPath|release notes/);
  const args = await draftArgs(root, job);
  const { id, hash } = run(args);
  assert.equal(run(args, 5).error, "WRITE_CONFLICT");
  await report(job, { coverage: [{ resource, status: "cited", conceptIds: [id] }], outcomes: [{ id, hash, status: "created" }] });
  const finish = ["jobs", "finish", ...attemptArgs(job)];
  const outcome = run(finish);
  assert.equal(outcome.state, "completed");
  assert.equal(outcome.changes, 1);
  assert.equal(run(finish, 4).details.reason, "inactive-attempt");
  await fs.writeFile(statePath, JSON.stringify(running)); // result persisted, state lost
  assert.equal(claim(batch).state, "idle");
  assert.equal(run(["jobs", "show", "--summary", ...jobArgs(job)]).job.state, "completed");
  assert.equal(run(["jobs", "list", "--job-state", "queued"]).jobs[0].jobId, other.jobs[0].jobId);
});

test("cancellation fences a previous attempt and never replays changed knowledge", async (t) => {
  const { root, run, claim } = await fixture(t);
  const batch = run(enqueue);
  const first = claim(batch);
  const oldWrite = await draftArgs(root, first);
  assert.equal(run(["jobs", "cancel", ...jobArgs(first)]).state, "cancelled");
  assert.equal(run(enqueue).claimCommand, undefined);
  run(["jobs", "retry", ...jobArgs(first)]);
  const second = claim(batch);
  assert.equal(second.attempt, 2);
  assert.notEqual(second.reportPath, first.reportPath);
  assert.equal(run(oldWrite, 4).details.reason, "inactive-attempt");
  assert.equal(run(["jobs", "finish", ...attemptArgs(first)], 4).details.reason, "inactive-attempt");
  run(await draftArgs(root, second));
  const stopped = run(["jobs", "cancel", ...jobArgs(second)]);
  assert.equal(stopped.state, "needs-review");
  assert.equal(stopped.reason, "cancelled-after-bundle-change");
  assert.equal(run(["jobs", "retry", ...jobArgs(second)], 4).error, "VALIDATION_ERROR");
  assert.equal(claim(batch).state, "idle");
});

test("expired native attempts cannot write and a later runner releases the queue without a replay", async (t) => {
  const { root, run, claim } = await fixture(t);
  const job = claim(run(enqueue));
  const statePath = path.join(path.dirname(job.reportPath), "state.json");
  const state = JSON.parse(await fs.readFile(statePath, "utf8"));
  state.harness.expiresAt = "2020-01-01T00:00:00.000Z";
  await fs.writeFile(statePath, JSON.stringify(state));
  assert.equal(run(await draftArgs(root, job), 4).details.reason, "worker-timeout");
  assert.equal(run(["jobs", "show", "--summary", ...jobArgs(job)]).job.stale, true);
  const drained = run(["jobs", "run-all-queued", "--confirm-run-all-queued"]);
  assert.equal(drained.remaining, 0);
  const summary = run(["jobs", "show", "--summary", ...jobArgs(job)]).job;
  assert.equal(summary.state, "failed");
  assert.equal(summary.result.reason, "worker-timeout");
});

test("native batches preserve FIFO, skip drift and reject incomplete reports", async (t) => {
  const { root, run, claim } = await fixture(t);
  const args = [...enqueue];
  for (let i = 0; i < 16; i++) {
    await fs.writeFile(path.join(root, `${i}.md`), `Document ${i}`);
    args.push("--source-resource", `project:${i}.md`);
  }
  const batch = run(args);
  assert.equal(batch.jobCount, 2);
  await fs.writeFile(path.join(root, "0.md"), "changed");
  const first = claim(batch);
  assert.equal(first.jobId, batch.jobs[0].jobId);
  assert.equal(first.reason, "source-drift");
  assert.equal(first.request, undefined);
  const second = claim(batch);
  assert.equal(second.jobId, batch.jobs[1].jobId);
  await report(second, { coverage: [] });
  assert.equal(run(["jobs", "finish", ...attemptArgs(second)]).state, "failed");
  assert.equal(claim(batch).state, "idle");
});

test("native writes check the frozen inputs and cannot keep a revoked sensitive-data permission", async (t) => {
  const { root, run, claim, source } = await fixture(t);
  const batch = run(enqueue);
  run(["policy", "project", "sensitive-data", "allow"]);
  const job = claim(batch);
  assert.equal(job.mode, "unguarded");
  run(["policy", "project", "sensitive-data", "deny"]);
  const write = await draftArgs(root, job);
  assert.equal(run(write, 4).details.reason, "policy-changed");
  await fs.appendFile(source, "changed");
  assert.equal(run(write, 4).details.reason, "source-drift");
  assert.equal(run(["jobs", "finish", ...attemptArgs(job)]).reason, "missing-worker-report");
});

test("inferred work requires a separate private assignment and the original policy generation", async (t) => {
  const { root, run, claim } = await fixture(t);
  const queued = queueCandidate(run);
  assert.equal(queued.workerCommand, undefined);
  assert.doesNotMatch(JSON.stringify(queued), /PRIVATE_EVIDENCE/);
  const wrong = run(["jobs", "claim", "artifact-ingest", ...jobArgs(queued)], 4);
  assert.doesNotMatch(JSON.stringify(wrong), /PRIVATE_EVIDENCE/);
  const job = claim(queued);
  assert.match(job.request.evidence, /PRIVATE_EVIDENCE/);
  assert.equal(job.request.contextRefs, undefined);
  const args = await draftArgs(root, job, "memories/local");
  run(["policy", "project", "automatic-memory", "disable"]);
  run(["policy", "project", "automatic-memory", "enable"]);
  assert.equal(run(args, 4).error, "AUTOMATIC_MEMORY_DISABLED");
  assert.equal(run(["jobs", "finish", ...attemptArgs(job)]).state, "cancelled");
  assert.equal(run(["concepts", "read", "--concept-id", "memories/local"], 7).error, "NOT_FOUND");
});

test("a private harness worker can store and acknowledge an inferred result without console Pi", async (t) => {
  const { root, run, claim } = await fixture(t);
  const job = claim(queueCandidate(run));
  const args = await draftArgs(root, job, "memories/local");
  const draft = path.join(root, "draft.md");
  const valid = await fs.readFile(draft, "utf8");
  await fs.writeFile(draft, valid.replace(job.request.source.resource, "urn:okf-engram:conversation:wrong"));
  assert.match(run(args, 4).message, /assigned evidence/);
  await fs.writeFile(draft, valid);
  const { id, hash } = run(args);
  assert.equal(run(await draftArgs(root, job, "memories/second"), 5).error, "WRITE_CONFLICT");
  await report(job, { candidate: { status: "stored", conceptIds: [id], note: "Decision stored." },
    outcomes: [{ id, status: "created", hash }] });
  const result = run(["jobs", "finish", ...attemptArgs(job)]);
  assert.equal(result.state, "completed");
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_EVIDENCE/);
  run(["jobs", "results", "acknowledge", ...jobArgs(job)]);
  assert.equal(run(["jobs", "results", "list", "--acknowledgement-state", "unacknowledged"]).results.length, 0);
});

test("abandoned writes require review even when the harness never sends a report", async (t) => {
  const { root, run, claim } = await fixture(t);
  const batch = run(enqueue);
  const job = claim(batch);
  run(await draftArgs(root, job));
  const result = run(["jobs", "finish", ...attemptArgs(job)]);
  assert.equal(result.state, "needs-review");
  assert.equal(result.reason, "unreported-bundle-change");
  assert.equal(result.changes, 1);
  assert.equal(run(enqueue).state, "already-recorded");
});

test("a malformed inferred report cannot strand the worker or invalidate the saved result", async (t) => {
  const { run, claim } = await fixture(t);
  const job = claim(queueCandidate(run));
  await report(job, { candidate: { status: "stored" }, warnings: Array(51).fill("bad") });
  assert.equal(run(["jobs", "finish", ...attemptArgs(job)]).state, "failed");
  const { jobs, issues } = run(["jobs", "list"]);
  assert.deepEqual(issues, []);
  assert.equal(jobs[0].state, "failed");
  assert.equal(claim(run(enqueue)).state, "running");
});
