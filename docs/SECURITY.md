# Security model

Scope version 3 seals exact test filters and verification task variants before
execution. The managed Gradle graph guard rejects additional discovered
verification tasks, unexpected Test tasks and unauthorized cleanup dependencies;
ordinary compiler/resource prerequisites remain allowed. Snapshot baseline
records never claim test success. Evidence reuse retains exact HEAD, source,
configuration, environment and sealed test identities. These are workflow controls
inside the existing trust model, not a sandbox for arbitrary build scripts.

This document describes the security properties of
`@frankzhang2026/opencode-android-orchestrator@1.6.0-rc.2`. The lifecycle foundation
completed the real OpenCode `1.14.22` and `1.15.13` release matrix in `0.2.0`;
`1.0.0` retains that compatibility boundary.

## Security goals and non-goals

The orchestrator is designed to reduce accidental or model-initiated scope
expansion in a local Android repository. It aims to:

- keep human proposal, contract, and final-result approval explicit;
- constrain Coder edits to contract-approved Android source/test paths;
- keep Reviewer read-only;
- authenticate packaged and installed orchestration resources;
- preserve original files and recover complete installer transactions;
- block silent overwrites, unsafe symlinks, stale plans, branch drift, pushes,
  unbounded retries, and Scheduler/launchd registration;
- create one local product-and-planning commit only after sealed verification.

It is not a privilege boundary against a malicious local user, a compromised
OpenCode binary/provider, a compromised npm/Git dependency, or another process
running as the same operating-system account. It does not sandbox Gradle,
OpenCode, Java, Git hooks, or project tests. A hostile build script or test can
perform actions outside the orchestrator's intended scope.

## Trust boundaries

| Boundary | Trusted input | Untrusted or separately verified input |
| --- | --- | --- |
| Package installation | The exact reviewed npm tarball and its pinned version | Existing project files, paths, modes, symlinks, and concurrent edits |
| OpenCode interaction | A fresh single-choice result handled by the scheduled planner | Ordinary chat text, command arguments, and model-generated approval phrases |
| Product implementation | The sealed task contract, baseline HEAD, allowed paths, and deterministic scripts | Coder summaries and any unsealed worktree change |
| Review | The approved contract and independently recomputed diff/evidence | Coder claims and stale report content |
| Integration | Task ID, repository lease, sealed diff SHA, approved review, original branch/ref, and fresh acceptance | Branch drift, manual commits, changed worktrees, or a reused acceptance package |
| Recovery | Manifest, markers, hashes, modes, original backups, snapshots, and Git refs | Guessed cleanup steps or copied state from another repository |

## Human approval boundary

Proposal and contract approval always require fresh OpenCode `question`
selections. The configured `humanApproval` policy additionally requires final
candidate acceptance. Configured or explicitly selected `autoCommit`
authorization is sealed during contract approval and replaces only the final
human question; build, actual contract-scoped unit tests and independent Review remain
mandatory. Isolated automatic integration additionally requires new V8 authority
bound to its approved workspace strategy. Planning refresh preserves the original
approval and is limited to unchanged declared inputs across recorded completed
queue integrations; it cannot authorize arbitrary target changes.

The plugin observes the host's question arguments and completed answer
metadata through the common before/after hooks. Its one-use receipt binds
session, consuming message, question call, operation, task/digest and candidate.
Changed questions, multi-select answers, ordinary chat, copied labels, another
session and already consumed receipts cannot authorize a tool mutation. A new
candidate requires a new acceptance question. Receipts expire after 15 minutes
and are lost on plugin restart; completed enqueue and consumed proof are stored
in the durable queue. Repeated enqueue cannot create a second execution.

The older mutating-wrapper NO-GO decision is superseded only by the bounded
1.0.0 queue interfaces and these receipts. Permission prompts still do not grant
semantic workflow approval. Direct CLI use is a trusted local-operator surface;
Planner/Coder/Reviewer cannot call arbitrary CLI commands. An actor who can
modify the package, host hooks, repository or runtime files remains outside
this enforcement boundary.

## Agent and tool permissions

All three installed agents start with `"*": deny` and add exact permissions.
The Planner reads committed Git objects through snapshot and writes only
the independent inbox through authenticated intake tools. It cannot directly
read/edit the active working files, run Bash or call execution scripts. The Coder can edit detected production/test source sets
but not Gradle, OpenCode, automation, or control files. Reviewer edit access is
denied. Subagents, Scheduler/job tools, external directories, web access, push,
merge/rebase, destructive Git commands, shell composition, and launchd are
denied where applicable.

Permissions are defense in depth, not a substitute for script checks. The
source preflight resolves each agent and verifies its effective high-risk
permissions and custom-tool discovery.

The read-only status tool additionally:

- validates `TASK-[A-Z0-9-]+` at Schema and execution time;
- binds execution to the worktree that loaded the plugin;
- authenticates the installation manifest, managed resources, and executable
  modes before running anything;
- invokes only the fixed `scripts/automation/status.sh` path with separate
  shell expressions;
- rejects a failed command, malformed/mismatched JSON, or output above 1 MiB.

