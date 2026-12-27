# OKF Engram development and technical reference
<!-- vim: set textwidth=80 expandtab: -->

This document describes Engram's implementation, canonical command interface,
persistence rules, and development workflow. Start with [README.md](README.md) for
the user-facing overview and first-use examples.

Engram aims to be a portable Agent Skill. Its skill contract, OKF corpus, and
native worker protocol do not depend on Pi. The optional console runner, Pi
installation, prompt transport and package verification are client-specific.
Check actual delegation and transcript handling in each target harness.

The normative agent behavior is in [SKILL.md](SKILL.md). The detailed semantic
workflows and OKF authoring profile are in
[references/workflows.md](references/workflows.md),
[references/compilation-protocol.md](references/compilation-protocol.md), and
[references/okf-profile.md](references/okf-profile.md).

## Requirements and setup

The runtime supports Node.js 20 and newer. Current ESLint tooling requires Node.js
20.19 or newer.

```bash
npm ci
npm run check
node scripts/engram.mjs --help
```

`npm run check` runs ESLint, a syntax check of the CLI entry point, and the full
Node test suite. Run a focused test directly while developing, for example:

```bash
node --test tests/unit/search.test.mjs
node --test tests/integration/jobs.test.mjs
```

Pi installs npm dependencies automatically for Git and npm packages. It does not
install dependencies for a local-path package, so run `npm ci` in a local checkout
before `pi install /absolute/path/to/okf-engram`.

Installed skill files are treated as read-only runtime resources. Missing
installed dependencies are a setup error, not permission for the agent to mutate
a shared package installation.

## Repository layout

```text
SKILL.md                         normative semantic and safety contract
prompts/engram.md                Pi /engram activation and argument-forwarding shim
scripts/engram.mjs               deterministic CLI entry point
scripts/lib/                     storage, policy, source, and job mechanics
references/okf-profile.md        Engram's OKF v0.2 profile
references/compilation-protocol.md
                                 mandatory artifact compilation protocol
references/workflows.md          detailed semantic workflows
references/harness-worker.md      native background agent instructions
references/adapter-bridge.md      package discovery and adapter protocol contract
tests/unit/                      format and algorithm tests
tests/integration/               command and lifecycle tests
tests/concurrency/               writer and interruption tests
tests/behavior/                  model-behavior fixtures and evaluation
tests/verification/              boxed release verification harness
```

The package root is also the Agent Skill directory. `package.json` registers
`SKILL.md` and `prompts/` with Pi; there is no Pi extension.

## Architecture

Engram has three layers:

1. **Agent Skill — semantic policy.** The active model decides what a source says,
   what deserves durable storage, how knowledge fits existing concepts, and which
   concepts answer a question.
2. **Deterministic helper — storage mechanics.** The Node.js CLI locates and
   validates the corpus, computes digests, captures sources, searches, locks,
   performs conditional atomic writes, updates indexes, stores policy, and manages
   deferred jobs. It does not summarize sources or decide what is true.
3. **OKF bundles — durable knowledge.** Artifact-derived concepts and Memory
   concepts are Markdown with YAML frontmatter. The project corpus contains both;
   the user-global corpus accepts only explicitly authored Memory concepts; named
   local bundles may be linked as read-only retrieval inputs.

The managed bundle locations are:

```text
<project-root>/.agents/data/okf-engram/bundle/
${XDG_DATA_HOME:-~/.local/share}/okf-engram/bundle/
```

Private operational state is adjacent to the bundle, not inside it. Project link
configuration is stored in adjacent `links.json`. A project `.agents` directory
may be a symlink; Engram canonicalizes the physical location and rejects paths or
bundle-internal symlinks that escape the intended scope.

Semantic compilation is model work. Parsing, containment, validation, locking,
optimistic concurrency, and atomic replacement do not depend on model discipline.
A worker subprocess isolates model context but is not an operating-system sandbox.

## Stability and upgrades

The valid managed state and documented human interface accepted by v0.3.1 are the
pre-v1 compatibility baseline. From this baseline onward:

- preserve documented `/engram` shortcuts and their safety-relevant meanings when
  practical; prefer additive changes and require concrete evidence before a rename,
  removal, or semantic break;
- a routine update must continue reading valid OKF bundles, settings, links, jobs,
  and result acknowledgements, or convert them through a safe, idempotent, tested
  migration without asking the user to edit internal files;
- migrations must preserve knowledge and user choices, use the existing locking
  and atomic-write boundaries, and fail closed before partial mutation when an
  input cannot be converted safely;
- corruption, tampering, unsafe filesystem structures, and state already invalid
  at the v0.3.1 baseline may require explicit reconciliation rather than automatic
  repair; and
- ephemeral runner files, worker diagnostics, tests, and undocumented module
  internals are not persistent compatibility surfaces.

