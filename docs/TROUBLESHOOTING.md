# Troubleshooting

## Project adaptation diagnostics

Run `doctor . --json --profile=configuration` to see detected module tasks,
JVMs, SDK, adapter status, and input gaps. Use
`--profile=graph --entry=:module:task` only for exact task graphs; graph probes
do not run task actions. If several flavor tasks match, narrow the reviewed
project policy. If `inputs.complete` is false, inspect `unknownInputs` and
declare necessary private paths or environment keys in
`automation/project-inputs.json` before refreshing. An unavailable HMAC key
leaves private inputs unbound and blocks approval reuse.
Literal `files(...)` dependencies, dependency `fileTree` directories, and
`flatDir { dirs '...' }` repositories are
fingerprinted by content; an added JAR can make an approved profile stale even
when the Gradle script itself is unchanged. A dynamic tree or unsafe link is
reported as an unknown input. `mavenLocal()` is also unbound and cannot make
a profile complete; use a bounded repository. Refresh the profile and proposal
only after the input is resolved. A V10 worker rechecks inputs at RED, GREEN, and Review
boundaries; a drift block retains the earlier sealed evidence for diagnosis.

Use `project-profile preview/refresh/show/rollback` for diagnostic snapshots.
Use `project-policy preview/apply/rollback` for explicit policy changes;
`auto-apply` requires `automation/project-policy-automation.json` and rejects
expanded authority. An active or queued task blocks both writes. A failed
refresh does not turn previous evidence into a current test result.

For scope version 3, an unknown source set, missing test filter, unexpected
verification dependency or unsupported edit to an existing test definition stops
the task. Inspect `verificationPlan`, `verificationResult` and baseline/RED status.
Revise the concrete contract when more coverage is needed; do not widen to a
module suite, enable baseline execution, clean outputs or clear caches as an
automatic workaround. `baseline.testsExecuted: false` means no baseline test ran.

Normal repeated compilation can report `UP-TO-DATE` or `FROM-CACHE`; required Test
tasks still produce actual results. Repeated same-candidate verification may reuse
sealed evidence explicitly. A new commit cannot inherit another HEAD's test pass.

Use this guide for
`@frankzhang2026/opencode-android-orchestrator@1.6.0`.

## Start with read-only evidence

From the repository root, capture:

```sh
git status --short --branch
git rev-parse HEAD
opencode --version
npx @frankzhang2026/opencode-android-orchestrator@1.6.0 doctor . --json
```

If installation never completed, doctor will correctly report a missing or
invalid installed manifest. Preserve the complete error code and details from
the command that failed. Do not rerun a write command repeatedly while the
working tree or installer control state is changing.

The CLI uses these exit codes:

| Exit code | Meaning |
| ---: | --- |
| `0` | Command completed, or doctor found no failed check. Doctor warnings are allowed. |
| `1` | A lifecycle operation failed, or doctor found at least one failed check. |
| `2` | Unknown command or invalid CLI arguments. |

`doctor --json` always emits a structured report. The `--json` option on
`init`, `upgrade`, and `uninstall` structures successful results; thrown errors
remain human-readable on stderr with a stable code such as `[FILE_CONFLICT]`.

## Nested Android builds (development)

For an installed nested Android build, inspect
`automation/config.json → androidProject.capabilities.buildRoot`. The wrapper,
settings and `local.properties` belong in that selected directory. Run managed
scripts from the Git root; for a manual Gradle command, use the selected build
directory. In isolated worktrees the Worker resolves the source checkout's SDK
configuration before starting; ignored `local.properties` is not copied.
Do not replace the selected directory with a symlink or point it at a sibling
build. A selection/configuration mismatch requires investigation and a reviewed
installation change, not a fallback to another wrapper.

## Company npm Registry override

If `npm config get registry` reports an internal Registry and a request fails
against that internal hostname, verify and run the public package with a
command-scoped override:

