# Changelog

## 1.7.3 — withdraw unqueued drafts (unpublished)

- Add `queue withdraw-draft <directory> <key> <digest> <reason>` and Planner intake
  `withdrawDraft`. Withdrawal archives the complete sealed proposal and records
  its time/reason without enqueueing, starting the service, or changing other tasks.
- Reject stale digests, already queued tasks, delegated drafts and conflicting
  history; serialize withdrawal against enqueue using the existing queue lock.
- Block old approvals and reviews after withdrawal, preserve exact evidence,
  retain version numbering and show withdrawn history in status.
- Cover CLI, installed Planner tools, restart/idempotency, concurrent enqueue,
  dirty/stale planning inputs, ownership guards and retained evidence.

## 1.7.2 — bounded planning previews and draft continuation (2026-12-11)

- Return session-bound, digest-checked paged resources for oversized preview and
  V10 preparation responses. Keep full diagnostics and contracts readable without
  truncating approval questions or changing execution authority.
- Reopen an existing draft with `reviewDraft`, recheck its sealed inputs and
  planning HEAD, and request fresh contract approval without creating a version.
  Queue status exposes unqueued draft identities for continuation.
- Raise the Planner ceiling from 48 to 80 steps and instruct it to avoid unchanged
  retries, unrelated discovery and historical notification acknowledgement.
  Prioritize contract review after proposal approval; no automatic enqueue.
- Cover oversized responses, exact Unicode pagination, changed evidence/session
  bindings, durable draft continuation and rejected stale approvals.

## 1.7.1 — isolated task workspaces (unpublished)

- Default new installations and omitted queue policy values to `isolatedWorktree`.
  Each task uses its own worktree and branch; explicit `inPlaceExclusive`
  configuration remains supported.
- Cover installation defaults and queue policy inheritance with regression tests.

## 1.7.0 — local doctor remediation (unpublished)

- Inspect the selected Gradle build when a convention plugin applies Android.
  Static discovery reports unconfirmed modules until configuration supplies evidence.
- Inspect the main build JVM once for a configuration profile. Static profiles
  skip the runtime probe. Gradle analysis shares the requested process budget.
- Bind the supported Gradle flags to configuration and graph invocations and
  look up graph evidence at the selected build root.
- Use the installed Android build root for Planner preparation, contract preview
  and worker profile rechecks in nested projects.

## 1.6.1 — local adaptation candidate (unpublished)

- Bind Gradle plugin artifacts up to 64 MiB while retaining the 16 MiB ordinary
  input limit. Reject oversized or changed plugin artifacts before profile reuse.

- Add static/configuration/graph project capability profiles, verified runtime
  and adapter observations, private input bindings, and exact graph diagnostics.
- Select build and JVM unit-test commands from observed tasks within an
  explicit project policy. Ambiguous variants block selection; V10 contracts
  seal profile, policy, command, and verification-plan digests.
- Add diagnostic profile preview/refresh/show/rollback and project policy
  preview/apply/rollback. Project opt-in permits automatic narrowing only;
  expanded permissions still need explicit review.
- Add reviewed per-file conflict acceptance for manual V3 installations,
  preserving backups and historical tasks in a cctest copy.
- Validate older and newer Android/JVM toolchains, included builds,
  multi-module variants, Robolectric, and strict exact-unit-test behavior in
  isolated local fixtures. Native trials for cctest and the modern sample passed
  in F51, the legacy sample passed in F62, and F57 recorded independent source
  review. The WordPress run in F23 used 1.6.0.

## 1.5.0 - 2026-10-23 (local, unpublished)

- Default new capability-based contracts to bounded verification scope V3 with
  exact test filters, task paths and concrete variants. Unknown coverage blocks
  for replanning instead of widening to consumers, modules or full suites.
- Preview verification from a fixed planning commit before proposal approval;
  seal the preview and configuration into the draft and recheck at enqueue.
- Make baseline tests optional and off by default. Source snapshots record no
  passing result; preserve existing definitions and collect real identities at
  RED. New tests remain tied to the approved behavior cases.
- Preserve incremental compiler outputs and enable build-cache reuse while
  requiring real focused Test execution. Clean is an explicit option, never an
  automatic retry; reject extra verification and cleanup tasks in the Gradle graph.