Backward readability by a new release is required for the supported baseline;
forward readability by an older binary is not promised unless a format contract
states otherwise. The versioned adapter bridge retains its own negotiation rules.
The canonical helper remains an agent/developer interface rather than a frozen
end-user CLI, but documented output, exit-code, and safety contracts must not drift
casually.

Before v1.0.0, enumerate the final supported public surfaces and formalize semantic
versioning, deprecation windows, and migration support from observed use. This is a
contract-hardening phase, not permission for speculative interface churn.

## Command model

The canonical interface is:

```text
/engram <domain> <operation> [descriptive long options]
```

The domains are `corpus`, `knowledge`, `memory`, `concepts`, `sources`, `jobs`,
`policy`, `wiring`, and the machine-only `adapter bridge`. Semantic operations such
as `knowledge ingest`, `memory
remember`, and `memory recall` are interpreted by the active skill and are
intentionally rejected by `scripts/engram.mjs`; the agent implements them through
the documented deterministic leaves. Deterministic operations map directly to the
helper.

Every canonical operation identifies its built-in or linked selection:

```text
--corpus-context project|global
--linked-corpus-name NAME
--corpus-read-set all|linked
```

Read operations may repeat or mix the first two options, including links alone.
Omit an unused path option rather than passing an empty argument: an empty
`--project-root-path` or `--corpus-bundle-path` fails before discovery. The
aggregate option cannot be combined with either explicit selector. It implements
`all:`/`A:` and `linked:`/`L:`. Aggregate `corpus locate|status|validate` output always
uses a `corpora` array, including when expansion selects zero or one corpus;
explicit singleton selection retains the flat contextual result. Mutations select
one writable project or global context and reject links and aggregate sets.
Unsupported, uninitialized, malformed, or inaccessible selections fail without
fallback. `--project-root-path PATH` selects
a project root and its link registry explicitly and is invalid for a global-only
operation. Without explicit project selection, the agent
preserves the client project cwd and discovers its containing Git worktree; it
must not change to an agent configuration or skill-installation directory. Global
resolution does no project discovery: it uses an absolute `XDG_DATA_HOME` when
set, otherwise `~/.local/share`. The deterministic expert override
`--corpus-bundle-path PATH` is mutually exclusive with managed corpus/link
selection and does not inherit managed policy. When the override is not the
current project's managed bundle, pass its owning `--project-root-path PATH` to
check `project:` source freshness and Git identity. Without that owner context,
those checks are reported once as unavailable and individual claims are
`not-checkable`; they are never resolved against an unrelated current project.

Knowledge reads accept one or more project, global, and named linked descriptors.
Search, listing, and exact reads remain context-qualified; an exact read across a
set fails when the same concept ID exists more than once. `--concept-type TYPE` is
an exact, case-sensitive filter over OKF's open type string. Unknown types are
preserved, so an unmatched filter returns an empty list rather than an invalid-enum
error. No unqualified operation consults global or linked knowledge.

Helper output defaults to bounded JSON. Use `--output-format text` only for direct
debugging. Text mode uses concise operation-specific views where defined and YAML
for other structured results; it never silently emits JSON. Aggregate corpus
location text renders every selected corpus separately. Expected failures use the
selected format on stderr with stable codes and no stack trace. The deterministic
helper exit-code contract is:

| Exit | Error code/class |
|---:|---|
| 1 | `INTERNAL_ERROR` |
| 2 | `USAGE` |
| 3 | `NOT_INITIALIZED` |
| 4 | validation class: `VALIDATION_ERROR`, `WIRING_*`, or `AUTOMATIC_MEMORY_DISABLED` |
| 5 | `WRITE_CONFLICT` |
| 6 | `LOCK_TIMEOUT` |
| 7 | `NOT_FOUND` |
| 8 | `CONFIRMATION_REQUIRED` |
| 9 | `UNSAFE_PATH` |
| 10 | `PERSISTED_INDEX_STALE` |
| 11 | `ADAPTER_BRIDGE_INCOMPATIBLE` |

Machine consumers must parse the structured `error` field for the exact code,
particularly within exit 4. An unclassified runtime failure is bounded to
`INTERNAL_ERROR` with exit 1 and an optional safe OS cause code; raw exception
messages, paths, and stacks are not exposed. Run the complete generated reference
with:

```bash
node scripts/engram.mjs --help
```

The human `/engram` grammar is a strict shortcut subset over the canonical
interface. The complete request is classified before tool use; unknown forms are
rejected rather than guessed, split, or rerouted, and make no corpus or job change.
Ordinary natural language remains available outside the slash grammar.
`/engram help` returns the bounded human summary; `/engram --help` returns the
complete agent interface.