```sh
npm --registry=https://registry.npmjs.org/ view \
  @frankzhang2026/opencode-android-orchestrator@1.6.0 version
npx --yes --registry=https://registry.npmjs.org/ \
  @frankzhang2026/opencode-android-orchestrator@1.6.0 upgrade . --json
```

This leaves the company's saved npm configuration unchanged. Use the option
placement shown above; it is also suitable when GitHub is unavailable because
the package contains its required workflow skills and does not fetch the old
Git-backed Superpowers plugin at runtime.

## Prerequisite and discovery failures

| Symptom | Likely cause | Safe response |
| --- | --- | --- |
| `DOCTOR_FAILED` before any write | One or more required project/tool checks failed. | Read each failed doctor check; fix only the named prerequisite, then rerun doctor or init. |
| OpenCode version failure | Installed version is below `1.14.22`, at or above `1.16.0`, or cannot be parsed/executed. | Install a certified version (`1.14.22` or `1.15.13`) for release validation. Do not bypass the version gate. |
| Git root or Android project not detected | The target is outside a Git repository, settings are missing, or no supported Android module was found. | Run from the intended repository/module and inspect `settings.gradle` or `settings.gradle.kts`. Nested Gradle roots are intentionally unsupported. |
| Gradle Wrapper failure | `gradlew` or `gradle/wrapper/gradle-wrapper.properties` is missing, or `gradlew` is not executable. | Restore the project's reviewed Wrapper files. Do not let the installer generate or replace build configuration. |
| `MODULE_SCOPE_INVALID` or an invalid `--module-scope` argument | The value is not `all` or `primary`. | Use `all` for the default all-module contract or `primary` for an intentional single-module restriction. |
| `PRIMARY_MODULE_AMBIGUOUS` | Restrictive `primary` scope has multiple possible Android modules. | Supply an exact Gradle path, for example `--module-scope primary --primary-module :mobile`, or use the default `all` scope. |
| `PRIMARY_MODULE_NOT_FOUND` | The selected Gradle path was not detected. | Use a module path reported by doctor/project detection; do not pass a filesystem directory. |
| `GRADLE_DISCOVERY_FAILED` | The temporary read-only Gradle configuration failed, or registered tasks could not form every required verification group. | Run `./gradlew help --no-configuration-cache --console=plain` and fix the reported project/JDK/dependency issue. Do not use the much larger `tasks --all` report as a discovery workaround. Use `--gradle-verification-config` only for an intentional nonstandard task policy. |
| A real task exists but `jq '.gradleVerification.focusedTestTasks | index(":component_me:testDebugUnitTest")' automation/config.json` prints `null` | A version through `0.8.1` generated configuration from a partial static module set, commonly because settings logic was dynamic or a convention plugin applied Android indirectly. | Upgrade with `--refresh-gradle-discovery`; do not add 30+ modules or tasks by hand. Then rerun the `jq` check and review the regenerated module/path/task diff. |
| Unit tests did not run | `unitTestsEnabled` is false. | Set it to `true` in `automation/config.json`, commit the change, and rerun the gate. |
| Unit tests run but should be skipped | `unitTestsEnabled` is true, which is the default. | Set it to `false` in `automation/config.json`; RED evidence remains mandatory. |
| Lint did not run | `lintEnabled` is false, which is the default. | Set it to `true` in `automation/config.json`, commit the change, and rerun the gate. |
| Lint runs but should be skipped | `lintEnabled` is true. | Set it to `false` in `automation/config.json` and commit the change. |
| Doctor warns that the commit prefix is unconfigured, or preflight says it is required | `commitMessagePrefixMode` defaults to `required`, and init/upgrade created a comments-only `automation/automation-commit-prefix` template. | Edit that file once and put the current company prefix on exactly one non-comment line. Do not start the task until preflight passes. |
| Commit-prefix validation reports multiple lines, whitespace, size, or a symlink | The human-owned prefix file is ambiguous or unsafe. | Replace it with a regular UTF-8 text file containing one active line of at most 256 bytes; blank and `#` comment lines are allowed. |
| Invalid `--long-command-timeout-ms` | The value is not an integer from `120000` through `7200000`. | Use the `1800000` ms default or pass an intentional bounded value to `init`/`upgrade`; do not edit the generated config directly. |
| Android SDK failure | No valid explicit SDK, `ANDROID_HOME`, `ANDROID_SDK_ROOT`, or `local.properties` `sdk.dir` was found. | Configure one real SDK root containing `platforms/` and `build-tools/`. Do not publish `local.properties`. |
| Missing `git`, `jq`, `rg`, `shasum`, or Java | Required deterministic command is unavailable on `PATH`. | Install or restore the missing command, record its version, and rerun the read-only checks. |
| `Bundled Orchestrator skill is unavailable` | The installed `1.5.0` package is incomplete, damaged, or loaded from an unsupported partial copy. | Reinstall the exact package, inspect its `resources/third-party/superpowers-v6.2.0/skills/` entries, restart OpenCode, and rerun `opencode debug skill`. Do not add an external Superpowers plugin as a fallback. |
| `current process does not own this task queue execution` immediately after Coder start on 1.0.1 | OpenCode created the tool shell in a separate process group, so 1.0.1 rejected a legitimate Worker descendant. | Upgrade to 1.0.2 or later, restart OpenCode, then use the approved resume or abort workflow for the retained task. Do not edit the queue or lease files. |
| The exact Superpowers v6.2.0 plugin remains after upgrade | That entry existed in the verified pre-install OpenCode file and is therefore user-owned. | Leave it in place or remove it as a separate reviewed configuration change. Upgrade only removes the old Orchestrator-managed entry. |