- Run RED/GREEN only for the approved targets. Keep independent Review, reuse
  valid evidence at the same HEAD, and defer additional regressions/builds to
  final verification on the fixed candidate commit. Reuse completed checkpoints
  only for that identical candidate and retry only failed parts.
- Preserve old approvals; require an explicit reviewed reason for new legacy
  verification contracts. Update planning/execution skills and current-version
  installation guidance without rewriting historical release evidence.

## 1.4.0 - 2026-10-21 (local, unpublished)

- Select contract, changed-test and caller regression tests for supported small
  Java/Kotlin method changes; conservatively fall back to module verification.
- Capture selected baselines and reject missing, skipped or failing old cases,
  including after the final scope widens to module tests.
- Reuse sealed GREEN checks during independent Review only at the exact same
  candidate and HEAD; integration after a commit executes verification again.
- Permit compiler build-cache reuse while forcing real Test execution.
- Keep prior approvals and build/lint/device requirements unchanged; expose
  selection and fallback reasons before approval and in acceptance evidence.

## 1.3.6 - 2026-10-18

- Restore interrupted local trials on SIGINT/SIGTERM; provide cleanup-only
  recovery after a killed driver without replaying its model or resetting budgets.
- Bind pending restoration to the original installation across batches and
  delegated retests, even after queue cleanup or a branch switch.
- Recheck installation snapshots, original branch/worktrees, package identity,
  doctor and host loading before accepting restoration or replaying VERIFIED.

## 1.3.5 - 2026-10-17

- Fix installation and upgrade transaction self-tests by copying the status helper
  into the isolated fixture alongside the worktree helper.
- Add an executable regression that runs all 46 shipped transaction checks, rather
  than relying only on lifecycle tests with mocked process output.
- Preserve managed-file integrity checks: switching Git branches does not switch
  the ignored local installation manifest or its backups.

## 1.3.4 - 2026-10-17

- Increase the shared candidate, delegated grant and run-scope task limit to five; retain one task per candidate and immutable existing scopes/deadlines.

- Match native OpenCode single-argument quoting against the original delegated request digest without changing whitespace or literal backslashes; reject extra arguments and noncanonical encodings. Add captured host fixtures and an opt-in real-CLI check that stops before model invocation.


- Bind every OpenCode model session to the execution directory with `--dir` and a matching `PWD`, including trials launched from an external evidence directory.

- Persist the directly spawned model process identity before the first process snapshot to handle fast exits without losing ownership proof.

- Add immutable local tarball installation identities and bounded trial execution
  with native delegated intake and mandatory original-installation restoration.
- Add durable model-call budgets and checkpoint-bound Coder continuation.
- Bound status summaries and provide digest-bound paging for full evidence.
- Preserve configuration permissions when changing queue policy and publish
  blocked-state diagnostics atomically with the state.
- Validate the rc.4 implementation through a complete WordPress task: baseline,
  RED/GREEN, independent review, affected Debug builds/tests and local integration.
  The 1.3.4 release promotes that implementation without runtime code changes.

## 1.3.3

- Carry forward the 1.3.1 functionality with updated package metadata and
  current-version installation and migration guidance. No runtime behavior
  changes are included in this release.

## 1.3.1

- Align Planner proposals with the generated V7 affected Debug template. New
  unscoped drafts with project capabilities require an explicit full-verification
  reason sealed into the draft and shown in approval text. Preserve old approvals.
- Show live Shell stages and elapsed time in queue CLI, list and task details,
  with the recorded queue state alongside. Bind observations to the current run
  and workspace; ignore stale, malformed and terminal runtime observations.
- Attach run IDs to executor and Shell state updates, including resumed runs.

## 1.3.0

- Check installation/configuration drift before planning and sealing; recheck exact
  drafts before enqueue and startup, preserving approval receipts on failed writes.
- Persist `WAITING_PRECONDITION` without starting Coder or Gradle; resume only under
  the original baseline authorization, with cancellation, pause and restart support.
- Share NUL-delimited Git path checks across queue and Shell, including rename sides
  and the exact staged/unstaged commit-prefix exception.
- Expose bounded readiness summaries and complete paginated evidence; report command
  failures even when subprocess output is empty.