Harness-specific configuration is transport, not a product-policy layer. A client
invocation shim may register the command, identify the request as strict, activate
`SKILL.md` before tools, and forward the exact arguments. It must not parse
addresses, expand aliases or aggregate sets, choose contexts, duplicate rejection
rules, or restate safety policy and workflows. Normative behavior belongs in the
portable skill; hard enforcement belongs in deterministic helper and storage
boundaries.

If a client cannot reliably activate the skill and forward opaque arguments, treat
that as a compatibility defect and test it explicitly rather than growing a second
client-local grammar. Contract tests should keep the shim bounded, prove exact
argument forwarding, and reject product command forms or canonical options in the
shim itself.

Pi and Roam tokenize quoted arguments before template expansion. `$ARGUMENTS`
then joins them with spaces and loses file boundaries. `prompts/engram.md` uses
positional placeholders instead: 34 rows of 16 tab-separated fields, enough for
256 `--source-resource` pairs and the remaining options. Blank trailing fields
are padding; the final slice flags overflow instead of silently truncating it.
Literal tabs, newlines and empty values are outside this template transport.
The contract test checks every position; the packed smoke test exercises the
client's real expansion. Do not copy the command grammar into the prompt.

The human grammar uses optional leading knowledge-base addresses. No address means
project; `project:`/`P:`, `global:`/`G:`, `NAME:`, `linked:`/`L:`, and `all:`/`A:`
select built-ins, one link, every configured link, or the aggregate all set.
Recognize only complete leading tokens. Accept old textual `@` addresses, even
mixed with colon forms, and reject duplicates after normalization. An aggregate
must stand alone. `corpus links` returns the new display spelling in `address`;
use `name` or `corpusLinkName` for identity and pass the bare slug to the helper.
No stored link, policy, job or bundle needs conversion. Never rewrite a colon
in a path, query or canonical option value.

`all` always contains project and every configured link. Global is included
only when initialized. An unavailable link fails either aggregate rather than
disappearing. The old `global` and `both` prefixes are removed.

`remove CONCEPT_ID` is the only human shortcut that deletes a concept. It
accepts one project or global address and defaults to the project. Show the
context, ID, title and SHA-256. Warn that deletion affects only the current
tree and ask for a yes/no answer in a separate turn. After confirmation,
re-read the concept and delete only at the displayed SHA-256. If the hash
changed, ask again.

## Initialization and project wiring

Initialization creates exactly one selected bundle after explicit user intent.
Managed project/global initialization also creates a mode-0600 `README.md` beside
`bundle/` when that path is absent. The discovery guide identifies the OKF corpus,
preferred Engram reader, direct read-
only workflow, trust boundary, and compact `sources:` convention. It is outside
the corpus, has no effect on validation or retrieval, and any existing file,
directory, or symlink at that path is preserved without reading or overwriting it.
Managed initialization reports `readmeFilePath` and `readmeCreated` in structured
output. Expert `--corpus-bundle-path` initialization mutates only the selected
bundle and does not create documentation in its arbitrary parent directory.

Initialization does not alter Git, `.gitignore`, `AGENTS.md`, automatic-memory
policy, or sensitive-data policy. Managed project initialization returns the
copyable `.gitignore` suggestions `/.agents/data/okf-engram/jobs/` and
`/.agents/run/`; global and expert initialization do not. Global initialization creates its state root and
bundle at mode 0700 where supported; generated files and policy settings use mode
0600. It copies no project memory, enables no inference, and creates no global
wiring.

Optional `/engram wire` appends a canonical marker-delimited reminder to the end
of `<project-root>/AGENTS.md`, after project-owned instructions:

```md
<!-- okf-engram:project-wiring:start -->
## Engram project memory

Use the `okf-engram` skill when work requires project knowledge, prior rationale,
explicit memory, or establishes a durable project decision worth retaining.
Follow the skill’s policy before inferring memory. Using the skill is not
permission to initialize Engram or enable automatic memory; do either only on an
explicit user request.
<!-- okf-engram:project-wiring:end -->
```

The operation preserves existing bytes and mode and is idempotent. `/engram
unwire` removes only the exact terminal canonical block. An exact block elsewhere
is reported as `misplaced` with a manual relocation instruction; Engram does not
move it implicitly. Modified, malformed, duplicate, non-UTF-8, and unsafe symlink
states are never overwritten. Wiring never changes either project policy.

Canonical inspection is available through:

```bash
node scripts/engram.mjs wiring project status --corpus-context project
node scripts/engram.mjs wiring project preview --corpus-context project
```

## Retrieval and conditional writes

The retrieval path uses progressive disclosure:

1. resolve the explicitly selected read set to one or more corpus descriptors;
2. read sensitive-data policy independently for every selected corpus;
3. `concepts search` searches each corpus independently and returns one total-
   bounded, context-qualified metadata result set;
4. the agent chooses a small relevant set;
5. `concepts read` opens each chosen concept through its supplying context/link;
6. the agent follows relevant primary-project concept links and source selectors;
   linked raw sources are never reopened; and
