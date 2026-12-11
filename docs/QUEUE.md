# Queue and background execution

Version `1.7.0` stores proposals and approved contracts under
`<git-common-dir>/automation-runtime/inbox/queue.json`. A contract is runnable
only after its full plan, version, digest, target branch and commit policy are
approved and durably recorded. Planning reads a fixed `planningHead`, so another
Coder's active files and branch do not affect the proposal.

Planner first receives compact branch and commit metadata. It discovers paths
through bounded `list` pages and reads exact UTF-8 content through bounded
`readChunk` pages. Every cursor is tied to the same `planningHead` and query;
changing the commit, path, prefix or query rejects the cursor.

## Project adaptation evidence in the current candidate

The read-only doctor tool can request static, configuration, or exact graph
evidence. Verification selection requires the fixed `planningHead` and reads
the reviewed project policy from that commit. A missing policy may yield an
authority-free, narrowed `verificationPolicySuggestion`; it must be reviewed
and applied before contract sealing. A focused Test task compiles its inputs;
`includeAssemble` adds a separate artifact build only when requested. Queue
admission still requires an approved contract. Multiple equally suitable test
or assemble tasks block automatic selection until the policy narrows them.

`project-profile refresh` writes diagnostic evidence only while the queue is
idle. `project-policy auto-apply` also requires an idle queue and an explicit
project opt-in, and can only narrow an existing policy. Added tasks, environment
keys, or a changed build mode require explicit review. These operations do not
revise contracts already approved or restore stale execution evidence.

## Normal use

Start OpenCode with `scheduled-planner` and use `/change`. Approve the displayed
proposal and the returned contract question. After enqueue, Planner returns;
you can plan and approve B or C while A is executing or awaiting acceptance.
Only the current task's plan and contract enter its working diff.

New installations configure `isolatedWorktree` and `humanApproval` in
`automation/config.json`. A draft that omits either policy inherits the
repository configuration; an explicit value in the reviewed contract overrides
that configured default. Human tasks stop at `AWAITING_HUMAN`;
`/acceptance TASK-ID` presents the latest review and candidate and asks a new
question before requesting integration. Automatic tasks proceed from
`READY_TO_COMMIT` to local commit and integration without a final question.
They never produce a fabricated human-acceptance record. Completion shows the
local commit SHA, authorization source and `pushed: false` (未推送).

| Workspace policy | Commit policy | When the next independent task may start |
| --- | --- | --- |
| `inPlaceExclusive` | `humanApproval` | After acceptance, local integration and directory handoff, or approved abort |
| `inPlaceExclusive` | `autoCommit` (configured default or explicitly sealed override) | After build, contract-scoped tests, Review, local commit/integration and handoff |
| `isolatedWorktree` (new-install default) | `humanApproval` (new-install default) | After the worker and its children exit and its result is safely sealed |
| `isolatedWorktree` | `autoCommit` | V8 must explicitly authorize isolated auto integration; after verified local handoff, or safe sealing and confirmed exit on a pre-commit failure |

Both workspaces use one execution slot per Git common directory. A retained
isolated candidate keeps its own directory; revalidation and integration must
reacquire that same slot. Dependencies wait for `COMPLETED`, which means
integrated locally. Review approval and commit creation alone do not satisfy a
dependency. Fixed workspaces remain occupied during failures and human waiting.

The worker resolves the Android SDK from `ANDROID_HOME`, `ANDROID_SDK_ROOT`,
then the source repository's `local.properties` and passes the resolved location
to its shell and Gradle processes. Isolated worktrees do not copy that local file.
Every mutating task script binds the workspace queue key and run ID to the
active Worker. The script may share the Worker's process group or be a proven
descendant in a separate OpenCode tool process group; an unrelated process is
rejected even if it copies the visible run ID.

## Withdraw an unqueued draft (1.7.3)

An unapproved draft can be retired without approving or running it. Read its
exact versioned key and digest from `queue status .`, then run:

```bash
opencode-android-orchestrator queue withdraw-draft . TASK-EXAMPLE@1 <digest> "Withdraw this proposal"
```

Planner uses intake action `withdrawDraft` with `key`, `digest`, and `reason`,
only on an explicit user withdrawal request. No contract approval is granted.
An exact digest and a nonempty reason of at most 2048 UTF-8 bytes are required.
The command does not start or wake the service, change pause/fault state,
modify the checkout, or withdraw any other task.

The queue transaction moves the complete sealed draft into `withdrawnDrafts`,
with `withdrawnAt` and `reason`. Contract, plan, original digest and verification
preview remain unchanged and readable through `queue status . TASK-EXAMPLE@1`
or task `readEvidence`. Status is `WITHDRAWN`; there is no live readiness claim.
Planner's queue overview shows the most recent 20 withdrawals and their total
count; use the exact key for older history.

Repeating the same key/digest returns the original withdrawal without changing
its time or reason. Enqueue and withdrawal share the same queue lock: a draft
cannot be both admitted and withdrawn. An old approval or review cannot revive
it. A new proposal for the same task ID receives a higher version and needs
fresh approvals. Existing queue files without withdrawn history need no migration.
The withdrawn draft is absent from the active `drafts` array, so an older client
cannot enqueue it using the former key/digest. Older versions do not understand
withdrawal history; use a version supporting it for subsequent planning, rather
than downgrading and recreating a withdrawn task ID.

Already queued, running, completed, or previously cancelled tasks are rejected;
use the existing cancel/abort lifecycle as appropriate. Delegated drafts require
the original trusted driver. Uncommitted edits or an advanced planning branch
do not prevent withdrawal; they are preserved, not reset.