- Capture process identities consistently with C locale and refuse unsafe recovery
  of ambiguous legacy localized ownership.


## 1.2.3 - 2026-10-11

- Select verification tasks from changed source sets and transitive consumers,
  with approved V7/V8 affected scope and Debug defaults instead of replaying the
  entire discovered task matrix. Preserve older sealed contract requirements.
- Separate focused tests, affected unit suites, assembly, lint and device
  checkpoints; retry transient dependency TLS interruptions only at the failed
  step, retaining candidate-bound evidence and independent Review.
- Resume sealed environment-blocked candidates through bounded existing recovery
  operations; allow approved abort maintenance while the queue is paused.

## 1.2.2 - 2026-10-10

- Bound interactive task status and operation-review responses to 16 KiB so
  large test inventories cannot hide the registered abort, recovery or acceptance
  question. Preserve the existing single-use, candidate-bound approval checks.
- Add digest-bound, read-only evidence chunks for full contracts, plans and
  verification records without exposing arbitrary filesystem reads.

## 1.2.1 - 2026-10-09

Fixes Android lazy test-output compatibility.

- Avoid resolving Android test output providers during project discovery, fixing
  upgrades on builds with mapped ASM test-class outputs.
- Collect test directory evidence immediately before each Test task executes,
  after producer tasks complete, while retaining skipped/NO-SOURCE validation.
- Add real Gradle regression coverage for mapped test outputs through discovery
  and baseline/RED/GREEN inventory collection.

## 1.2.0 - 2026-10-09

- Fix Gradle 6.7.1 init-script request handling and dynamic legacy Kotlin source
  discovery. Add independent legacy Android inventory and flavored Android/JVM
  isolated-queue integration fixtures.
- Reject RED from an incorrect or absent failure stack, require criterion
  evidence coverage, and support explicitly approved new-file regression
  supplements proven on the original baseline without replacing RED.
- Diagnose the wrapper's actual build JVM, bind inventory to runtime/plugin/test
  JVM records and environment inputs, and reject undeclared non-SDK local
  properties before isolated execution. See [compatibility and limits](docs/GRADLE-6.7.1.md).

## 1.1.0 - 2026-09-30

Source release; npm publication is pending.

- Add V4 focused-baseline test inventories with immutable baseline, RED and
  GREEN evidence. Preserve existing regression tests and reject incomplete,
  cached or mismatched test execution proof.

- Add explicit V8 isolated automatic local integration and planning-input
  snapshots. Refresh before execution only over completed queue integrations
  with unchanged declared inputs and execution configuration. Keep original
  approvals, old-contract behavior, serial commit recovery and no-push rules.

- Keep runtime stage-recovery checkpoints outside the approved draft digest so
  V7 candidates can proceed to acceptance and integration. Contract recovery
  policies and scheduling changes still require fresh approval.

- Support explicitly selected nested Android builds using the persisted Gradle
  capability snapshot. Install at the Git root and run verification, inventory
  and SDK lookup at the selected build root, including isolated worktrees.
  Preserve the selection through doctor/upgrade and protect nested build
  configuration without including sibling sources.

- Keep stage backoff ledgers unchanged while waiting, verify their previous hash
  before updates and seal the intended bytes. Reject edits during publication or
  checkpoint sealing instead of overwriting or adopting a modified retry budget.

- Recheck a transaction lock after querying its exited owner, and bind recovery
  to the observed owner/token so a released or replaced lock cannot spuriously
  block supervision or cause recovery of another lock generation. Publish locks
  from fully written owner records with an exclusive hard link, so a crash during
  creation cannot leave an anonymous lock. Existing unknown locks still fail closed.

- Share a versioned Android project capability snapshot across Gradle discovery,
  installation, doctor and Shell validation. Include custom source roots,
  manifests, non-Debug verification tasks and Android-reachable JVM libraries;
  retain every discovered unit-test and production build gate. Preserve legacy
  installations and reject unsafe source layouts.

- Add opt-in V7 deterministic RED/GREEN/Reviewer environment recovery with
  separate cumulative budgets, retained attempts, persisted jittered backoff,
  input/evidence checks and fail-closed ambiguous outcomes. Keep model calls,
  implementation fixes, Review corrections and old contract authority separate.