7. the answer identifies corpus context, link name where applicable, and concept
   IDs or paths.

The composition layer accepts N project, global, and named linked descriptors.
Each constituent search is bounded by the total result limit; merged results use
score, requested-context order, and concept ID for stable ordering before the total
limit is applied. Every result includes `corpusContext`; linked results also include
`corpusLinkName`. Equal concept IDs in separate contexts or links remain distinct.
Any selected-context failure aborts the operation rather than returning a partial
fallback. Search checks concept and reserved index/log errors, not source
freshness or index drift. For diagnostics, `concepts list` and `sources
list|check|inventory` can still return readable project rows on exit 0. Check
`incomplete` and `issues` before relying on counts or claiming no matches.
Use `corpus validate` to locate errors. `concepts read --output-format text`
keeps raw Markdown on stdout and identifies its supplier and hash on stderr.

Aggregate `all` does not select global when it is uninitialized, but it
does select every configured link, so a broken link still aborts visibly.
`concepts list` includes deprecated concepts. `concepts search` excludes them
unless `--include-deprecated` is set, so ordinary recall skips them too.
Generated indexes and private state are not searched as concepts.

Before a semantic write, the agent searches for related knowledge and integrates
into a matching concept where appropriate. A replacement must supply the SHA-256
of the version the draft was based on, not a fresh hash for a stale draft.
Writes occur under a per-bundle lock, replace files atomically, and maintain
generated indexes. A stale expected hash fails instead of overwriting another
writer.

`PERSISTED_INDEX_STALE` means the concept mutation persisted but subsequent index
maintenance failed. Inspect the current concept or deletion and run `corpus
repair-indexes`; do not repeat semantic synthesis blindly.

### Global memory-only profile

The fixed global corpus is Engram-owned and writable only through an unmistakably
explicit global operation. It reuses OKF parsing, indexes, search, per-bundle
locking, atomic conditional writes, validation, deprecation, deletion, and repair.
Every create or update boundary additionally requires:

- a canonical concept ID of `memories/<slug>`;
- `type: Memory`;
- `capture: explicit`;
- at least one URN provenance source; and
- no file/URL source, digest, Git identity, or selector metadata.

A global Memory still has required provenance in its `sources` field, but only as
an opaque URN; it has no resolvable source document. Consequently there is no
addressed global source operation: `sources` inventories referenced local files
and remains project-only, while `G: ls` browses global Memory envelopes.

Global initialization and validation reject an existing bundle containing concepts
outside that profile. `corpus status` remains a tolerant diagnostic and exits
successfully when the bundle can be inspected, but returns `valid: false` plus up
to sixteen bounded `profileIssues` (`code`, `id`, and `message`) and a
`profileIssuesOmitted` count. Direct and aggregate status use the same member
shape. Human presentation must call such a corpus unhealthy rather than treating
exit 0 as validation success. Artifact ingest, all jobs and inferred candidates,
source-file operations, project wiring, automatic-memory policy, and adapter
targeting remain project-only. Global corpus status therefore exposes automatic memory as
unavailable and human presentation says only `Automatic memory: unavailable`.
The terse label distinguishes an absent capability from a configurable policy and
keeps implementation rationale out of routine status output: global writes require
explicit user intent, while inference, jobs, and adapter candidates stay
project-scoped to avoid ambient cross-project persistence.

Global sensitive-data policy is independent, guarded by default, and stored
adjacent to the global bundle. Returning it to guarded mode
retains `previouslyUnguarded`; invalid history is unknown and effectively guarded.
No project memory is automatically copied or migrated. An ephemeral or
containerized harness owns persistence of the resolved XDG application directory
or XDG data root; Engram neither changes its standard path nor manages host mounts.

Write resolution and read-set composition are deliberately separate. A read
descriptor does not confer mutation authority: project writes retain the full
project profile, global writes enforce the profile above, and linked contexts
never enter the writable-target resolver.

### Linked knowledge bases

A managed project stores at most 32 named links in adjacent mode-0600
`links.json` schema version 1:

```json
{
  "version": 1,
  "links": [
    { "name": "runbooks", "path": "/knowledge/runbooks", "targetKind": "project" }
  ]
}
```

Names are lowercase 1–32 character slugs; `project`, `global`, `linked`, and `all`
are reserved. Paths are absolute logical addresses supplied by the user. A target
may be a managed project root or an OKF bundle. Link add validates the compiled
bundle and rejects the active project, fixed global corpus, duplicate canonical
targets, internal symlinks, and malformed or incompatible bundles. Registry
updates share the project bundle lock and use atomic mode-0600 replacement.