Version `0.6.0` always passes `--no-configuration-cache` to its temporary
Gradle task-discovery invocation. This overrides a repository-level
`org.gradle.configuration-cache=true` only for discovery; it does not change
the project's files or normal build behavior. Deleting the project's
Configuration Cache is therefore neither required nor a durable repair.

Version `0.9.0` makes the same bounded Gradle invocation authoritative for
both modules and tasks. It checks applied `com.android.*` plugins after project
evaluation and reads `TaskContainer.names`, avoiding the volume and apparent
silence of `./gradlew tasks --all --console=plain | rg ...` in a large build.
For an existing installation, run:

```sh
npx @frankzhang2026/opencode-android-orchestrator@1.6.0 upgrade . \
  --refresh-gradle-discovery
```

Version `0.7.0` raises direct managed long-running lifecycle commands to at
least `1800000` milliseconds. A higher timeout already supplied by the caller
is preserved; unrelated Bash commands are unchanged. To configure one hour,
run `upgrade . --long-command-timeout-ms 3600000` on a healthy installation.
If a command still reports `120000 ms`, confirm that the project manifest and
OpenCode plugin reference are both `1.5.0`, restart the OpenCode session so the
plugin reloads, and rerun doctor before attempting recovery.

After installation, inspect OpenCode discovery separately:

```sh
opencode debug config
opencode debug skill
opencode debug agent scheduled-planner
opencode debug agent scheduled-coder
opencode debug agent scheduled-reviewer
```

Then run `./scripts/automation/preflight.sh --source`. It validates resolved
configuration, required bundled and project skills, agent permissions, and
both read-only custom tools.
If it fails, preserve its exact output. Do not broaden an agent's default-deny
permissions to make discovery pass.

## Worktree allowlist failures

Use `.automation-worktree-allowlist` only for intentional local changes that
must remain outside every task diff and commit. `init` creates a comment-only
starter file in the Git repository root when it is missing and preserves an
existing regular file. Add one exact repository-relative file path per line;
leaving the generated file comment-only is valid.