- Add explicitly approved V6 Worker deadlines with a detached supervisor,
  persistent run/stage limits and TERM grace, per-process ownership checks,
  audited TERM/KILL, scheduler/supervisor reattachment and exit confirmation.
  Preserve stopped candidates and interrupted commit transactions; isolate
  shared Gradle daemons and keep old contracts' authority unchanged.

- Add opt-in task-contract V5 baseline recovery with immutable full-test and
  discovery checkpoints, retained attempts, queue-sealed input/evidence hashes,
  classified failures, separate bounded automatic/manual budgets and durable
  backoff. Keep V4 approval and evidence semantics unchanged. Capture happens
  before model invocation; ambiguous crashes and changed inputs fail closed.
  The elapsed window limits new attempts, not termination of hung processes.

- Fix queue Reviewer recovery to use the Shell entry's one-argument protocol
  while retaining queue approval validation and sealed-candidate checks.
- Execute all configured Review correction cycles, including explicit budget
  exhaustion, instead of stopping at a fixed eight transitions.
- Keep agent exit failures task-local; sealed isolated failures no longer
  suspend unrelated work. Shared ownership/lease faults remain blocking.
- Allow absent optional lint/device capabilities without fabricating tasks;
  reject policies/contracts that require an unavailable capability. Generate
  AGENTS guidance from the configured test matrix instead of a Debug alias.

## 1.0.5 - 2026-09-17

- Add schema V3 verification cases that distinguish preserved behavior,
  changed behavior and bounded observations before implementation.
- Capture fresh per-test Gradle results and reject RED evidence when a declared
  case is missing, skipped, fails for the wrong reason, or an undeclared case
  executes. Preserve failed preparation attempts without creating `red.json`.
- Bind valid RED evidence to the approved contract, execution baseline, test
  diff and case manifest, and recheck those bindings in quality and acceptance
  gates. Legacy V1/V2 contracts keep their existing RED flow.

## 1.0.4 - 2026-09-17

- Resume the queue atomically when a newly approved contract is enqueued, then
  start or wake its background service. Existing tasks retain their scheduling
  order, deadlines, dependencies and single-executor constraints.
- Keep failed and duplicate enqueue requests from clearing a pause, and
  preserve execution faults until explicitly resolved.


## 1.0.3 - 2026-09-16

- Make task drafts that omit `commitPolicy` inherit the repository's configured
  default, while configurations that genuinely lack the field retain the
  legacy `humanApproval` fallback.
- Keep an explicit per-task commit policy authoritative and seal the effective
  policy into the existing approval digest and authorization record.


## 1.0.2 - 2026-09-15

- Accept queue-owned OpenCode shell commands that remain descendants of the
  active Worker even when the tool runtime creates a separate process group.
- Keep run-id, queue-key and Worker ancestry checks so unrelated processes
  cannot claim a queued task by copying its public run identifier.


## 1.0.1 - 2026-09-15

- Keep planning snapshots small in large repositories by returning only the
  stable branch and commit metadata from the initial snapshot call.
- Add bounded, cursor-based path discovery and exact UTF-8 file chunk reads at
  the fixed planning commit, while retaining the legacy small-file read action.
- Teach the Planner to follow list and content cursors so large WordPress
  repositories no longer truncate the planning snapshot before task intake.


## 1.0.0 - 2026-09-14

- Add durable contract intake and a detached per-repository queue executor.
  New approvals return immediately and do not touch the active coding diff.
- Default to fixed-directory execution with final human acceptance. Explicit
  contract approval can seal automatic local commit/integration; isolated
  worktrees retain human acceptance and continue independent queued work.
- Bind Planner mutations to one-use receipts from actual question selections.
- Serialize deadlines, dependencies, priority, capacity, recovery and integration;
  retain workspace ownership until safe completion or approved archival.
- Require fresh full Gradle Test execution, build and independent Review, while
  preserving compilation caches and avoiding clean between contracts.
- Recover durable local commit transactions without duplicate visible commits.
  Keep no-push enforcement on automatic, human, failure and recovery paths.
- Ship schema V6, queue CLI/tools, upgraded Planner instructions and operator docs.