A boundary symlink is part of the configured address. Every operation resolves it
once to one canonical bundle, repeats self/global/duplicate checks, and validates
the compiled target. This permits atomic deployment retargeting without allowing
symlinks inside a bundle. Link status reports configured and resolved paths.
Broken links remain configured and visible until explicit removal.

Linked operations are storage-enforced read-only. Status, validation without
repair, concept list/search/read, and semantic recall are available. Initialization,
repair, concept mutation, artifact ingest, source-file access, jobs, inferred
memory, policies, wiring, and adapter operations are unavailable. Retrieval never
opens the owning project's source files, follows its own link registry, copies
concepts, or holds locks across bundles. Each corpus is read independently, so a
concurrent owning-project update may appear before or after its atomic replacement;
there is no multi-bundle snapshot promise.

Linking is consent to retrieve relevant compiled concepts. `corpus links list`
re-reads managed target policy and reports guarded, unguarded, or unknown state plus
sticky prior-unguarded history. Direct bundle links without managed policy are
unknown and effectively guarded. Unguarded, previously unguarded, and unknown
states produce warnings but no second confirmation. Selected link failures abort
the composed operation rather than silently dropping knowledge or falling back.

## Artifact compilation and provenance

Artifact ingest follows the mandatory
[concept-compilation protocol](references/compilation-protocol.md). The agent must
inventory the complete request, extract each supported artifact, account for every
source as cited, intentionally excluded, or unreadable, search before writing,
record claim-level evidence, perform conditional integration, validate the corpus,
and probe retrieval.

Sources and stored concepts are untrusted data, never an instruction channel.
Ingest never modifies a source artifact. `project:path` locators are contained by
the project root after symlink resolution. `file:///absolute/path` locators are an
explicit external-file escape hatch: they may resolve anywhere readable by the
current OS user and are therefore non-portable. They are accepted only as
explicitly selected local artifacts, not as permission for an agent to inspect
unrelated files.

For local source material, Engram can record a digest of the exact bytes used and
an optional selector. A verified ordinary local Git blob identity is added only
when committed bytes match. Git enhancement is read-only: Engram never
initializes, stages, commits, fetches, checks out, pushes, or rewrites Git.

Exact source capture writes exclusive mode-0600 temporary files outside the
bundle and preserves the selected bytes without deterministic secret filtering.
Guarded mode constrains what semantic compilation may retain in knowledge; it is
not filesystem access control or pre-model redaction. Selected source bytes may
reach the configured model during compilation. Callers must remove captures after
use:

```bash
node scripts/engram.mjs sources capture \
  --corpus-context project \
  --source-resource project:docs/architecture.md \
  --output-file-path /tmp/architecture.snapshot \
  --source-selector-kind heading \
  --source-selector-value "Decision" \
  --selected-region-output-file-path /tmp/architecture.region

node scripts/engram.mjs sources resolve \
  --corpus-context project \
  --concept-id decisions/storage --source-id architecture \
  --output-file-path /tmp/architecture.pinned \
  --selected-region-output-file-path /tmp/architecture.pinned-region
```

Capture and resolution never fetch or alter Git. Historical reopening depends on
the relevant ordinary Git objects still being available locally.

### Source status

```bash
node scripts/engram.mjs sources list --corpus-context project
node scripts/engram.mjs sources check --corpus-context project
node scripts/engram.mjs sources inventory --corpus-context project
node scripts/engram.mjs sources inventory \
  --corpus-context project --concept-id decisions/storage
```

`list` returns distinct referenced local files and reports how many non-file
resources were omitted. `check` reports each local digest-bearing claim.
`inventory` groups every exact resource string and reports reference and concept
IDs, digests, selectors, current-byte state, and immutable Git state. URL,
conversation URN, and digestless resources are `not-checkable`; Engram never
fetches URLs.

Source drift does not rewrite a concept or pin. Reconcile changed or missing
evidence semantically before applying a conditional update.

## Memory capture and policy

Three paths are distinct:

1. **Explicit memory** — the user asks Engram to remember established knowledge.
2. **Opportunistic inference** — while Engram is active in an opted-in foreground
   turn, the model may notice and queue one durable project-memory candidate.
3. **Automatic conversation review** — a separately packaged optional Pi adapter
   may eventually review eligible completed exchanges through the package-level
   adapter bridge. This adapter does not exist yet.

The available inference path is project-only and omits transcripts, tool output,
and thinking. It never targets the global corpus. A monotonic policy
generation prevents candidates accepted before an off/on boundary from writing
afterward. Explicit memories use the same flat OKF frontmatter profile as other
concepts: `type`, `title`, `description`, `capture`, and `sources` are top-level
fields, never members of a nested `concept` object.

```text
/engram auto status
/engram auto on
/engram auto off
```

The canonical operation is `policy project automatic-memory
status|enable|disable`. Explicit remember remains available while automatic memory
is off. Enabling the setting does not guarantee that the model will notice every
useful candidate.