| Symptom | Likely cause | Safe response |
| --- | --- | --- |
| `Git worktree is dirty` | At least one tracked or untracked change is not listed. | Inspect `git status --short`. Commit/revert the task-relevant change, or add only an intentionally local exact file path to the allowlist. |
| `must be exact file paths, not patterns` | An entry contains `*`, `?`, or bracket syntax. | Replace it with each exact file path; directory-wide bypasses are intentionally unsupported. |
| `must not include a protected path` or `reserved or unsafe` | The entry targets orchestration, Gradle, Git metadata, a plan, or another protected path. | Remove the entry. Protected control and planning files must remain visible to the gates. |
| `must be a regular file, not a symlink` | The control file is a symlink or another unsupported file type. | Replace it with a small regular text file at the repository root. |
| A task does not include a file you expected it to edit | The path was in the snapshot taken at contract approval. | Finish/abort the active task, remove the entry, then start and approve a new task. |
| A local rename still blocks startup | Only the new or old name is listed. | Add both exact paths; rename detection treats the source deletion and destination addition independently. |
| `WORKTREE_ALLOWLIST_INVALID` during `init` | The target path is a directory, symlink, or another non-regular file. | Replace it with a regular text file or remove it and rerun `init` so the starter file can be created safely. |

The control file itself does not block orchestration and does not require a
`.gitignore` entry for that purpose. Git may still display it in ordinary
`git status`, which is separate from the orchestrator's filtered view. Staged
allowlisted entries remain staged and are not consumed by task or abort commits.
The file is human-owned after bootstrap, remains outside managed-resource
integrity hashes, and is preserved by upgrade and uninstall.

## Installation conflicts

Common fail-closed codes include:

| Code | Meaning | Response |
| --- | --- | --- |
| `FILE_CONFLICT` | Existing content or mode differs from a `copy`/`generate` target. | Compare the named path with the packaged template. Preserve local policy elsewhere or restore the audited file deliberately; there is no force flag. |
| `AMBIGUOUS_CONFIG` | Both `opencode.json` and `opencode.jsonc` exist. | Select and consolidate the user-owned configuration in a separate reviewed change. |
| `PLUGIN_VERSION_CONFLICT` | The same managed package identity has another reference/version. | Review and remove or migrate only the obsolete entry; never let init silently replace it. |
| `DUPLICATE_PLUGIN` or `DUPLICATE_PROPERTY` | Configuration identity is ambiguous. | Correct the JSON/JSONC structure without discarding unrelated fields or comments. |
| `INVALID_JSONC` or `ROOT_NOT_OBJECT` | OpenCode configuration cannot be merged safely. | Repair the user-owned file and validate it before retrying. |
| `AGENTS_BLOCK_CONFLICT` or `AGENTS_MARKERS_INVALID` | During `init`, the bounded block was modified; or a lifecycle command found partial, out-of-order, or duplicate markers. | Keep project-specific instructions outside one valid marker pair. `1.0.0 upgrade` preserves marker-external changes and replaces the old managed block; malformed marker structure still requires manual repair. |
| `FILE_SYMLINK`, `TARGET_SYMLINK`, or `CONFIG_SYMLINK` | A managed target or ancestor is a symbolic link. | Replace it only after understanding ownership and destination. The installer intentionally does not follow it. |
| `PLAN_STALE` or `TARGET_MODIFIED` | A file changed between planning and application. | Stop concurrent edits, inspect the diff, and rerun from a stable state. |

An init verification failure reports `POST_INSTALL_VERIFICATION_FAILED` and
automatically rolls back the prepared installation. Confirm the original files
and inspect `.automation-plugin/history/`; do not assume a failed init left a
usable installation.

## Manifest, upgrade, and uninstall failures

Run doctor before deciding on recovery. Its installation section distinguishes
manifest identity, content drift, permission drift, backups, and semantic
configuration.