## 0.10.0 - 2026-09-11

- Add automation configuration schema v5 with
  `commitMessagePrefixMode`, defaulting to `required`.
- Create and preserve the human-maintained
  `automation/automation-commit-prefix` sidecar during init and upgrade without
  adding it to the managed installation manifest.
- Block new orchestrated tasks until the required prefix file contains exactly
  one valid non-comment line, while keeping init, upgrade, doctor, and shadow
  verification usable with the initial comments-only template.
- Prefix both accepted task commits and abort recovery commits automatically,
  read the latest value from the source worktree, and show the resulting message
  in the human acceptance card without prompting on each commit.
- Exclude the prefix sidecar from task scope, evidence, cleanliness, automated
  staging, and plugin-created commits, including isolated-worktree execution.

## 0.9.0 - 2026-09-09

- Make Gradle's evaluated project model authoritative for Android module
  discovery, including modules added by dynamic settings logic, custom project
  directories, and company convention plugins.
- Discover module metadata and registered verification task names in one
  bounded `help --no-configuration-cache` invocation without materializing the
  large `tasks --all` report.
- Generate `androidProject.modules`, production/test paths, protected build
  files, and all Gradle verification task lists from the same runtime snapshot,
  preventing real tasks such as `:component_me:testDebugUnitTest` from being
  dropped by a partial static module set.
- Add `upgrade --refresh-gradle-discovery` to transactionally rebuild derived
  module/task configuration for older or current installations while
  preserving the prior task policy when the flag is omitted.
- Seal refreshed discovery inputs into upgrade consistency checks and add
  regression coverage for dynamic convention-plugin projects with more than
  30 Android modules.

## 0.8.1 - 2026-09-07

- Allow `upgrade` to proceed when the active manifest, managed files, or
  original backups have Unix-mode drift, while retaining regular-file,
  symlink, existence, SHA-256, size, stale-plan, and transactional checks.
- Preserve the current user-owned content outside the single valid
  Orchestrator block in `AGENTS.md`, replace only that managed block, and carry
  the preserved content into the new uninstall backup lineage. If the markers
  were removed, retain the whole current file before appending the new block.
- Add regression coverage for permission drift, changed and malformed AGENTS
  files, successful upgrades, and exact rollback of pre-upgrade bytes/modes.

## 0.8.0 - 2026-09-07

- Bundle curated, namespaced derivatives of the five Superpowers v6.2.0
  workflow skills used by Orchestrator, together with only their required
  references/scripts and the upstream MIT license and provenance.
- Register the bundled skill directory through the certified OpenCode `config`
  hook, while failing clearly if a packaged skill entry point is missing.
- Remove the external GitHub-backed Superpowers plugin from new installations,
  Agent permissions, preflight checks, and automation configuration.
- Advance automation configuration to schema v4 and new task contracts to
  schema v2 with `allowedWorkflowSkills`; retain validation for sealed legacy
  v1 task contracts during an in-place upgrade.
- Reconstruct upgrades from the verified pre-install OpenCode configuration so
  the old exact Orchestrator-managed Superpowers reference is removed while a
  pre-existing user-owned reference remains untouched.
- Add bundled-inventory, package-tarball, upgrade-ownership, and real offline
  OpenCode skill-discovery coverage, and exclude the former brainstorming
  localhost/browser companion from the package.

## 0.7.0 - 2026-09-03

- Make unit-test and Android lint gates explicit, repository-configured
  policies. `unitTestsEnabled` defaults to `true`, `lintEnabled` defaults to
  `false`, and both are changed only in `automation/config.json`.
- Preserve supported verification-policy edits across upgrades and accept them
  in doctor checks while keeping every other generated configuration field
  protected by manifest integrity.
- Skip baseline/focused/full unit-test gates or `lintTasks` when their policy is
  disabled, while retaining RED evidence and discovered task lists.
- Raise direct managed long-running automation commands through the certified
  `tool.execute.before` hook to a 30-minute (`1800000` ms) default timeout,
  while preserving any higher caller timeout and leaving unrelated commands
  untouched.
- Add the bounded `longCommandTimeoutMs` configuration (`120000` through
  `7200000` ms), expose it through `init` and `upgrade` as
  `--long-command-timeout-ms`, and preserve an installed value during upgrade.