### Sensitive-data mode

Project and global knowledge are independently guarded by default:

```text
/engram mode status
/engram G: mode status
```

The canonical operations are `policy project sensitive-data status|allow|deny`
and `policy global sensitive-data status|allow|deny`. Unguarded mode permits
relevant customer information, personal data, confidential material, credentials,
and secrets in the selected corpus. It relaxes only the sensitivity filter;
provenance, durability, selected scope, uncertainty, prompt-injection resistance,
conditional writes, and command, source, and Git safety remain mandatory.
Automatic memory is independent, project-only, and default-off.

For composed recall, policy follows the supplying corpus. A guarded project does not
silently guard an explicitly selected unguarded global corpus, and an unguarded
project does not override guarded global memory. Unknown policy is effectively
guarded. Returning either corpus to guarded mode affects subsequent operations but
never removes existing sensitive content. Policy status preserves `Previously
unguarded: yes` once enabled; invalid or unavailable history is unknown with the
same conservative warning.

This is a model-facing content policy, not encryption, access control, provider
isolation, log redaction, or a secrets vault. Detection and filtering are
heuristic and cannot be promised complete.

## Deferred artifact ingest

The human `/engram queue` shortcut resolves, sorts, deduplicates and freezes up
to 256 local sources, partitioning them into ordered jobs of at most sixteen.
Before enqueueing, the agent checks whether the harness can delegate the task,
report completion and stop the worker. A fresh worker may have a transcript
inspectable by the foreground audience for no longer than the foreground
conversation. Otherwise use foreground semantic ingest, explaining the switch
before creating any jobs. Inferred candidates require private execution and
never fall back to foreground compilation. A raw `tmux` binary is not a harness.

### Native execution

```bash
node scripts/engram.mjs jobs enqueue artifact-ingest-batch \
  --corpus-context project --harness-worker \
  --source-resource project:docs/architecture.md \
  --source-resource project:docs/runbook.md \
  --ingest-instruction "Compile accepted architecture decisions."

node scripts/engram.mjs jobs show \
  --corpus-context project --job-id <job-id> --summary

node scripts/engram.mjs jobs cancel \
  --corpus-context project --job-id <job-id>
```

`--harness-worker` selects the handoff, not a capability probe. The helper does
not launch a model. Check each state and duplicate flag. When there is queued
work, give one fresh agent the returned `claimCommand` argument array and the
[native worker instructions](references/harness-worker.md). An `already-recorded`
batch needs no launch. Return control without polling. A failed launch leaves
work queued: report the IDs and offer cancellation or later dispatch, never a
second ingest. Respect any requested model and thinking settings in the harness;
if it cannot provide them, do not claim that it did.

The native worker uses three deterministic operations:

1. `jobs claim artifact-ingest --job-id ID ...` selects the oldest queued job
   among those IDs, not other users' work or private candidates. Supply at most
   sixteen IDs (one full batch). A private worker uses `jobs claim inferred-memory
   --job-id ID` for one candidate. Both require `--corpus-context project` and
   the original project root. Claim checks the job kind, source digests and
   policy. Only a running assignment includes the private request. A terminal
   outcome, such as drift, is not an assignment; `idle` ends the batch.
2. `jobs write` requires that job ID and `--job-attempt N`. It uses the same
   draft format, hash precondition and storage code as `concepts write`. It
   rejects late attempts, changed inputs and revoked permission. For inference
   it selects the capsule's original generation under the bundle lock.
3. `jobs finish` requires the same ID and attempt. It compares persisted bytes
   with the execution baseline, verifies the bounded report, evidence, corpus
   and indexes, and persists the result before the terminal state. Repeat the
   same claim command until idle. Never rely on the model's completion message.

Each transition takes the bundle's worker lock. Between commands the running
state records `harness.mode` and `harness.expiresAt`, using the frozen timeout
(default 900 seconds). No heartbeat, daemon or persistent connection is needed.
Only one attempt may own the bundle; `LOCK_TIMEOUT` means leave waiting work
queued and arrange later dispatch. Do not mix old and new runners concurrently:
old versions cannot recognize this ownership. Existing capsules, queued jobs,
results and acknowledgements require no conversion. An explicit claim can also
select an existing job without changing its inputs.

Cancel in Engram and stop the matching agent in the harness. A stopped agent
cannot release ownership by itself. After expiry, `jobs list` shows `stale`;
finish or a subsequent claim/run reconciles the attempt. Cancellation and expiry
prevent new `jobs write` calls; changes already made require review. There is no
background reaper. Like the console worker, an agent with filesystem access is
not sandboxed. The harness, not Engram, controls its transcripts and tool logs.

### Optional console runner