## Bounded verification (default in 1.5.0)

New capability-based examples use this explicit envelope under `verification`:

```json
"scope": {
  "version": 3,
  "mode": "bounded",
  "maxManualRetries": 1,
  "baseline": "snapshot",
  "buildMode": "incremental",
  "regressionTests": [],
  "tasks": { "assembleTasks": [], "lintTasks": [], "deviceTestTasks": [] }
}
```

`targetTests` fixes RED/GREEN class or method filters. `regressionTests` lists
additional final targets. Task arrays select concrete discovered module/variant
tasks; empty means no extra invocation. A target Test task compiles its necessary
inputs, so an assemble task is needed only for an actual artifact requirement.
Repository-required lint or device coverage must be explicit. Unknown coverage
blocks; no consumer/module/full-suite fallback or automatic variant expansion is
permitted. Generated tests must stay within the approved behavioral scope.

Before the proposal question, a configuration-ready Android task calls intake
action `prepare` with an unbound V10 contract and `draftJson` containing
`{contract, planningHead, verificationRequest}`. The tool reuses a still-current
configuration profile or refreshes diagnostics while the queue is idle; it
returns the completed adaptation snapshot and the same bounded preview checks.
Existing V9 and nonadaptive contracts call intake action `preview` with
`{contract, planningHead}` (CLI: `queue preview <directory> <input.json>`).
Both paths read configuration at the exact commit, run no behavior tests, and
neither write a draft nor consume an approval receipt. Display the returned
tasks, filters, variants,
modules and necessary dependency compilation. Draft seals this computed plan and
configuration hash into its digest. Enqueue rejects a changed preview/configuration.
Old stored drafts have no added fields and retain their original digest/approval.
New V1/V2 or unscoped contracts in capable projects require an explicit reviewed
`verificationFallbackReason`; legacy behavior is never the default.

Baseline test execution is optional and defaults OFF. `snapshot` records source,
configuration and test-definition identities without Gradle and never claims a
passing original test result. If preserving original tests cannot be established,
stop for explanation; do not silently enable baseline or expand testing. Explicit
`execute` runs only the declared target baseline tests. Incremental compilation
and build-cache reuse are the defaults, with intermediates retained. Explicit
`clean` is available; failure recovery never adds clean/cache deletion/global
`--rerun-tasks`. Cold builds and dependency changes can still compile necessary
inputs inside the approved graph.

GREEN runs targets only; independent Review can reuse valid GREEN evidence at
identical HEAD/inputs/environment. Final integration runs targets again at the
fixed candidate commit, plus approved regression/build/lint/device tasks. Changed
HEADs cannot share test evidence. Repeated verification at the same fixed candidate
reuses sealed checkpoints; recovery reruns only the failed part. This avoids
repeated assembly without weakening candidate identity.

## Selected regression tests (explicit scope V2)

Historical V2 examples propose `verification.scope` as
`{ "version": 2, "mode": "affected-tests", "variants": "debug", "maxManualRetries": 1 }`.
An existing V1 `affected` contract retains module-wide verification.

For at most eight concrete Java/Kotlin source/test paths in one application
module, the selector follows source-symbol references and their transitive callers,
includes changed test classes and all contract target filters, and retains every
selected build variant. It accepts existing block-method-body changes; API,
field/import changes, new/deleted production sources, libraries, broad globs,
reflection/class loading, unsupported syntax or an unprovable mapping fall back
to module tests. This is conservative lexical analysis, not compiler-level or
coverage-based proof. No five-minute guarantee is implied. Intake previews
`testSelection.targets`, reasons and fallback before approval; final selection
uses actual changes. Build/lint/device requirements are not weakened.

The baseline and final regression step run the selected set when eligible.
Selected filters must produce actual passing, non-skipped cases. Every case in
the sealed selected baseline must remain present and passing, including when
the final selection falls back to module tests. Compiler outputs
may use Gradle's build cache; test outputs still cannot. Exact target filters
already covered by the sealed focused GREEN are not rerun. Independent AI Review
still runs; unchanged GREEN verification can be reused after ledger, file and
runtime checks at the same HEAD. Integration at a new commit reruns verification,
since build plugins can depend on commit metadata.
Changed inputs or failed/interrupted evidence cannot authorize reuse. Historical
baseline results from different tasks are not reused by this version.

## Affected verification and recovery

Older V1 contracts generated from discovered capabilities use V7 with:

```json
"scope": { "version": 1, "mode": "affected", "variants": "debug", "maxManualRetries": 1 }
```

Place this under `verification`. V7 execution, baseline recovery and stage recovery
policies remain required. A build with no Debug variants generates an explicit
`all` policy instead. Existing approved contracts retain their prior requirements;
refresh discovery and approve a new contract to adopt this policy.

Narrow `allowedPaths` before drafting. Intake previews the baseline task selection
and rejects unmapped source roots. Baseline tests cover this approved envelope;
GREEN, independent Review and integration select tasks from actual changed paths,
including deleted/renamed paths and transitive project consumers. The full capability
matrix remains an allowlist. Test-only changes run the affected unit suites without
application assembly. Explicit target tests and acceptance build/lint/device evidence
remain mandatory. Debug does not cover Release-only sources: narrow the scope or
approve `variants: "all"`. Device source changes require `deviceTestsRequired`.
Custom source sets that cannot be mapped fail before builds; no full-build fallback
silently changes the approved policy. Dependency propagation is conservative across
configurations. Gradle can still compile dependencies of selected tasks.