- Add `/resume-task` and `resume-task.sh` for one explicitly approved recovery
  when baseline capture was interrupted before `baseline.json` existed. The
  script proves both refs, HEAD, lease, transition history, sealed planning
  hashes, zero product changes, and absent downstream evidence before routing
  `BLOCKED -> PENDING` through the normal claim flow.
- Expand the managed inventory from 45 to 47 files, the executable Shell
  inventory from 28 to 29 scripts, and the transaction suite from 42 to 44
  cases.

## 0.6.0 - 2026-09-01

- Disable Gradle Configuration Cache only for the temporary `help` invocation
  used to enumerate registered Android verification tasks. This guarantees the
  discovery init script and its `projectsEvaluated` callback run even when the
  target repository enables `org.gradle.configuration-cache=true`.
- Add regression coverage for the exact discovery arguments and repeated task
  discovery, preventing a cache hit from being misreported as five missing
  verification-task groups.

## 0.5.0 - 2026-08-31

- Make `init` discover registered Android debug verification tasks through one
  temporary read-only Gradle init script, including flavor-specific unit and
  connected-device tasks, while retaining the JSON matrix only as an explicit
  override.
- Prefer the application/module-named flavor for the focused-test placeholder,
  retain every discovered debug flavor in full verification, and fail before
  installation writes when Gradle discovery is incomplete.
- Treat both Groovy/Kotlin `apply false` and `.apply(false)` plugin aliases as
  declarations rather than applied Android plugins, eliminating false root
  module ambiguity in convention-heavy builds.
- Make `init` create a safe comment-only `.automation-worktree-allowlist` when
  missing, preserve existing regular files, exclude the human-owned file from
  managed-resource hashes, and remove a newly created file if installation
  verification rolls back.

## 0.4.0 - 2026-08-29

- Add the human-maintained `.automation-worktree-allowlist` for exact local
  file paths that must not block orchestration. Approved tasks snapshot the
  validated list and exclude those changes consistently from scope, hashes,
  evidence, archival, and deterministic commits, including when the local
  entries were already staged.
- Reject patterns, directories, duplicates, unsafe paths, symlinks, oversized
  control files, and protected orchestration, Gradle, Git, or planning paths;
  treat renames as separate source and destination paths; expand the audited
  Shell transaction suite from 38 to 42 cases.

## 0.3.0 - 2026-08-28

- Add `all` and `primary` module scopes and make all-module task contracts the
  default for new installations. Multi-application projects no longer require
  a primary selection; upgrades from configurations without the scope field
  remain in `primary` mode unless explicitly widened.
- Add configurable Gradle verification task matrices to `init` and `upgrade`,
  and bind focused-test contract entries to both an allowed Gradle task and a
  test filter.
- Harden task-contract validation, source-scope enforcement, RED evidence,
  verification output, and integration checks while preserving protected
  Gradle and orchestration files.
- Retry OpenCode configuration discovery only for its known transient SQLite
  checkpoint failure.
- Expand multi-module, lifecycle, CLI, schema, migration, and compatibility
  coverage to 124 Node tests and the audited 38-case Shell suite.

## 0.2.0 - 2026-08-26

- Add the complete MIT license, packaged third-party notices, public repository
  metadata, draft release notes, and a fail-closed `0.2.0` authorization record.
- Keep the package root plugin-only for OpenCode's loader and expose lifecycle
  and diagnostic APIs from the explicit `./api` subpath.
- Keep shadow-run diagnostics on stderr so stdout remains one strict JSON
  document for installer verification and automation consumers.
- Restrict the plugin implementation to OpenCode APIs shared by `1.14.22` and
  `1.15.13`.
- Add certified OpenCode version detection and a functional `doctor` command.
- Add Git, Android module, Gradle DSL, custom module directory, version catalog,
  and Gradle Wrapper discovery.
- Add Kotlin DSL, Groovy DSL, compatibility, and doctor tests.
- Migrate the audited V3 agents, commands, and scheduled-quality skills as
  project-independent installation templates.
- Migrate all 28 audited V3 automation Shell files while preserving their
  executable modes and nested test-runner path.