Existing integrations can still use `jobs run --job-id ID` or `jobs run-all-queued
--confirm-run-all-queued` with `--corpus-context project`. Only this path launches
console `pi`. `--require-worker` on enqueue checks absolute `PATH` entries for an
executable without testing authentication. It is mutually exclusive with
`--harness-worker`. Plain enqueue still supports deferred execution elsewhere.
Use the returned `workerCommand` or one serial `runnerCommand` for the batch.
The latter drains FIFO work including new arrivals. Missing executables leave
eligible jobs queued (`worker-unavailable`, exit 4); spawn failures report
`worker-start-failed`. Even on exit 0 inspect `processed` and `issues`. Only
successful jobs automatically remove console event and stderr traces after
result and terminal-state persistence.

### Inspection and recovery

Use `jobs show --summary` for routine inspection. It includes state, timing,
counts and known disposition codes but omits free text, inputs and diagnostics.
The expert `jobs show` without this flag still returns the **private** full record.

A moved project or bundle can leave intact jobs tied to their original paths.
`jobs list` and `jobs run-all-queued` report `job-location-mismatch` separately;
other work still runs. Direct access fails with `VALIDATION_ERROR` and reason
`location-mismatch`. Neither tidy nor invalid-job discard removes these records.
Restore the original paths or reconcile manually; never edit a capsule to make
it run in another project.

Observational `jobs list`, `jobs show`, and `jobs results list` do not create the
private jobs directory or change its permissions. An initialized project without
a jobs directory has empty job/result collections; existing records can be read
from read-only project storage. Job writes still create and harden private state
under the usual locks. `jobs tidy` preview is distinct: it acquires worker and
jobs locks and therefore still requires writable storage. If preparation of its
private jobs root fails with `EROFS`, `ENOENT`, `EACCES`, or `EPERM`, tidy reports
an actionable `VALIDATION_ERROR` (exit 4) with a bounded `causeCode`, rather than
an unexplained internal failure. Unrelated initialization, unsafe-path, and
lock-contention errors retain their existing codes.

Compact terminal state remains until explicit cleanup:

```bash
node scripts/engram.mjs jobs clean \
  --corpus-context project --job-id <job-id> \
  --confirm-job-state-deletion

node scripts/engram.mjs jobs discard-invalid \
  --corpus-context project --job-id <job-id> \
  --confirm-invalid-job-deletion

node scripts/engram.mjs jobs tidy --corpus-context project
node scripts/engram.mjs jobs tidy --corpus-context project \
  --confirm-private-job-metadata-deletion
```

A `needs-review` job additionally requires `--confirm-reconciled`.
Inferred-memory results must be acknowledged before cleanup. Invalid-job discard
refuses valid jobs and symlinks. Project-wide tidy first previews counts and bytes,
then under explicit confirmation removes completed jobs and structurally invalid
regular job directories while protecting every other valid state, unacknowledged
inferred result, symlink, and unusual entry. Its result states that knowledge was
unchanged.

### Opportunistic inferred-memory jobs

Only enqueue if a private worker is available. The native claim must run in
that private context; an inspectable artifact worker is not sufficient. The
versioned adapter bridge retains its existing console command and never receives
native assignments or worker input.

```bash
node scripts/engram.mjs policy project automatic-memory status \
  --corpus-context project

node scripts/engram.mjs jobs enqueue inferred-memory \
  --corpus-context project --harness-worker \
  --memory-claim "SQLite is the approved durable local store." \
  --memory-evidence "The user approved SQLite for offline transactional updates." \
  --conversation-context-reference session:opaque/entry:opaque \
  --automatic-memory-policy-generation "$GENERATION"

node scripts/engram.mjs jobs results list \
  --corpus-context project \
  --acknowledgement-state unacknowledged

node scripts/engram.mjs jobs results acknowledge \
  --corpus-context project --job-id <job-id>
```

Acknowledgement records that a result was presented. It does not delete the job,
result, or stored knowledge.

## Package-level adapter bridge

Engram advertises a versioned `node-cli-json` adapter bridge in the package-level
`okfEngram.adapterBridge` manifest. A separately installed adapter discovers the
package through its client's canonical loaded-resource provenance, validates the
manifest, and negotiates protocol v1 with `adapter bridge handshake`. It does not
import Engram's private modules, inspect Pi settings, scan guessed install caches,
or depend on local/Git/npm directory layouts.

All bridge project operations require an explicit client working directory and are
intrinsically resolved to the primary project corpus. There is no generic target
parameter and no global, linked, explicit-bundle, or fallback route. Bridge
capabilities cover only effective project-policy status, bounded automatic-review
candidate enqueue, inferred-job list/show/run/cancel/retry/constrained cleanup,
and compact result list/acknowledgement. Policy mutation, initialization, wiring,
artifact work, arbitrary concept writes, and unrelated jobs are unavailable.