| Code or check | Meaning | Response |
| --- | --- | --- |
| `MANIFEST_MISSING`, `MANIFEST_INVALID`, or `MANIFEST_STATE` | No trustworthy installed manifest is available. | Do not invent a manifest or copy one from another project. Determine whether this is an uninstalled/manual setup or an interrupted transaction. |
| `EXISTING_INSTALLATION_DIFFERENT` | `init` found another installed inventory/version. | Use `upgrade` for a healthy older manifest. |
| `EXISTING_INSTALLATION_INVALID` or `INSTALLATION_INVALID` | Manifest, installed files, or required backups failed structural or content validation. In `0.8.0`, this also reported an active manifest whose mode was not exactly `0600`. | Preserve the project and `.automation-plugin/`; use `1.0.0 upgrade` for mode-only drift, and inspect other doctor details or recovery history. |
| `INSTALLED_FILES_MODIFIED` | Upgrade found content/existence drift in an ordinary managed file or missing/modified backup content. | Move intentional customization out of ordinary managed paths or choose manual recovery. `1.0.0` separately merges user-owned `AGENTS.md` content and does not reject mode-only drift. |
| `VERSION_DOWNGRADE_REFUSED` | Target package is older than the installed manifest. | Use a newer fixed package version; never edit the manifest version. |
| `UPGRADE_IN_PROGRESS` or `UNINSTALL_IN_PROGRESS` | `.automation-plugin/upgrade.json` or `uninstall.json` records an unfinished transaction. | Inspect the marker and matching recovery directory. Do not delete the marker merely to retry. |
| `POST_UPGRADE_VERIFICATION_FAILED` | New resources failed verification. | The implementation attempts a complete old-version rollback; verify the old manifest and inspect upgrade evidence. |
| `UNINSTALL_CONFLICT` | Uninstall planning/application detected unsafe state. | Keep all files and inspect the listed paths. Drift is retained by design. |
| `POST_UNINSTALL_VERIFICATION_FAILED` | Final restored/removed paths did not verify. | The implementation attempts to restore the installed state; inspect uninstall recovery evidence before another command. |
| Any `*_ROLLBACK_FAILED` | Automatic recovery could not prove completion. | Stop all automation. Preserve Git refs, the manifest, marker, backups, recovery snapshots, and logs for manual analysis. |

Git branch changes restore tracked configuration and scripts, but do not restore
the ignored `.automation-plugin/` installation manifest or backups. A clean Git
status therefore does not prove that the installed plugin is consistent. Compare
the configured plugin reference with the manifest package version before upgrade.
Preserve both the working files and installation control directory before manual
recovery; use a verified installation snapshot or restore the matching managed
files from a known commit after checking their manifest hashes. Do not edit the
manifest version or hashes, delete the control directory, or bypass drift checks.

The published 1.3.4 transaction self-test omits `automation/verification/status.cjs`
from its temporary fixture. An otherwise valid upgrade can fail after check 17
with `POST_UPGRADE_VERIFICATION_FAILED` and `MODULE_NOT_FOUND`, then roll back.
Version 1.3.6 includes this helper in the fixture and runs the complete 46-check
script in the Node regression suite. Do not remove the failing check or patch an
installed package to report success.

Installer control paths are:

- active manifest: `.automation-plugin/manifest.json` (new manifests are
  written as `0600`; mode-only drift does not block `1.0.0 upgrade`);
- first-install/original backups: `.automation-plugin/backups/<id>/`;
- upgrade marker and snapshots: `.automation-plugin/upgrade.json` and
  `.automation-plugin/upgrades/<id>/`;
- uninstall marker and snapshots: `.automation-plugin/uninstall.json` and
  `.automation-plugin/uninstalls/<id>/`;
- completed/rolled-back records: `.automation-plugin/history/`.

These files are evidence, not cache.

## Read-only custom tool failures

`android_orchestrator_status` accepts exactly one `TASK-[A-Z0-9-]+` ID. It
authenticates the installation before invoking the fixed status script.