Doctor invokes read-only project, dependency, SDK, and installation checks and
returns their failures instead of repairing the project.

The compatible `tool.execute.before` hook validates unattended shell commands,
records approval challenges and may raise the timeout argument
for a fixed list of direct managed long-running scripts. Its generated config
value is an integer from `120000` through `7200000` milliseconds, defaults to
`1800000`, never shortens a larger caller timeout, and does not rewrite the
command or authorize a state change.

Queued task scripts validate the sealed workspace queue key and run ID against
the active Worker. OpenCode tool shells are accepted only when they either
share that Worker's process group or remain provable descendants of its PID;
this supports PTY/sandbox process-group isolation without accepting an
unrelated process that merely copies the run ID. Recovery continues to retain
the execution slot while the recorded Worker or its original process group is
alive.

The five namespaced bundled workflow skills are loaded from a fixed directory
inside the installed npm package. The compatible `config` hook only appends
that directory to `skills.paths`, and plugin startup verifies that every
expected `SKILL.md` is a regular file. The package omits the upstream
`using-superpowers` bootstrap, localhost/browser companion, remote branding,
telemetry, and unrelated skills.

## Filesystem and configuration safety

The installer never follows a symbolic link at a managed file or required
ancestor. Paths must be relative, normalized, unique, within the detected Git
root, and regular files where required. Existing content, size, and effective
mode are captured during planning and rechecked before the first write. A stale
or tampered plan fails closed.

Installation strategies are deliberately distinct:

- `copy` and `generate` accept a missing target or an exact content/mode match;
  any differing existing file is a conflict;
- `merge` accepts only output produced by the structure-aware OpenCode JSON/JSONC
  or bounded AGENTS merge planner;
- no lifecycle command has a force-overwrite flag.

OpenCode JSON/JSONC merging preserves unrelated fields, comments, order, and
plugin options. It rejects malformed/ambiguous files, duplicate identities,
different managed-plugin versions, and symlinks. AGENTS initialization owns
only one marked block and rejects partial, duplicate, or modified markers.
During upgrade, a single well-formed old block is replaced while every byte
outside it remains user-owned; if both markers are absent, the whole current
file is retained before the new block is appended. Partial or duplicate
markers still fail closed.

New installations generate task examples in `all` module scope: every detected
Android module's `src/main`, `src/test`, and `src/androidTest` path is eligible,
while Gradle settings/build files and orchestration resources remain protected.
`primary` scope narrows the generated paths to one module. Upgrade treats a
legacy configuration with no scope field as `primary`, preventing an implicit
permission expansion.

`unitTestsEnabled`, `lintEnabled`, `commitMessagePrefixMode` and bounded
queue/workspace policies are the operator-editable fields in the otherwise manifest-managed
`automation/config.json`. Upgrade authenticates
the remaining generated content before preserving those values, and doctor
validates the resulting adaptive configuration. Task agents still cannot edit
the protected file. Unit tests default on and lint defaults off; disabling unit
verification blocks queue consumption and does not remove the mandatory RED
evidence step for legacy non-queue tasks. Assemble, scope,
evidence, and required device-test gates are unaffected.

When commit prefix mode is `required`, the regular UTF-8 sidecar
`automation/automation-commit-prefix` must contain exactly one active line.
The installer creates a comments-only template without failing installation;
normal preflight and contract execution then block until a human fills it.
The file is not manifest-managed and is excluded from worktree, evidence, and
commit pathsets. Accepted and abort-recovery commits read it from the recorded
source worktree; manual Git commits remain outside this enforcement boundary.

The optional repository-root `.automation-worktree-allowlist` is controlled by
the local human operator, not by task agents. It accepts at most 256 exact,
normalized repository-relative file paths in a regular file no larger than 64
KiB. Patterns, directories, duplicates, Git metadata, planning artifacts, and
configured protected paths fail closed. The control file itself is protected
and excluded from orchestration change views.

The installed manifest is `0600`. Installer control, backup, recovery, and
history directories are created with private `0700` defaults; backup files
preserve the original file mode where recovery requires it. Shell resources
must be exact packaged bytes with `0755`; other copied templates are
non-executable. Upgrade does not treat mode drift in the active manifest,
managed files, or original backups as content corruption. It snapshots and
rechecks the actual pre-upgrade mode for stale-plan and rollback safety, then
writes the target package modes.

## Transaction and recovery safety

`init` writes original-file backups before publishing a prepared manifest. It
then applies validated files, runs the 46-case transaction suite and a shadow
run, verifies final hashes/modes, and only then marks the manifest installed.
Failure before completion restores originals and removes safely unchanged new
files.

`upgrade` requires a structurally valid installed manifest plus intact managed
and backup content; mode-only drift is accepted. It saves the exact old
manifest and immediate pre-upgrade snapshots, preserves current user-owned
AGENTS content, reconstructs the OpenCode merge from its first-install
original, writes the new version, and replaces the manifest only after
verification. Failure attempts a whole-version rollback.

`uninstall` restores an original or removes a plugin-created path only when the
current path still matches a safe known state. Content, permission, deletion,
or existence drift is retained and reported. Before changes it saves the
active manifest and every affected installed file. Failure before commit
attempts to restore the installed state.