`verification-plan.json` records modules, source sets, selected variants, reasons
and task paths. `verification-result.json` and `stage-recovery/verification-*.json`
record the actual steps and immutable logs. The historical `full-test-verification.json`
filename has `fullTestsExecuted: false, affectedTestsExecuted: true` for this policy.
Status/review expose bounded summaries and exact digest-bound evidence reads.

Focused inventory, affected unit tests, assembly, lint, device tests and final
inventory validation are separate steps. Automatic environment retries repeat only
the failed step within `stageRecovery` limits. A transport error such as a dependency
GET failing with “Remote host terminated the handshake” is environmental; certificate,
authentication, missing-artifact, compilation and assertion errors are not retried as
network faults. Exhaustion preserves implementation-fix budgets and the candidate.

Use the existing reviewed `resume-task` operation for an environment-blocked GREEN
or Review candidate. It binds approval to the candidate, target and sealed recovery
ledger, checks source/configuration/runtime/test evidence again, and consumes a
`scope.maxManualRetries` allowance. Passed steps are reused only for the same
candidate and environment; Review recovery still starts a fresh Reviewer decision.
Source, target, configuration or evidence drift requires a revised task. For a
committed `INTEGRATION_BLOCKED` candidate use existing `recover`; it retains the
commit transaction and the same bounded step recovery. Automatic counters are not
reset by manual recovery or Review corrections. Each new manual attempt gets its
approved stage elapsed-time window and remains under Worker supervision.

Pausing prevents ordinary reservations and automatic baseline retries. An already
approved `abort` request may still reserve the slot to archive a retained candidate;
workspace leases, active process ownership and public fault checks still apply.

## Service and scheduling

Each newly approved contract atomically clears the queue's pause flag when it
is enqueued, then starts or wakes the package-owned detached service. This
resumes the entire queue; existing tasks keep their normal priority/FIFO order,
deadlines and dependencies. Failed or duplicate enqueue requests do not clear
the pause flag, and enqueue never clears a fault or replaces an active executor.
Closing the Planner does not stop the service. Enqueue notifications, deadlines,
worker completion, startup recovery and periodic scans all use the same atomic
reservation logic.
Idle scans do not call a model. No launchd or external Scheduler is registered.
The machine must be awake; a restarted service scans overdue entries once
through normal arbitration. Recurring task-template generation is not exposed
in this release; each approved contract has at most one initial execution.

`notBefore` requires an ISO timestamp with an explicit timezone, for example
`2026-09-14T22:00:00+08:00`. `dependsOn` contains previously approved task IDs.
Default ordering is FIFO; priority ranges from -100 to 100, higher first, without
preempting active work. Duplicate approval of a version returns its queue item.
To revise an unstarted approval, cancel it and approve a new draft version.
An executing version stays sealed; use a new task ID for later changes.

```sh
opencode-android-orchestrator queue status .
opencode-android-orchestrator queue status . TASK-A
opencode-android-orchestrator queue pause .
opencode-android-orchestrator queue resume .
opencode-android-orchestrator queue priority . TASK-B 10
opencode-android-orchestrator queue cancel . TASK-C
opencode-android-orchestrator queue stop .
opencode-android-orchestrator queue start .
```

An unsuccessful OpenCode agent process retains its task's logs and stopped
candidate. Its exit code alone does not establish a shared execution fault.
In isolated mode, independent tasks can continue after sealing and confirmed
process exit; dependent tasks still wait for successful local integration.
Fixed mode continues to hold the directory until approved recovery or abort.
Unknown ownership, incomplete repository leases and shared scheduler failures
still block consumption. No automatic environment retry is implied.

Reviewer interruption recovery uses the approved queue `resume-review` request
and the one-argument Shell entry. It rechecks the sealed diff and does not rerun
Coder. The orchestration step bound supports zero, one or two configured Review
corrections, including a final budget-exhaustion state check.

Pause stops new reservations until explicit resume or a new contract is
successfully enqueued. Stop terminates the scheduler while preserving
its active detached worker. Resume does not clear a fault. Notifications are
persisted until acknowledged, so the original Planner session need not remain
open. `queue --help` lists direct local-operator commands; interactive agents
use bounded plugin tools and actual question receipts instead of the CLI.

### Bounded task review and evidence

The interactive `android_orchestrator_queue` tool returns `task-summary-v1`
for task-specific `status` and `review`. Each response, including the complete
registered approval question, is limited to 16 KiB of serialized UTF-8 JSON.
Full contracts, plans and test inventories are not inlined into these responses.
The `evidence` index lists resource names, formats, serialized byte counts,
SHA-256 digests and optional summary previews. Previews are not complete evidence;
large summaries may be omitted while their resource descriptors remain available.

To inspect a resource, call the same tool with `action: "readEvidence"`, the
task `key`, a `name` from the index and its `evidenceSha256`. Read `content` and
follow `nextCursor` using the same arguments until it is null. JSON resources
are compact JSON; the plan is plain text. Concatenated chunks preserve the exact
resource text. Every page also fits the 16 KiB limit, including JSON escaping.
Cursors bind the task, contract digest, candidate, target branch HEAD, resource
name and content digest; a change requires refreshing status or review.
This interface accepts resource names, not arbitrary filesystem paths.

Before requesting approval, inspect the relevant evidence and show the operation
and candidate to the user. Pass the complete `question` from `review` to the
host question tool unchanged; never reconstruct an approval question from its
summary or treat a copied approval sentence as a receipt. Wrong-session,
changed-candidate and reused receipts remain invalid. Evidence reads are read-only
and do not replace the pending question. Local operator CLI output and on-disk
evidence retain their existing formats.