| Code | Meaning |
| --- | --- |
| `INVALID_TASK_ID` | The ID contains invalid characters, extra text, or an unsupported format. |
| `WORKSPACE_MISMATCH` | The tool context differs from the worktree that loaded the plugin. |
| `UNTRUSTED_INSTALLATION` | Manifest, packaged resource, or executable-mode checks could not authenticate the installed status script. |
| `STATUS_RUNNER_UNAVAILABLE` | OpenCode did not supply the compatible shell adapter. |
| `STATUS_COMMAND_FAILED` | The authenticated status script returned a nonzero exit. Its details usually identify a missing contract or invalid runtime layout. |
| `INVALID_STATUS_OUTPUT` | Output was not valid JSON or identified another task. |
| `STATUS_OUTPUT_TOO_LARGE` | Output exceeded the 1 MiB safety bound. |
| `TOOL_ABORTED` | The OpenCode call was cancelled before execution. |

Do not bypass `UNTRUSTED_INSTALLATION` by calling a different script path. Run
doctor, restore the exact managed installation, or perform a reviewed recovery.

## Automation task recovery

Use `./scripts/automation/status.sh <TASK-ID>` or the read-only status tool to
identify the state, workspace, original branch, sealed diff, and evidence.

- `AWAITING_HUMAN`: use `/acceptance <TASK-ID>` to regenerate the verified
  review card and fresh result question.
- `BLOCKED` after claim baseline capture was externally interrupted and
  `baseline.json` is absent: use `/resume-task <TASK-ID>`. After a fresh
  confirmation, the script verifies both refs, lease, transition history,
  sealed planning hashes, zero product changes, and absent downstream
  evidence before permitting its single `BLOCKED -> PENDING` retry.
- `BLOCKED` after a Reviewer exited without submitting a decision: use
  `/resume-review <TASK-ID>`. The script accepts only the bounded reviewer-only
  recovery and proves the sealed diff has not changed.
- A supported stopped state that should be abandoned: use
  `/abort-task <TASK-ID>`, inspect the status card, and complete its explicit
  confirmation. It archives contract-scoped work before restoring the original
  branch.
- `INTEGRATION_BLOCKED`: preserve the task branch, original branch, lease, and
  integration evidence. Do not reset, cherry-pick, merge, or rerun the
  integrator until the recorded refs and failure are understood.
- `TEST_FAILED` or `NEEDS_HUMAN`: inspect the contract and evidence. Do not
  broaden scope or silently queue the same task again.

## Durable queue failures in 1.0.0

Start with `opencode-android-orchestrator queue status .` and the task's detailed
status. The queue and commit transaction are authoritative; an old Planner
session or a missing notification is not evidence that a task never started.

| Symptom | Recovery |
| --- | --- |
| Fresh matching question receipt required | Show a new queue review/draft question and select it in the same Planner session; do not paste its approval label into chat. |
| Service is running but the queue is paused | Use `queue resume .` to run existing approvals. A newly approved contract also resumes the queue when enqueued; duplicate or rejected enqueue requests leave the pause unchanged. |
| Waiting for human confirmation or fixed workspace | Accept the current candidate or use the approved abort workflow; further contracts may still be enqueued. |
| Isolated capacity reached | Integrate or explicitly archive retained workspaces; do not delete failed work simply to advance the queue. |
| Execution launch ownership unknown | Stop the recorded launcher, prove it exited, then use `queue recover-execution .`; preserve any partial workspace. |
| Dead transaction owner | Inspect the lock record and use explicit `queue recover-lock .`; a live PID or surviving child process blocks takeover. |
| OpenCode process failure | Inspect the task's agent log and repair the diagnosed cause. Use the applicable approved recovery or abort route. An agent exit alone does not set a shared fault; fixed mode still retains its workspace, while sealed isolated failures allow independent tasks to continue. |
| Local commit already exists but task is blocked | Use `queue recover . TASK-ID`; it reuses the sealed transaction instead of creating another visible commit. |
| Target advanced for an isolated candidate | Request `revalidate`, wait for fresh contract-scoped tests/Review, and confirm the new candidate. |
| Upgrade/uninstall reports a retained workspace | Stop scheduling and finish or approve abort before replacing runtime resources. |