- Migrate the remaining V3 configuration, Schemas, task example, and plan guide,
  and add a bounded AGENTS managed-block template.
- Add a safe, idempotent OpenCode JSON/JSONC configuration merge planner that
  retains comments, formatting, existing fields, plugin order, and options.
- Pin the installed Superpowers and orchestrator references, and reject
  ambiguous files, symbolic links, malformed configuration, duplicates, and
  managed-plugin version conflicts.
- Add a read-only adaptive template planner that derives the project name,
  modules, namespaces/application IDs, protected Gradle files, source-set
  paths, and focused-test placeholder without writing the target repository.
- Make agent permissions and deterministic scope gates work with detected
  Android module directories, including custom `projectDir` mappings.
- Remove the legacy Scheduler dependency, project-specific identifiers, and
  local absolute paths from all shipped templates.
- Treat absent legacy Scheduler tools as disabled during OpenCode discovery
  while retaining explicit deny rules and rejecting any enabled tool.
- Add the installation transaction foundation with verified pre-install
  backups, a portable versioned manifest Schema, per-file SHA-256/size/mode and
  recovery metadata, fail-closed plan validation, integrity reporting,
  installed-state completion, and guarded prepared-state rollback.
- Add read-only, structured managed-file conflict reporting and make
  installation planning reject differing `copy`/`generate` content and all
  requested changes to existing file modes before writing control state.
- Implement `init` with the complete 45-file project resource plan, adaptive
  Kotlin/Groovy output, lossless OpenCode JSON/JSONC and bounded AGENTS merges,
  executable-mode preservation, and unchanged-installation idempotence.
- Add pre-write OpenCode, Android, Gradle Wrapper, toolchain, Java, and SDK
  gates, then require the 38 automation tests and a mutation-free shadow run
  before completing the manifest; verification failures roll back originals.
- Complete the read-only installed-state `doctor` with command and SDK
  discovery, exact manifest/package inventory validation, packaged-template
  authentication, separate managed-content and permission checks, backup
  integrity, semantic configuration checks, JSON output, and failure exit
  codes.
- Implement `upgrade` with semantic-version and same-version guards, immutable
  managed-file and original-backup checks, reconstruction of merged files from
  first-install originals, immediate recovery snapshots, preserved recovery
  lineage, obsolete-resource restoration, transactional manifest replacement,
  upgrade history, idempotence, and automatic whole-version rollback when the
  automation or shadow verification fails.
- Implement `uninstall` with read-only planning, exact content/size/mode guards,
  verified restoration of first-install originals, removal of unchanged
  plugin-created files, retention and reporting of user drift, cross-transaction
  markers, recovery/history evidence, JSON output, and automatic pre-commit
  rollback.
- Add project-bounded `android_orchestrator_status` and
  `android_orchestrator_doctor` custom tools with strict task IDs, authenticated
  fixed-script execution, bounded and validated JSON output, default-deny agent
  permissions, and preflight discovery checks.
- Add packaged migration, troubleshooting, and security guides; expand the
  README with fixed-version prerequisites, a post-release quick start, the
  exact 45-resource installation inventory, workflow entry points, and links to
  operational recovery guidance.

## 0.1.0 - 2026-08-20

- Publish the initial TypeScript/npm scaffold. The lifecycle commands and V3
  installation templates were not implemented in this release.

## 1.6.0-rc.1 — local validation candidate (unpublished)

- Add explicit V9 compatible/allowlist build modes; new defaults are compatible,
  while old contracts retain strict behavior and test boundaries remain enforced.
- Add bounded graph analysis/cache, explicit project policy application and exact
  generated-file deletion closures with unknown-action diagnostics.
- Add inherited-test preflight, finite classified compatibility recovery, sealed
  contract revisions and preserved original test/budget/deadline evidence.
- Fix isolated task archival to read the sealed contract from its task worktree.

- Restore exact sealed host-probe dependencies before final read-only acceptance; preserve unknown edits. Avoid workspace disk traversal while an active executor can remove that workspace.

## 1.6.0 — validated local integration (unpublished)

- Normalize the validated 1.6.0-rc.2 runtime to the local main version. Frozen candidate artifacts and their verification identities remain unchanged. No remote push or npm publication is included.