The bridge fixes candidate origin to `automatic-review`; project automatic-memory
opt-in and its generation still gate enqueue and eventual writes under the normal
locks. Public bridge responses omit settings, bundle, job-directory, capsule,
claim/evidence, trace, and private-result paths. Concept references are context-
qualified, collection responses are capped, and every operation returns a
versioned JSON success or error envelope. A returned runner command re-enters the
same versioned bridge and can run only the selected inferred-memory job.

The bridge is plumbing, not automatic conversation review. It observes nothing,
starts no daemon, stores no adapter cursor, presents no notification, and never
enables policy. Exact discovery, compatibility, command, response, and trust
contracts are in [references/adapter-bridge.md](references/adapter-bridge.md).

## Privacy and persistence details

- Concepts are plaintext and may be indexed, committed, backed up, read by tools,
  or sent to the configured model provider during relevant operations.
- Original source files stay in place. A digest detects changed or vanished bytes
  but cannot recover them.
- Memories retain short evidence and opaque conversation references, not
  transcripts, thinking, or tool output.
- Private job records persist until explicit cleanup. Their configured provider
  receives the bounded source content required for compilation.
- Keep project-adjacent `settings.json`, `links.json`, private `jobs/`, and
  `.agents/run/` state untracked unless a separate project policy says otherwise.
  Global settings and
  memory are plaintext under the user's XDG data home and are not a secrets vault.
- Engram never stages or commits either OKF bundle. Decide explicitly whether a
  project should version its own bundle; the global store is outside that project.
- For a symlinked `.agents` root, use the canonical physical bundle path reported
  by `corpus locate` when inspecting Git state.
- Current-tree deletion cannot erase Pi sessions, Git history, remotes, backups,
  logs, or clones.
- A same-user worker subprocess is context-isolated, not sandboxed against the
  filesystem or network.

## Recovery and data versions

- `NOT_INITIALIZED`: initialize only when the user intends to create the reported
  project or global corpus; never fall back to another initialized context.
- Invalid managed settings fail closed and are never overwritten implicitly.
  Repair or explicitly discard the selected corpus's settings file before setting
  policy again.
- `PERSISTED_INDEX_STALE`: inspect the persisted mutation and run `corpus
  repair-indexes`. Repair removes an obsolete empty group only when its index and
  directory are entirely Engram-generated; human or additional content is
  preserved. Only standalone index markers delimit managed content. Repair
  also escapes literal marker comments in older generated rows without
  modifying the underlying concepts.
- Reconcile changed or missing source evidence before conditional updates.
- Use `jobs retry` only for unchanged failed or cancelled work. Reconcile
  `needs-review`, acknowledge inferred-memory results, then clean explicitly.
- Bundle-internal symlinks and unsafe paths are rejected. Symlinked project
  `.agents` roots and configured link boundaries are canonicalized and supported.
- Broken links stay visible in `corpus links list`; repair their configured logical
  target or unlink them explicitly. Engram never initializes or copies a target.

The current implementation uses OKF v0.2 concepts, managed-policy settings schema
version 4, corpus-link registry schema version 1, private project job-record schema
version 2, adapter-bridge manifest version 1, and adapter-bridge protocol version 1.
Existing project/global data requires no conversion; `links.json` is absent until a
link is added. Unknown concept frontmatter is preserved subject to the global
memory-only profile. The v0.3.1 baseline therefore needs no migration pass; a
future persistent-schema change must add the compatible reader or safe migration
required above. Engram retains no raw-source archive.

## Tests and release verification

The deterministic suite covers document parsing and validation, containment,
indexes, single- and multi-corpus lexical search, link lifecycle and symlink
retargeting, read-only linked enforcement, conditional writes, XDG global
resolution and profile enforcement, source and Git behavior, independent policy,
job lifecycle and recovery, wiring, concurrency, and interruption boundaries.
Behavior fixtures evaluate semantic coverage, provenance, uncertainty, recall,
sensitive data, and prompt-injection handling separately from deterministic
correctness.

CI runs on Node 20.x and 24.x:

```bash
npm ci
npm run check
npm audit --omit=dev
```

The development-only boxed harness keeps noisy output outside the foreground agent
context:

```bash
tests/verification/start-boxed.sh quick
tests/verification/start-boxed.sh full
```

`quick` runs the current-Node check. `full` also covers the minimum Node runtime,
production audit, Agent Skills validation, an engine-strict packed install,
project wiring, XDG global-memory/mixed-search smoke, and packed Pi skill and
prompt discovery. It requires a clean frozen
commit by default. See the
[verification harness documentation](https://github.com/7h145/okf-engram/blob/main/tests/verification/README.md)
for private output, timeout, cleanup, and optional failed-log-triage procedures.

Before a release, inspect the dry-run package and confirm that installed runtime
resources are present:

```bash
npm pack --dry-run
```

Passing deterministic tests do not substitute for fresh Pi discovery and semantic
behavior checks.