The service launches the packaged queue entry with Node.js, independently of the
OpenCode/Bun executable. Ensure `node` is on the service's inherited `PATH`.
There is no model polling while idle and no launchd registration. After reboot,
start the service or enqueue a contract to resume durable scanning.

## Actions to avoid

Never use a troubleshooting shortcut that destroys the evidence needed to
prove recovery:

- do not run `git reset --hard`, `git clean`, an improvised merge/rebase, or a
  manual branch deletion;
- do not edit manifest hashes, state JSON, approvals, or sealed evidence;
- do not recursively delete `.automation-plugin/` or
  `.git/automation-runtime/`;
- do not chmod all managed files to silence permission drift;
- do not replace a pinned package reference with `latest`;
- do not expose `.env`, signing keys, keystores, `local.properties`, npm tokens,
  model-provider credentials, or recovery diffs in public reports.

For escalation, provide the command, exit code, stable error code, redacted
details, OpenCode version, package version, current branch/HEAD, and the list of
affected paths. Share file contents only after applying the guidance in
[Security](SECURITY.md).

## 1.1.0 V5 baseline recovery

For a V5 task blocked during capture, inspect queue `baselineRecovery` and the
retained `baseline-recovery` evidence. A non-null future `nextRunAt` means the
scheduler is backing off inside the approved environment budget; leave the
attempts intact. A null time with budget/deadline exhaustion stops automatic
retry. Unknown failures need `/resume-task` approval within the manual budget.
Assertion, compilation, authentication, historical baseline and integrity
failures require diagnosis/correction or a revised task, not repeated resume.

A changed ledger/checkpoint, execution/target HEAD, source input, configuration
or bound toolchain prevents reuse. Restore nothing by deleting evidence.
A RUNNING attempt left by a crash has no durable outcome and cannot be retried
automatically; account for the entire process group before the existing
approved abort/archive workflow. V5's elapsed limit does not kill a hung
process. V4 baseline recovery rules remain unchanged.

## Worker deadlines (V6 development protocol)

A deadline stop reports the stage, run/stage deadline, TERM time and any KILL
escalation. A silent but in-budget compile is allowed to continue. Scheduler
stop/start does not reset budgets or stop its independent supervisor.
If the supervisor itself exits, start the scheduler to reattach to its recorded
Worker. Unknown ownership, PID generation changes, unreadable process tables,
live/unknown locks and ambiguous launches remain occupied for diagnosis.

Once all owned processes have exited, isolated stopped candidates can release
the execution slot after sealing. An integration interruption preserves the
commit transaction and lease; use `recover` to complete the existing commit.
For `OWNERSHIP_BLOCKED`, inspect retained evidence and account for all recorded
processes before `recover-execution`; it will refuse any live/unknown owner.
Never use process-name-wide kills or remove a lease to make the queue advance.


## V7 stage verification failures

Inspect `stageRecovery` in task status and `stage-recovery/<phase>.json` in the
task evidence. WAITING records the persisted backoff; EXHAUSTED means the phase
budget/window or no-progress bound stopped retries. BLOCKED means inputs,
evidence or another invariant could not be preserved. Do not edit these records
or remove locks to get another attempt. Unknown or incomplete process outcomes
require ownership diagnosis and the existing approved archive/new-contract
route. A Reviewer environment stop preserves the sealed candidate; it does not
request a Coder implementation correction or count as approval.


## V8 continuity stops

