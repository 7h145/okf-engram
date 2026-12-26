import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const helper = path.join(repository, "scripts", "engram.mjs");

function run(args, { cwd = repository, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [helper, ...args], {
      cwd,
      env: { ...process.env, ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "engram linked "));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const active = path.join(root, "active");
  const first = path.join(root, "first");
  const second = path.join(root, "second");
  const xdg = path.join(root, "xdg");
  await Promise.all([active, first, second].map((directory) => fs.mkdir(directory)));
  const env = { XDG_DATA_HOME: xdg };
  for (const project of [active, first, second]) {
    const initialized = await run([
      "corpus", "initialize", "--corpus-context", "project", "--project-root-path", project,
    ], { env });
    assert.equal(initialized.code, 0, initialized.stderr);
  }
  return {
    root,
    active,
    first,
    second,
    env,
    linksFile: path.join(active, ".agents", "data", "okf-engram", "links.json"),
    bundle: (project) => path.join(project, ".agents", "data", "okf-engram", "bundle"),
  };
}

function projectOptions(project) {
  return ["--corpus-context", "project", "--project-root-path", project];
}

function linkedOptions(project, name) {
  return ["--linked-corpus-name", name, "--project-root-path", project];
}

async function writeConcept(f, project, id, title, body) {
  const draft = path.join(f.root, `${title.replaceAll(" ", "-")}.md`);
  await fs.writeFile(
    draft,
    `---\ntype: Note\ntitle: ${title}\ndescription: ${body}\n---\n# ${title}\n\n${body}\n`,
  );
  const result = await run([
    "concepts", "write", ...projectOptions(project), "--concept-id", id,
    "--document-file-path", draft,
  ], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout);
}

async function addLink(f, name, target) {
  return run([
    "corpus", "links", "add", ...projectOptions(f.active),
    "--link-name", name, "--linked-corpus-path", target,
  ], { env: f.env });
}

test("M6 links lifecycle and context-qualified N-way reads stay read-only", async (t) => {
  const f = await fixture(t);
  await writeConcept(f, f.active, "decisions/database", "Project database", "The project uses PostgreSQL.");
  await writeConcept(f, f.first, "decisions/database", "Shared database", "Shared guidance prefers SQLite.");
  await writeConcept(f, f.first, "guides/release", "Release guide", "Use the bounded release checklist.");

  let result = await addLink(f, "shared", f.first);
  assert.equal(result.code, 0, result.stderr);
  let output = JSON.parse(result.stdout);
  assert.equal(output.name, "shared");
  assert.equal(output.address, "shared:");
  const persisted = await fs.readFile(f.linksFile, "utf8");
  assert.equal(JSON.parse(persisted).links[0].name, "shared");
  assert.doesNotMatch(persisted, /"address"|"shared:"|"@shared"/);
  assert.equal(output.targetKind, "project");
  assert.equal(output.available, true);
  assert.equal(output.policy.knowledgeMode, "guarded");
  assert.deepEqual(output.warnings, []);

  result = await run(["corpus", "links", "list", ...projectOptions(f.active)], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  output = JSON.parse(result.stdout);
  assert.equal(output.maximumLinks, 32);
  assert.equal(output.linksFilePath, f.linksFile);
  assert.deepEqual(output.links.map((link) => link.address), ["shared:"]);
  assert.equal(await fs.readFile(f.linksFile, "utf8"), persisted);

  result = await run([
    "concepts", "search", ...projectOptions(f.active), "--linked-corpus-name", "shared",
    "--query", "database", "--result-limit", "10",
  ], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  output = JSON.parse(result.stdout);
  assert.deepEqual(output.corpora, [
    { corpusContext: "project" },
    { corpusContext: "linked", corpusLinkName: "shared" },
  ]);
  assert.deepEqual(output.results.map((item) => [item.corpusContext, item.corpusLinkName, item.id]), [
    ["project", undefined, "decisions/database"],
    ["linked", "shared", "decisions/database"],
  ]);

  result = await run([
    "concepts", "search", ...linkedOptions(f.active, "shared"), "--query", "release",
  ], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  output = JSON.parse(result.stdout);
  assert.equal(output.results[0].corpusContext, "linked");
  assert.equal(output.results[0].corpusLinkName, "shared");

  result = await run([
    "concepts", "list", ...projectOptions(f.active), "--linked-corpus-name", "shared",
  ], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  output = JSON.parse(result.stdout);
  assert.ok(output.concepts.every((concept) => concept.corpusContext));
  assert.ok(output.concepts.some((concept) => concept.corpusLinkName === "shared"));

  result = await run([
    "concepts", "read", ...projectOptions(f.active), "--linked-corpus-name", "shared",
    "--concept-id", "decisions/database",
  ], { env: f.env });
  assert.equal(result.code, 4);
  assert.match(JSON.parse(result.stderr).message, /ambiguous across/);

  result = await run([
    "concepts", "read", ...linkedOptions(f.active, "shared"),
    "--concept-id", "guides/release",
  ], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  output = JSON.parse(result.stdout);
  assert.equal(output.corpusContext, "linked");
  assert.equal(output.corpusLinkName, "shared");

  const targetIndexBefore = await fs.readFile(path.join(f.bundle(f.first), "index.md"), "utf8");
  const draft = path.join(f.root, "blocked.md");
  await fs.writeFile(draft, "---\ntype: Note\ntitle: Blocked\ndescription: Blocked.\n---\n# Blocked\n");
  result = await run([
    "concepts", "write", ...linkedOptions(f.active, "shared"), "--concept-id", "blocked",
    "--document-file-path", draft,
  ], { env: f.env });
  assert.equal(result.code, 2);
  assert.match(JSON.parse(result.stderr).message, /read-only/);

  for (const args of [
    ["corpus", "repair-indexes", ...linkedOptions(f.active, "shared")],
    ["sources", "list", ...linkedOptions(f.active, "shared")],
    ["wiring", "project", "status", ...linkedOptions(f.active, "shared")],
    ["jobs", "list", ...linkedOptions(f.active, "shared")],
    ["policy", "project", "sensitive-data", "status", ...linkedOptions(f.active, "shared")],
    [
      "knowledge", "ingest", ...linkedOptions(f.active, "shared"),
      "--source-resource", "project:README.md",
    ],
  ]) {
    result = await run(args, { env: f.env });
    assert.equal(result.code, 2, `${args.join(" ")}\n${result.stderr}`);
  }
  assert.equal(await fs.readFile(path.join(f.bundle(f.first), "index.md"), "utf8"), targetIndexBefore);

  result = await run([
    "concepts", "search", ...linkedOptions(f.active, "shared"), "--query", "release",
  ], { env: { XDG_DATA_HOME: "invalid-relative-xdg" } });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).results[0].corpusLinkName, "shared");

  result = await run([
    "corpus", "links", "remove", ...projectOptions(f.active), "--link-name", "shared",
  ], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).removed, true);
  assert.equal(JSON.parse(result.stdout).address, "shared:");
  result = await run([
    "concepts", "search", ...linkedOptions(f.active, "shared"), "--query", "release",
  ], { env: f.env });
  assert.equal(result.code, 7);
});

test("mixed selectors break search ties in request order and text retains each supplier", async (t) => {
  const f = await fixture(t);
  const note = '---\ntype: Note\ntitle: "Database\\nproject\\tforged"\n---\nShared knowledge.\n';
  for (const project of [f.active, f.first, f.second]) {
    await fs.writeFile(path.join(f.bundle(project), "database.md"), note);
  }
  assert.equal((await addLink(f, "first", f.first)).code, 0);
  assert.equal((await addLink(f, "second", f.second)).code, 0);
  const selectors = [
    "--linked-corpus-name", "second", ...projectOptions(f.active), "--linked-corpus-name", "first",
  ];
  const options = { env: f.env };
  const search = ["concepts", "search", ...selectors, "--query", "database"];
  const limited = await run([...search, "--result-limit", "1"], options);
  assert.equal(limited.code, 0, limited.stderr);
  const output = JSON.parse(limited.stdout);
  assert.deepEqual(output.corpora, [
    { corpusContext: "linked", corpusLinkName: "second" },
    { corpusContext: "project" },
    { corpusContext: "linked", corpusLinkName: "first" },
  ]);
  assert.deepEqual(output.results.map((item) => item.corpusLinkName), ["second"]);

  const text = ["--output-format", "text"];
  for (const args of [search, ["concepts", "list", ...selectors]]) {
    const result = await run([...args, ...text], options);
    assert.equal(result.code, 0, result.stderr);
    const rows = result.stdout.split("\n").filter((line) => line.includes("\tdatabase\tNote\t"));
    assert.deepEqual(rows.map((line) => line.split("\t")[0]), ["linked second:", "project", "linked first:"]);
    assert.doesNotMatch(result.stdout, /^project\tforged/m);
    assert.match(result.stdout, /^linked second:\twarning: description-required/m);
    assert.match(result.stdout, /^project\twarning: description-required/m);
  }

  const read = await run([
    "concepts", "read", ...linkedOptions(f.active, "second"), "--concept-id", "database", ...text,
  ], options);
  assert.equal(read.code, 0, read.stderr);
  assert.equal(read.stdout, note);
  assert.match(read.stderr, /linked second:/);
  assert.match(read.stderr, /SHA-256: [a-f0-9]{64}/);
});

test("M6 aggregate read sets omit absent global but retain configured links", async (t) => {
  const f = await fixture(t);
  await writeConcept(f, f.active, "project/only", "Project knowledge", "Project-only answer.");
  await writeConcept(f, f.first, "linked/only", "Linked knowledge", "Linked-only answer.");
  assert.equal((await addLink(f, "shared", f.first)).code, 0);

  let result = await run([
    "concepts", "list", "--corpus-read-set", "all", "--project-root-path", f.active,
  ], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  let output = JSON.parse(result.stdout);
  assert.deepEqual(output.corpora, [
    { corpusContext: "project" },
    { corpusContext: "linked", corpusLinkName: "shared" },
  ]);
  assert.deepEqual(output.concepts.map((concept) => concept.corpusContext), ["project", "linked"]);

  result = await run([
    "concepts", "search", "--corpus-read-set", "linked", "--project-root-path", f.active,
    "--query", "Linked-only",
  ], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  output = JSON.parse(result.stdout);
  assert.deepEqual(output.corpora, [{ corpusContext: "linked", corpusLinkName: "shared" }]);
  assert.equal(output.results[0].corpusLinkName, "shared");

  result = await run([
    "concepts", "list", "--corpus-context", "global",
  ], { env: f.env });
  assert.equal(result.code, 3);
  assert.match(JSON.parse(result.stderr).message, /G: init/);

  result = await run([
    "concepts", "list", "--corpus-read-set", "all", "--corpus-context", "project",
    "--project-root-path", f.active,
  ], { env: f.env });
  assert.equal(result.code, 2);
  assert.match(JSON.parse(result.stderr).message, /mutually exclusive/);

  await fs.rm(f.first, { recursive: true });
  for (const readSet of ["all", "linked"]) {
    result = await run([
      "concepts", "search", "--corpus-read-set", readSet, "--project-root-path", f.active,
      "--query", "anything",
    ], { env: f.env });
    assert.equal(result.code, 4);
    assert.match(JSON.parse(result.stderr).message, /"shared:" is unavailable/);
  }

  const empty = await fixture(t);
  result = await run([
    "concepts", "list", "--corpus-read-set", "linked", "--project-root-path", empty.active,
  ], { env: empty.env });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { corpora: [], concepts: [], issues: [] });

  result = await run([
    "corpus", "status", "--corpus-read-set", "linked", "--project-root-path", empty.active,
  ], { env: empty.env });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { corpora: [] });

  result = await run([
    "corpus", "status", "--corpus-read-set", "all", "--project-root-path", empty.active,
  ], { env: empty.env });
  assert.equal(result.code, 0, result.stderr);
  output = JSON.parse(result.stdout);
  assert.equal(output.corpora.length, 1);
  assert.equal(output.corpora[0].corpusContext, "project");

  assert.equal((await addLink(empty, "shared", empty.first)).code, 0);
  result = await run([
    "corpus", "status", "--corpus-read-set", "linked", "--project-root-path", empty.active,
  ], { env: empty.env });
  assert.equal(result.code, 0, result.stderr);
  output = JSON.parse(result.stdout);
  assert.equal(output.corpora.length, 1);
  assert.equal(output.corpora[0].corpusLinkName, "shared");

  result = await run([
    "corpus", "status", ...linkedOptions(empty.active, "shared"),
  ], { env: empty.env });
  assert.equal(result.code, 0, result.stderr);
  output = JSON.parse(result.stdout);
  assert.equal(output.corpusContext, "linked");
  assert.equal(output.corpusLinkName, "shared");
  assert.equal(output.corpora, undefined);

  for (const readSet of ["linked", "all"]) {
    result = await run([
      "corpus", "locate", "--corpus-read-set", readSet,
      "--project-root-path", empty.active, "--output-format", "text",
    ], { env: empty.env });
    assert.equal(result.code, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /undefined/);
    assert.match(result.stdout, /^Corpus context: linked/m);
    assert.match(result.stdout, /^Corpus link: shared:/m);
    if (readSet === "all") assert.match(result.stdout, /^Corpus context: project/m);
  }
});


test("explicit bundle validation does not resolve project sources against an unrelated cwd", async (t) => {
  const f = await fixture(t);
  const source = "Owner-relative evidence.\n";
  const digest = `sha256:${createHash("sha256").update(source).digest("hex")}`;
  await fs.writeFile(path.join(f.first, "NOTES.md"), source);
  const draft = path.join(f.root, "sourced.md");
  await fs.writeFile(
    draft,
    `---\ntype: Note\ntitle: Sourced knowledge\ndescription: Uses owner-relative evidence.\nsources:\n  - id: owner-notes\n    resource: project:NOTES.md\n    digest: ${digest}\n---\n# Sourced knowledge\n\nEvidence-backed knowledge.\n`,
  );
  let result = await run([
    "concepts", "write", ...projectOptions(f.first), "--concept-id", "notes/sourced",
    "--document-file-path", draft,
  ], { env: f.env });
  assert.equal(result.code, 0, result.stderr);

  result = await run([
    "corpus", "validate", "--corpus-bundle-path", f.bundle(f.first),
  ], { cwd: f.active, env: f.env });
  assert.equal(result.code, 0, result.stderr);
  let output = JSON.parse(result.stdout);
  assert.equal(output.valid, true);
  assert.deepEqual(output.issues.map((issue) => issue.code), ["source-project-root-unavailable"]);

  result = await run([
    "sources", "check", "--corpus-bundle-path", f.bundle(f.first),
  ], { cwd: f.active, env: f.env });
  assert.equal(result.code, 0, result.stderr);
  output = JSON.parse(result.stdout);
  assert.equal(output.sourceClaims[0].state, "not-checkable");
  assert.equal(output.sourceClaims[0].reason, "project-root-unavailable");

  result = await run([
    "corpus", "validate", "--corpus-bundle-path", f.bundle(f.first),
    "--project-root-path", f.first,
  ], { cwd: f.active, env: f.env });
  assert.equal(result.code, 0, result.stderr);
  output = JSON.parse(result.stdout);
  assert.equal(output.counts.warnings, 0);
});

test("M6 follows a configured boundary symlink and reports broken or unsafe links", async (t) => {
  const f = await fixture(t);
  await writeConcept(f, f.first, "deployment/first", "First deployment", "Blue deployment knowledge.");
  await writeConcept(f, f.second, "deployment/second", "Second deployment", "Green deployment knowledge.");
  const current = path.join(f.root, "current-knowledge");
  await fs.symlink(f.first, current, "dir");

  let result = await addLink(f, "deployment", current);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).configuredPath, current);
  assert.equal(JSON.parse(result.stdout).resolvedBundlePath, f.bundle(f.first));

  result = await run([
    "concepts", "search", ...linkedOptions(f.active, "deployment"), "--query", "Blue",
  ], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).results[0].id, "deployment/first");

  const replacement = path.join(f.root, "replacement-link");
  await fs.symlink(f.second, replacement, "dir");
  await fs.rename(replacement, current);
  result = await run([
    "concepts", "search", ...linkedOptions(f.active, "deployment"), "--query", "Green",
  ], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).results[0].id, "deployment/second");

  result = await run(["corpus", "links", "list", ...projectOptions(f.active)], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).links[0].resolvedBundlePath, f.bundle(f.second));

  await fs.rm(f.second, { recursive: true });
  result = await run(["corpus", "links", "list", ...projectOptions(f.active)], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  const listed = JSON.parse(result.stdout).links[0];
  assert.equal(listed.available, false);
  assert.equal(listed.address, "deployment:");
  assert.match(listed.issue, /unavailable/);
  result = await run([
    "concepts", "search", ...linkedOptions(f.active, "deployment"), "--query", "Green",
  ], { env: f.env });
  assert.equal(result.code, 4);

  await fs.symlink(path.join(f.root, "outside"), path.join(f.bundle(f.first), "unsafe"));
  result = await addLink(f, "unsafe", f.first);
  assert.equal(result.code, 4);
  assert.match(JSON.parse(result.stderr).message, /malformed or unsafe|Symlink/);
});