## Policy, capacity and verification

Pause and finish/abort retained workspaces before changing repository mode:

```sh
opencode-android-orchestrator queue pause .
opencode-android-orchestrator queue policy . isolatedWorktree humanApproval
```

Avoid approving new contracts during this maintenance pause: a new enqueue
resumes queue consumption. Review and commit the changed
`automation/config.json` before resuming. The queued task fixes its workspace
strategy when claimed. Its commit authorization
remains exactly the approved choice: changing a default cannot grant autoCommit
to an older task. Direct configuration drift while a workspace is retained
blocks scheduling; restore the recorded strategy before recovery.

Schema V6 queue defaults are `scanIntervalMs: 5000`, `maxWorkspaces: 3` and
`maxWorkspaceBytes: 21474836480`. Capacity includes retained isolated workspaces,
including completed directories when automatic cleanup is disabled. Reaching
count or disk limits pauses new isolated execution while still accepting intake;
acceptance, recovery and cleanup of existing tasks remain eligible. Occupied or
failed directories are never deleted simply to free queue capacity.

Queued execution requires `unitTestsEnabled: true`. A temporary Gradle init
script disables up-to-date and output-cache reuse only for Test tasks, records
actual suite results and rejects missing/skipped-only evidence. The invocation
uses `--no-configuration-cache`; compilation and build caches remain usable.
It does not run `clean` or rerun all dependency tasks. Coder, Reviewer and local
integration perform the unit-test and build gates selected by the approved scope.
Unscoped legacy contracts retain the configured full suite and build gates. Evidence records
fresh-test logs, configured tasks and elapsed seconds.

The 1.3.1 installer generates schema V7 with affected verification when project
capabilities exist; Android variants default to Debug. Projects without capabilities
retain schema V4. Both use verification version 2. The 1.0.5 package
does not include this protocol. Every verification case
has a stable ID, a one-based acceptance-criterion reference, an evidence source,
an exact test identity, and a pre-change classification:

- `preserve` must pass before and after implementation;
- `change` must fail before implementation with the approved exception type and
  optional message fragment, then pass afterwards;
- `observe` may record a previously uncertain boundary, but a failure is
  accepted only when the contract declares its expected cause.

Planner declares only the task behavior cases. Before Coder edits any test,
`claim-task.sh` captures every existing case in the approved focused scope.
Fully qualified configured Gradle Test paths distinguish modules; overlapping
filters are combined per task. Each parameter instance must have a distinct,
stable `(taskPath, className, name)` identity. Ambiguous identities are rejected.

The sealed contract explicitly includes:

```json
"inventory": {
  "mode": "focusedBaseline",
  "existingSkips": "reject",
  "emptyBaseline": "reject"
}
```

Use `existingSkips: preserve` only to preserve already skipped regression cases;
it never permits a new skip or skipped behavior case. Use `emptyBaseline: allow`
only for an intentionally empty task/filter scope, such as a new test class.
An empty RED/GREEN is still rejected. Policies apply per task, not only to the
combined result count. Baseline failures always block before test edits.