An `*_ROLLBACK_FAILED` result is a hard stop. Do not delete markers or recovery
data and do not guess at partial cleanup. Preserve the repository and inspect
the recorded before/after hashes and Git refs.

## Git and orchestration invariants

- The source repository must have an identifiable original branch and baseline
  HEAD. Fixed-directory branch drift blocks integration; isolated drift
  requires new full verification, independent Review and human acceptance.
- The persistent repository lease prevents concurrent orchestrated tasks from
  sharing a mutable repository workspace.
- Planning artifacts remain uncommitted until the verified product change is
  ready. Successful integration creates exactly one combined local commit.
- Scope gates inspect tracked and untracked changes, reject protected paths and
  obvious test weakening, and bind the accepted result to a diff SHA.
- Workspace preparation snapshots the validated worktree allowlist. Listed local
  changes are excluded consistently from cleanliness, scope, hashes, evidence,
  archival, and commits; explicit commit pathsets preserve allowlisted staged
  entries, and rename detection cannot hide an unlisted source path. Changing
  the control file mid-task cannot widen the active snapshot. Status exposes
  the effective list to Coder and Reviewer sessions and returns an empty list
  inside isolated task worktrees.
- Integration reruns verification before a fast-forward. It never pushes.
- Baseline-only recovery is accepted at most once and only when the recorded
  task and original refs remain at the baseline, the lease and final
  transitions match, no baseline/downstream evidence exists, and the worktree
  still contains only the two sealed untracked planning artifacts.
- A successfully integrated task branch is deleted only after the original
  branch reaches the verified commit. Failure preserves the branch for
  recovery.
- Abort rejects out-of-contract/protected paths, archives the diff, and avoids
  changing the original branch ref.

Queue-controlled Git writes disable hooks and create local commit objects
from a sealed tree. Git configuration and project-executed code still remain
part of the host repository's trust surface. Review them before running a workflow in an untrusted project.

## Dependencies and network behavior

Use fixed package references. The installer adds only the exact Orchestrator
version; it does not use `latest` or install a GitHub-backed Superpowers
plugin. The five required Superpowers-derived skills and their supporting
files are part of the reviewed npm tarball with the upstream MIT license and
provenance. The package is compiled against `@opencode-ai/plugin@1.14.22` and
declares the bounded peer range `>=1.14.22 <1.16.0`.

The orchestrator does not contain a telemetry uploader and the deterministic
Shell flow forbids Git push. Network activity can still occur outside that
code when npm/npx downloads a package, OpenCode resolves another configured plugin,
OpenCode contacts the configured model provider, or project build/test tooling
uses the network. Apply the host organization's normal npm, Git, OpenCode,
provider, proxy, certificate, and dependency-review policy.

## Secrets and retained evidence

Installed agents deny reads of `.env`, `.env.*`, `local.properties`, `*.jks`,
and `*.keystore`. Do not put secrets in task descriptions, plans, source code,
test output, commit messages, model prompts, or approval summaries.

The following may contain sensitive source, paths, branch names, test logs,
diffs, or review findings:

- `.git/automation-runtime/evidence/`;
- `.git/automation-runtime/workspaces/` and state/transition records;
- `.automation-plugin/backups/`, `upgrades/`, `uninstalls/`, and `history/`;
- generated acceptance, abort, integration, and rollback evidence.

These paths are excluded from package templates but remain local audit data.
Keep repository and filesystem access appropriately restricted. Redact user
names, absolute paths, proprietary source/diffs, provider details, tokens, SDK
paths, and signing information before sharing a diagnostic bundle. Do not
commit installer recovery data unless an explicit internal policy requires it.

## Residual risks

- Hashes prove byte identity against the running package; they do not prove the
  package itself is trustworthy. Review the tarball and its provenance.
- A same-user process can race filesystem or Git state around checks. The
  implementation rechecks critical snapshots and locks cooperative workflows,
  but it is not an operating-system sandbox.
- Gradle tests, Git hooks, OpenCode, model providers, and third-party plugins
  execute outside this package's file planner and may have broader behavior.
- `inPlaceExclusive` intentionally switches the current worktree to a task
  branch. Use the explicitly configured isolated-worktree strategy only after
  validating its storage and cleanup policy.
- Recovery evidence improves auditability but increases local sensitive-data
  retention.
- A human can intentionally hide a product-file change by allowlisting its
  exact path. Such a file is outside the task's reviewed and committed result;
  remove it from the list before any task that is expected to modify it.
- Real dual-version end-to-end acceptance and a clean install from the final
  tarball remain mandatory release gates.

When reporting a suspected security problem, preserve exact versions, error
codes, hashes, and redacted evidence. Do not publish credentials, proprietary
diffs, recovery archives, or exploit details that would expose another
project. See [Troubleshooting](TROUBLESHOOTING.md) for safe first-response
commands.

## Local candidate validation

See [local candidate trials](LOCAL-TRIAL.md) for artifact identity, bounded delegation,
model continuation, and mandatory original-installation restoration. This path
requires its own recorded validation and does not publish to npm.