test("M6 rejects duplicate targets created by later symlink retargeting", async (t) => {
  const f = await fixture(t);
  const current = path.join(f.root, "current-knowledge");
  await fs.symlink(f.second, current, "dir");
  assert.equal((await addLink(f, "fixed", f.first)).code, 0);
  assert.equal((await addLink(f, "current", current)).code, 0);

  const replacement = path.join(f.root, "replacement-link");
  await fs.symlink(f.first, replacement, "dir");
  await fs.rename(replacement, current);

  let result = await run(["corpus", "links", "list", ...projectOptions(f.active)], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  const links = JSON.parse(result.stdout).links;
  assert.equal(links.find((link) => link.name === "fixed").available, false);
  assert.equal(links.find((link) => link.name === "current").available, false);
  assert.match(links.find((link) => link.name === "current").issue, /Duplicate canonical/);

  result = await run([
    "concepts", "search", ...linkedOptions(f.active, "current"), "--query", "anything",
  ], { env: f.env });
  assert.equal(result.code, 4);
  assert.match(JSON.parse(result.stderr).message, /duplicate canonical target/);
});

test("M6 rejects self/global/duplicate targets, warns on privacy, and enforces 32 links", async (t) => {
  const f = await fixture(t);
  let result = await addLink(f, "self", f.active);
  assert.equal(result.code, 4);
  assert.match(JSON.parse(result.stderr).message, /own corpus/);

  result = await addLink(f, "one", f.first);
  assert.equal(result.code, 0, result.stderr);
  result = await addLink(f, "duplicate", f.bundle(f.first));
  assert.equal(result.code, 5);
  assert.match(JSON.parse(result.stderr).message, /duplicates "one:"/);

  const globalInit = await run(["corpus", "initialize", "--corpus-context", "global"], { env: f.env });
  assert.equal(globalInit.code, 0, globalInit.stderr);
  result = await addLink(f, "global-copy", path.join(f.env.XDG_DATA_HOME, "okf-engram", "bundle"));
  assert.equal(result.code, 4);
  assert.match(JSON.parse(result.stderr).message, /global corpus/);

  result = await run([
    "policy", "project", "sensitive-data", "allow", ...projectOptions(f.second),
  ], { env: f.env });
  assert.equal(result.code, 0, result.stderr);
  result = await addLink(f, "private-notes", f.second);
  assert.equal(result.code, 0, result.stderr);
  const privateLink = JSON.parse(result.stdout);
  assert.equal(privateLink.policy.knowledgeMode, "unguarded");
  assert.ok(privateLink.warnings.some((warning) => /model provider/.test(warning)));

  const links = Array.from({ length: 32 }, (_, index) => ({
    name: `link-${String(index).padStart(2, "0")}`,
    path: path.join(f.root, `missing-${index}`),
    targetKind: "bundle",
  }));
  await fs.writeFile(f.linksFile, `${JSON.stringify({ version: 1, links }, null, 2)}\n`);
  result = await addLink(f, "overflow", f.first);
  assert.equal(result.code, 4);
  assert.match(JSON.parse(result.stderr).message, /at most 32/);
});