`record-red.sh TASK-ID` runs the shared collector on unchanged production code.
It combines the captured regression cases and approved behavior cases into one
manifest. Missing/extra cases, new skips, ambiguous identities, unexpected
failures, incomplete events and build failures cannot become RED. GREEN must
cover the same manifest. No stale XML, cached Test result or discovery dry-run
is accepted as an actual execution. JUnit XML and Gradle logs are retained with
the run-bound event stream; the stream and its completion/count records drive
the decision. See [Gradle Test](https://docs.gradle.org/9.4.1/dsl/org.gradle.api.tasks.testing.Test.html)
for the underlying execution and listener APIs.

Evidence binds the contract, configuration, original execution baseline,
collector, full test/resource snapshot and attempt files. JVM source sets and
Android test source providers discover custom inputs without expanding contract
or agent edit permissions. Symlink, external and generated inputs fail with a
specific unsupported-input reason. Test and resource inputs freeze after RED.
The final check also binds GREEN to the verified HEAD and working files.
Each GREEN invocation first invalidates the previous success in
`green-verification.json`. Final checks require a PASSED marker bound to the
same verification run and report digest; failed, interrupted or early-rejected
reruns cannot reuse an older successful report.
Human-owned commit-prefix and snapshotted worktree-allowlist files remain outside
the evidence; changing the exclusion policy invalidates its binding. Such files
cannot also be test inputs. An isolated candidate can revalidate an advanced
production baseline, but incoming changes to frozen test inputs block it and
require a newly approved task, not replacement of the original RED.

Failed attempts remain under `inventory-attempts/`; only a complete valid RED
is sealed. Queue details and `status.sh` expose `baselineInventory`,
`testManifest`, `greenInventory` and `inventoryStatus` (queue details use the
hyphenated file names). Status includes the phase, reason code, offending cases
and next action. Acceptance reports include baseline/RED/GREEN coverage and
the permitted skips. `processExitCode` is the actual Gradle status; for V4 the
legacy `red.exitCode: 1` means `approved-case-failure`, because the collector
allows Test tasks to complete and classifies failures itself. The reviewer must
still check the semantic origin of the expected failure, beyond type/message.
Structured errors carry the queue execution ID. Errors from older executions
or malformed status sidecars do not replace the current script's failure.

V1/V2 retain the legacy failure-text command. Existing V3 contracts retain their
declared-case-only verification. New inventory coverage requires a V4 contract
and fresh approval, not an in-place rewrite of old evidence. Upgrading templates
and executor must be done together after the development build is versioned;
same-version production installations remain verification-only.

## Baselines and recovery

Before execution, changes to contract-relevant files or execution configuration
since planning require a revised contract and fresh approval. Planning files of
other completed queue tasks are not treated as execution configuration changes.
For an isolated waiting candidate whose local target advanced, request
`revalidate`; it preserves the original evidence, rebases a nonconflicting
uncommitted candidate in the same worktree, reruns contract-scoped build/tests/Review and
produces a new candidate ID. Conflicts or policy changes preserve the workspace
and block progress. Old final acceptance cannot approve the new candidate.

All local commits use a persisted transaction: `INTENT`, `COMMITTED`, `VERIFIED`,
`INTEGRATED`, `COMPLETED`. Recovery checks the sealed tree, parent, target,
authorization and local refs before reusing a commit or completing handoff.
It never force-updates the target or pushes. A fixed directory is reusable only
after local integration and handoff succeed.

```sh
opencode-android-orchestrator queue recover-lock .
opencode-android-orchestrator queue recover-execution .
opencode-android-orchestrator queue recover . TASK-A
opencode-android-orchestrator queue clear-fault .
```

Inspect status and evidence first. Lock recovery proves the recorded owner has
exited; a heartbeat timeout alone never steals a live lock. Execution recovery
also checks the whole worker process group. If a reservation has no registered
worker, stop its recorded launcher before recovering it. Unknown ownership
retains the execution slot. `recover` is only for an existing sealed commit
transaction; baseline interruptions before `baseline.json` exists may use the
bounded `/resume-task` route; Reviewer interruptions use `/resume-review`.
V4 inventory capture happens after `baseline.json` is written, so an interruption
at that stage cannot use baseline-only resume. Inspect the retained attempt,
request approved `/abort-task` archival, correct the cause and approve a new task.
Do not delete or overwrite baseline/RED evidence to make recovery pass.
Running cancellation uses `/abort-task` and waits for a safe
agent boundary before archival through the execution slot. A hung external
process must be diagnosed and stopped before ownership recovery can succeed.

Upgrade and uninstall require the service stopped, no active execution, and no
retained unfinished workspace. Inbox, notifications and audit data remain in
the Git common directory. Commit-message prefix and worktree-allowlist sidecars
remain human-owned. See [Migration](MIGRATION.md), [Troubleshooting](TROUBLESHOOTING.md)
and [Security](SECURITY.md) for lifecycle and trust boundaries.

## V5 baseline checkpoint recovery (1.1.0)

V4 remains the default contract example. A new V5 contract keeps verification
version 2 and every V4 inventory/RED/GREEN gate, and additionally requires an
explicitly approved `recovery` object. Adding it to V4 is rejected. For example:

```json
{
  "version": 1,
  "scope": "baseline",
  "maxEnvironmentRetries": 2,
  "maxManualRetries": 1,
  "maxSameFailureRetries": 2,
  "maxElapsedMs": 900000,
  "initialDelayMs": 1000,
  "maxDelayMs": 60000
}
```

Retry counts must each be 0..3. The elapsed window is 1000..86400000 ms;
initial/maximum backoff must be 1000..600000 ms with maximum at least initial.
Backoff grows exponentially with jitter. Zero retries disables that budget.
The window starts at initial capture and stops new stages/attempts after its
deadline; it does not forcibly terminate a stalled Gradle or Worker process.

The queue runs deterministic capture before Coder starts. Full unit-test
success seals `baseline-full.json`; successful focused discovery seals
`baseline-discovery.json`; collection seals `baseline-inventory.json`.
`baseline.json` is published only after all stages succeed. Recovery reuses
completed checkpoints without changing their bytes. `baseline-recovery.json`
retains each attempted stage, command/process logs, input binding, evidence
hashes, failure category and persistent next-run time. One retry spends one
budget entry even if it completes multiple stages. RED preparation,
implementation and Review budgets are independent; capture invokes no models.

Only positive network/429 signatures on failed commands authorize automatic
retry. Test assertion/compilation, authentication and integrity failures take
precedence over incidental network text. Real historical failures require a
separate correction/revised task. Unknown failures remain blocked and may use
`/resume-task` only after fresh approval within the manual retry budget.
A manual retry has its own budget but shares the elapsed window. There is no
public `retry-baseline` request; it is reserved for the approved scheduler.

Resume requires unchanged contract, execution/target HEAD, repository inputs,
configuration and recorded toolchain/environment binding. Human-owned files
excluded by the sealed worktree allowlist remain outside that input snapshot;
the exclusion policy itself is bound. All retained attempt
artifacts and checkpoints must still match the queue-sealed ledger. Revocation,
pause, dependency, process ownership and workspace lease checks still apply.
Service restarts retain counters and backoff; an ambiguous interrupted RUNNING
attempt is not automatically replayed. A rejected recovery consumes its wake,
so corrupted evidence cannot create an automatic retry loop. Successful
baseline/RED evidence is never replaced. Source or target-branch changes need
a revised contract. Baseline recovery does not refresh a stale planning head.

Inspect `queue status <directory> <key>` evidence `baseline-recovery` and `status.sh` evidence
`baselineRecovery`; queue item `baselineRecovery.nextRunAt` is the authoritative
scheduled wake (it can be null after rejection even when retained evidence has
an old time). Failed isolated tasks retain their workspace; independent tasks
may continue after process exit and sealing. Fixed-directory tasks still hold
the directory while waiting. Automatic recovery does not change commit policy.

## V6 Worker safety deadlines (1.1.0)

New V6 contracts retain V5 baseline recovery and inventory verification and
add an explicitly approved execution policy, for example:

```json
{
  "version": 1,
  "maxRunMs": 1800000,
  "maxStageMs": 600000,
  "terminationGraceMs": 15000
}
```

Place this object in `execution`. Run and stage limits are 1000..86400000 ms,
stage must not exceed run, and TERM grace is 1000..60000 ms. They apply per
reserved Worker invocation, including resume, Review recovery, integration,
revalidation and abort; V5's baseline retry count/window still spans its own
attempts. V4 remains the default example. V1..V5 never gain kill authority by
upgrading. Normal contract approval covers this policy; no repeated approval
is needed for an in-policy timeout.

The detached supervisor is outside the Worker process group, so a blocked
Worker event loop cannot disable the deadline. The durable record tracks
preparation, baseline, coding, review, integration and abort stages. Stage
changes reset only the stage limit, bounded by the original run deadline.
Log output and silence do not affect either limit. Wall-clock deadlines include
sleep; after wake an elapsed deadline triggers termination. A backwards clock
or unreadable process inventory stops supervision for ownership review.

Before TERM and each later KILL, process identity must match a fresh process
table: a unique inherited run marker or previously witnessed ancestry plus
PID, start time and process group. Detached descendants retain the marker;
ordinary Shell descendants are also recorded because macOS may hide inherited
environments. No signal targets a process name or a whole process group.
Unknown members, changed identities or unprovable locks preserve the active
slot and lease with `OWNERSHIP_BLOCKED`. Commands must preserve the ownership
environment and must not launch persistent external services. Controlled
Gradle commands use `--no-daemon`; supervised tools also inherit
`-Dorg.gradle.daemon=false` so shared Gradle daemons are not reused or killed.

TERM intent/result and grace start are persisted before escalation. Restarting
the scheduler keeps its detached supervisor alive; if the supervisor crashes,
the next scheduler scan reattaches to the same Worker. Run/stage deadlines,
known identities and TERM grace are retained. An unregistered ambiguous launch
is not replayed. A dead queue lock can be archived automatically only when its
recorded owner belongs to this supervised execution or its previous supervisor.
Lock creation writes and flushes the owner record before publishing an exclusive
hard link in the same directory. A process killed before publication can leave a
pending file, but no occupied transaction lock; after publication the complete
owner remains available for recovery. Older incomplete or unknown lock records
still require explicit diagnosis. A live or unknown lock is never stolen.
A machine reboot still requires the
operator to start the service; this change does not install a system daemon.

Two empty ownership snapshots are required before the run can be reconciled.
On timeout, all attempts and product changes remain. A safely sealed isolated
candidate becomes BLOCKED, allowing independent tasks to continue; dependent
tasks keep waiting. Fixed-directory tasks retain their directory. If a local
commit transaction exists, the task becomes INTEGRATION_BLOCKED and retains
its lease and transaction; `recover` verifies and integrates that same commit
without creating another one. Timeout never implies acceptance or authorizes
new retries. The supervisor does not roll back visible commits.

`queue status`, `queue status <directory> <key>` and `status.sh` expose supervision
state/deadlines. `worker-stop-<runId>.json` records signal intents/results and
confirmed exit, while `worker-stop-<runId>-blocked.json` preserves ownership
failures. Raw process environments and the ownership token are not included
in public status or evidence. `queue stop` stops scheduling, not supervision.
After an ownership failure, inspect the recorded identities and preserve the
workspace. `recover-execution` refuses live/unknown descendants and retains
the interrupted workspace; then use the existing approved recovery/archive
workflow. Do not clear leases or edit evidence to bypass a refusal.


## V7 verification environment recovery (1.1.0)

V7 adds required `stageRecovery` alongside the V5 `recovery` and V6 `execution`
policies. The default contract example remains V4; old tasks never acquire new
retry authority from an installation upgrade.

```json
{
  "version": 1,
  "maxEnvironmentRetries": 2,
  "maxSameFailureRetries": 1,
  "maxElapsedMs": 900000,
  "initialDelayMs": 1000,
  "maxDelayMs": 60000
}
```

Retry limits are 0..3, elapsed time is 1000..86400000 ms, delays are
1000..600000 ms with maximum at least initial. RED, GREEN and Reviewer
verification each share one cumulative budget across calls and correction
cycles. The phase recovery window starts at its first verification. Successful
verification resets the consecutive-failure counter, never the retry counter
or elapsed window. This is not a model-cost or cross-phase task-time budget.

Only identified transient network/rate-limit failures of deterministic
verification may retry. Real assertions, compilation failures, configuration,
unknown errors, scope/integrity failures and signal termination never grant
retry authority. RED still requires the approved behavior failure and all
existing regression checks. Environment retries do not consume preparation
fixes, implementation gate attempts or Review correction cycles. Review
verification exhaustion becomes BLOCKED without creating CHANGES_REQUESTED.
The same model invocation remains responsible for the script result; no model
call, approval, local commit or integration transaction is automatically replayed.

Backoff is exponential with jitter and a persisted next-run time. The bounded
wait retains the Worker slot; V6 supervision still enforces its deadline and
covers blocked commands. Scheduler restart leaves that Worker running. Attempts,
counts and deadlines live under `evidence/<task>/stage-recovery/`. Logs and
inventory attempts are retained and checked before retries, along with the
contract, HEAD, working files, configuration, tool environment and sealed
baseline/RED evidence. New calls never reuse a previous successful verification.
The queue seals each phase ledger's SHA-256 through the active supervised
Worker. Rewriting or deleting a ledger cannot reset its counters or backoff;
unowned checkpoint calls are rejected. Approved product deletions remain part
of the input snapshot, and restoring a deleted file during backoff invalidates it.

Changed inputs or evidence stop the phase. A crashed attempt with no durable
outcome or an occupied recovery lock also stops; no timeout steals a lock.
An exhausted phase cannot be reset by re-invoking a command. Preserve evidence
and use the existing approved archive/revised-contract workflow. This protocol
does not add automatic recovery of unknown outcomes, provider errors, or retries
after a Worker termination. `queue status <directory> <key>` and `status.sh`
expose `stageRecovery`; real Android/provider and physical sleep/reboot tests
remain separate acceptance work.


## V8 isolated integration and planning refresh (1.1.0)

V8 retains all V7 inventory, baseline recovery, stage recovery and Worker deadline
policies, and requires `continuity`:

```json
{
  "version": 1,
  "isolatedAutoIntegration": true,
  "planningRefresh": "completedQueueTasks",
  "planningInputs": [
    "app/src/main/java/example/Feature.kt",
    "app/src/main/java/example/Dependency.kt",
    "app/src/test/java/example/FeatureTest.kt",
    "app/src/test/resources/**"
  ]
}
```

Set `isolatedAutoIntegration: true` only with both `workspaceStrategy:
"isolatedWorktree"` and `commitPolicy: "autoCommit"` in the sealed draft. The
approval question explicitly grants automatic local integration. Existing
contracts, including queued fixed-directory auto-commit tasks, do not gain this
authority from a default policy change. V8 also binds the workspace strategy at
approval; restore it or approve a revised task after a repository policy change.
The default example remains V4 and new-install defaults remain human approval.

After fresh contract-scoped tests, build and independent Review, the same repository slot
verifies and fast-forwards the approved local target. The persisted five-stage
commit transaction binds the candidate, parent, tree and original authorization.
No remote operation or fabricated human-acceptance record is produced. Pause
prevents new reservations; revocation or an abort request prevents starting an
automatic commit. Target drift, source checkout drift or unsealed changes stop
integration. This does not authorize an automatic merge, rebase or new model
attempt. An existing transaction keeps its lease for explicit `recover`, which
reuses its recorded commit. Before a transaction exists, a failed isolated task
can be safely sealed and released after process exit, so independent tasks can
continue; its dependents still wait for actual COMPLETED integration.

`planningInputs` declares the files and selectors whose contents informed the
requirement, interfaces, design and approved test meaning. Include dependencies
and relevant tests/resources, not just editable files. At draft time the queue
seals a digest of matched paths, Git blob IDs, modes and selectors at the fixed
planning HEAD. Empty matches represent absent inputs, so future additions are
also detected. Symlink and submodule inputs are rejected. The selectors grant
no edit permission and do not replace `allowedPaths`. An incomplete declaration
cannot prove semantic independence; Planner must disclose uncertainty and use
`planningRefresh: "reject"` when dependencies cannot be stated reliably.

With `completedQueueTasks`, prepare may advance the execution baseline only if:

- Every declared planning input is unchanged, including matched file additions,
  deletions and executable modes.
- Execution configuration is unchanged. Other completed tasks' sealed plan and
  contract files are exempt; build scripts and verification configuration are not.
- Every intervening commit forms one linear chain of completed queue integrations
  on the same local target, with matching approval and persisted transaction.
  Unrecorded external commits and merge commits require a revised contract.

Changed inputs or denied refresh enter BASELINE_REVIEW before workspace creation
or model execution. Use `planningRefresh: "reject"` to require reapproval on any
HEAD advance. Legacy contracts retain their existing allowed-path drift rules.
The original contract, planning HEAD and input digest remain unchanged; queue
`planning-baseline` evidence records the actual execution HEAD, prior integrated
tasks and decision. Prepare and capture a new baseline on that execution HEAD;
never reuse another task's baseline, RED or Review evidence. Refresh is available
only before execution, not a way to reset an existing task's retry budgets.

## Startup readiness in 1.3.1

Snapshot and draft sealing check for uncommitted execution inputs. Review and commit
an installation upgrade before planning against it. Equal version numbers do not
prove equal configuration. The approval card includes readiness, its check time,
planning and observed HEAD, changed-path count and the next action. Full path evidence
is available through `readEvidence`, including for a draft key. Enqueue rechecks the
current condition; a previous card is not a permanent clearance.

`WAITING_PRECONDITION` means no coding workspace has been created. The item retains
its original digest, approval, baseline and scheduling policy. The scheduler does
not launch Coder or Gradle, consume repair budgets or hold the executor slot while
waiting. Existing wake events and bounded periodic scanning recheck conditions.
Identical conditions do not generate repeated notifications or queue writes.

Use `cancel` for an unstarted wait; `abort` requires an existing task workspace.
Pause prevents automatic starts. Restart preserves waits. Cancelled versions never
revive. A restored workspace can resume automatically; a changed configuration or
unauthorized baseline produces `REPLAN_REQUIRED` inside the wait record. Cancel
that unstarted version, take a new snapshot and approve a new contract. V8 baseline
refresh still requires its original completed-queue-task policy and sealed commit
transactions. Older contracts keep their original baseline policy.

A running or retained predecessor can coexist with planning and queue intake when
ownership is provable: matching workspace metadata and lease, a verified worker or
sealed candidate, and exact approved artifacts or the sealed diff. Arbitrary edits
inside allowedPaths are not ownership evidence. During a live, unsealed edit whose
origin cannot be established, intake retains the draft and asks for a recheck after
sealing; isolated worktrees allow continued intake while Coder edits its own tree.

Both staged and unstaged changes to `automation/automation-commit-prefix` are exempt,
even under `automation/**` protection. This exception does not include other files
with that name. Rename sources and destinations are checked independently. Prefix
format validation remains separate (`COMMIT_PREFIX_INVALID`). Committed changes still
obey the existing baseline and planning-input authorization rules.

Approval receipts are read before the synchronous enqueue transaction and consumed
only after durable publication. A failed check/write retains the unconsumed receipt
in the live plugin process; a process restart requires a fresh question if no item
was published. If publication succeeded before interruption, replay of the exact key,
digest and approval returns the existing item, including cancelled items, without
creating a second execution. The approval proof is stored in that item's authorization.


## Planning defaults and live progress in 1.3.1

Planner reads the generated task template and capability configuration at its fixed
planning commit. It presents affected scope, variants, recovery and execution
limits for explicit approval. In 1.5.0 a new non-bounded draft in a capable project must include
`verificationFallbackReason` (at least 10 characters, at most 512 UTF-8 bytes) on
the draft input. This reason is sealed into the digest and displayed in approval
text; full verification may include every configured Release build. Bounded V3 drafts
omit the reason; new V1/V2 scope drafts require one. Existing stored drafts and approvals retain their original policy.

`queue status`, per-task details and the OpenCode queue tool report the current
Shell `state` while its owning worker is live. `recordedState` retains the durable
scheduler value; `progress` includes the run ID, observed stage, update time,
elapsed time and a bounded note. A live worker is not proof that Gradle is making
progress: elapsed time is measured since the last state update, not a heartbeat.
Only observations matching the active run, task and workspace are used. Corrupt,
stale or terminal observations cannot complete a task or release a queue slot;
execution and authorization continue to use durable records. Legacy initial runs
can be displayed using workspace binding; resumed runs need a fresh run-bound
state update.

## Local candidate validation

See [local candidate trials](LOCAL-TRIAL.md) for artifact identity, bounded delegation,
model continuation, and mandatory original-installation restoration. This path
requires its own recorded validation and does not publish to npm.

## V9 policy and revision protocol

`buildPolicy` seals the effective `buildTaskAllowlistEnabled` boolean. Compatible
mode uses `policySha256: null` and `rules: []`. Allowlist mode seals the project
policy digest and exact closure digests for focused/build/prepare entries. Test
scope validation is independent of auxiliary build task validation in both modes.
The current config cannot override approved V4–V8 `legacyStrict` semantics.

`doctor DIRECTORY --entry=:app:testDebugUnitTest --analyze-build --json` analyzes
that exact graph without executing task actions. Configuration can still access
repositories or write caches. Plain doctor reads cached status only. Analysis has
a bounded timeout (default 120000 ms, maximum 300000 ms); missing, stale, failed,
invalid and unknown reports remain distinguishable. Unknown Provider targets,
custom Delete actions and symlinked paths cannot produce an allowed policy.

`build-policy suggest DIRECTORY REPORT_JSON [focused|build|prepare]` returns a
proposal. Review and save its `policy` object, then explicitly run
`build-policy apply DIRECTORY POLICY_JSON`. Commit the policy and configuration
before planning. Apply preserves prior policy bytes and does not enable strict
mode. `build-policy select DIRECTORY CONTRACT_JSON` selects only required stage
closures; fill the returned `buildPolicy` into a new contract before preview.
`build-policy show DIRECTORY` reads the current policy. Analysis never grants
permission. Delete rules record generated roots and exact include/exclude
patterns, such as `**/*.bundle.map`, rather than granting every Delete task.

Draft input may contain `revision: {parentKey, kind, reason}`. Use a new V9 task ID
and plan path, preserve original cases, and retain the original baseline, branch,
workspace/commit policy and deadline. The parent must be stopped with a sealed
candidate; active execution, unsettled ownership and integration transactions
block revision. Enqueue seals the successor and requests normal parent archival
atomically. A successor waits until the parent is ABORTED and the workspace is
released. Archived candidates and historical evidence remain available.

`revisionPolicy` limits compatibility revisions to at most 2 and supplemental
revisions to at most 1. Only unchanged-scope supplemental revisions after an
independent CHANGES_REQUESTED Review can use `autoWithinScope: true` from the
parent. The intake tool returns `preauthorizedRevision` explicitly. Compatibility
changes and scope expansion require fresh proposal/contract question selections;
a trial grant does not implicitly authorize a second task. Original test bytes,
preparation counts, recovery counters and deadlines carry forward through the
trusted worker bridge. Previous baseline/RED/GREEN/Review/integration bindings
are invalidated and verified again. New behavior tests require actual baseline
RED and candidate GREEN; the existing baseline-passing supplemental mechanism
handles additional retained-behavior tests. Every changed test set needs a fresh
independent Review. Neither revision nor retry extends the total execution window.


A freshly approved compatibility revision can allocate up to two additional
compatibility diagnostics. The approval text displays the cumulative used count
and new cumulative limit; the revision chain still permits at most two such
revisions. Historical evaluations are immutable; narrow tool signatures can add
reclassification records alongside them. Supplemental preauthorization adds no
compatibility allowance. Preparation/environment limits and the original total
deadline do not increase. Restarting, changing package versions, or requesting
the same revision again grants no new allowance.