Inspect queue details `planning-baseline.refresh`: input drift, protected
configuration drift, disabled refresh and unrecorded target commits each explain
why preparation stopped. Preserve the original contract and approve a revised
proposal; do not replace its planning digest or baseline evidence. Restore a
changed repository workspace strategy or obtain fresh V8 approval.

For isolated automatic integration, a changed target or source checkout stops
before a new commit intent. Preserve the candidate and resolve the drift through
a revised task. If `commit-transaction.json` already exists, retain its lease and
use queue `recover` after diagnosis; this reuses the same local commit. It must
not be discarded to free capacity. Other safely sealed pre-commit failures do
not stop independent tasks, but dependents continue waiting for integration.

## Startup waits and stale planning (1.3.1)

- `EXECUTION_CONFIG_CHANGED`: inspect listed plugin/configuration files and the
  committed/installed version fields. Review and commit intended changes, then
  obtain a fresh snapshot and approval. Same-version edits can cause this result.
- `WORKTREE_DIRTY`: resolve the listed external changes. The unstarted queue item
  rechecks automatically. A failed enqueue retains the draft instead of consuming
  an approval with no task. Use the full evidence resource for long path lists.
- `PLANNING_BASELINE_CHANGED`: the existing baseline policy did not authorize this
  HEAD. Cancel the unstarted version and replan; do not edit the stored digest.
- `COMMIT_PREFIX_INVALID`: fix the prefix's existing one-line format. This is a
  configuration error separate from a dirty workspace.
- `PRECONDITION_CHECK_FAILED`: inspect the named command, exit status/signal and
  bounded diagnostic. Missing tools or incomplete Git output never mean clean.
- `PROCESS_IDENTITY_UNCERTAIN`: retain locks and inspect the recorded live process.
  A localized old timestamp does not prove that its owner died. New records use C
  locale; recovery remains available after the recorded process has actually exited.

A wait with `workspaceCreated: false` uses `queue cancel`; an occupied task uses the
approved abort flow. No repair budget is spent while waiting for startup conditions.


## Long Release builds or PENDING while Coder is active

Version 1.3.1 aligns Planner with generated affected Debug contracts and projects
live Shell state into queue status. Check `state`, `recordedState` and `progress`;
`workerAlive` and elapsed time do not establish build progress or a deadlock.
Already approved V4 contracts still execute their original full verification,
including configured Release tasks. Upgrade does not narrow their authority.
Use the existing approved abort/cancel workflow and obtain a new scoped proposal
when a different verification policy is needed; do not edit a sealed contract.

## Build policy and framework compatibility

The default V9 `buildTaskAllowlistEnabled: false` does not block auxiliary clean,
Delete or finalizer dependencies of a selected entry. It does not authorize a new
clean command, extra test suite or different filter. A legacy contract remains
strict until an explicitly approved versioned revision; do not edit sealed JSON.

For `BUILD_POLICY_MISMATCH` or a stale fingerprint in allowlist mode, inspect the
retained graph, run bounded deep doctor analysis for the exact entry, review the
project policy, and propose a revision. Do not copy a report into the authorization
file or allow all Delete tasks. Dynamic targets/custom actions remain unknown.

Framework preflight checks committed source conventions. Future tests are not
reported as runtime-discovered. V9 understands ordinary inherited methods; when
static identity cannot be established, explicit `runtimeDiscovery: approvedTargets`
allows one bounded observation within approved filters. Mismatched identities
require diagnosis/revision; compilation failures are never valid RED.

Inventory failures distinguish compatibility, testPreparation, environment,
implementation and integrity/unknown failures. Compatibility attempts consume a
separate finite diagnostic budget, not preparation fixes. Deterministic unchanged
inputs cannot automatically retry. Unknown failures stop for diagnosis. Pre-RED
recovery preserves baseline bytes and all attempts. Contract revisions inherit
counts and deadlines; deleting evidence or resetting a ledger is not recovery.
Task details expose `revision-budget` and `contract-revision` through bounded
paged evidence. Service availability does not mean an executor is running.
