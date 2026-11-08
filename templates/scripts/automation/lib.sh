#!/usr/bin/env bash

# Shared helpers for the scheduled coding quality gate. This file is sourced by
# command scripts; it intentionally does not enable set -e for its callers.

AUTOMATION_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ -n "${AUTOMATION_PROJECT_ROOT:-}" ]]; then
    if [[ "${AUTOMATION_TEST_MODE:-0}" != "1" ]]; then
        printf 'ERROR: AUTOMATION_PROJECT_ROOT is reserved for the test suite.\n' >&2
        return 1 2>/dev/null || exit 1
    fi
    AUTOMATION_ROOT="$(cd "$AUTOMATION_PROJECT_ROOT" && pwd)"
else
    AUTOMATION_ROOT="$(git -C "$AUTOMATION_SCRIPT_DIR" rev-parse --show-toplevel 2>/dev/null)" || {
        printf 'ERROR: scripts must run inside a Git worktree.\n' >&2
        return 1 2>/dev/null || exit 1
    }
fi

AUTOMATION_DIR="$AUTOMATION_ROOT/automation"
AUTOMATION_CONFIG="$AUTOMATION_DIR/config.json"
AUTOMATION_TASKS_DIR="$AUTOMATION_DIR/tasks"

automation_git_common_dir="$(git -C "$AUTOMATION_ROOT" rev-parse --git-common-dir 2>/dev/null)" || {
    printf 'ERROR: unable to resolve Git common directory.\n' >&2
    return 1 2>/dev/null || exit 1
}
if [[ "$automation_git_common_dir" != /* ]]; then
    automation_git_common_dir="$AUTOMATION_ROOT/$automation_git_common_dir"
fi
AUTOMATION_GIT_COMMON_DIR="$(cd "$automation_git_common_dir" && pwd)"
unset automation_git_common_dir

if [[ -n "${AUTOMATION_RUNTIME_ROOT:-}" ]]; then
    if [[ "${AUTOMATION_TEST_MODE:-0}" != "1" ]]; then
        printf 'ERROR: AUTOMATION_RUNTIME_ROOT is reserved for the test suite.\n' >&2
        return 1 2>/dev/null || exit 1
    fi
elif [[ "${AUTOMATION_TEST_MODE:-0}" == "1" ]]; then
    AUTOMATION_RUNTIME_ROOT="$AUTOMATION_DIR"
else
    AUTOMATION_RUNTIME_ROOT="$AUTOMATION_GIT_COMMON_DIR/automation-runtime"
fi

AUTOMATION_STATE_DIR="$AUTOMATION_RUNTIME_ROOT/state"
AUTOMATION_EVIDENCE_DIR="$AUTOMATION_RUNTIME_ROOT/evidence"
AUTOMATION_LOCKS_DIR="$AUTOMATION_RUNTIME_ROOT/locks"
AUTOMATION_WORKSPACES_DIR="$AUTOMATION_RUNTIME_ROOT/workspaces"
AUTOMATION_WORKTREE_ALLOWLIST_RELATIVE_PATH=".automation-worktree-allowlist"
AUTOMATION_WORKTREE_ALLOWLIST_MAX_BYTES=65536
AUTOMATION_WORKTREE_ALLOWLIST_MAX_ENTRIES=256
AUTOMATION_COMMIT_MESSAGE_PREFIX_RELATIVE_PATH="automation/automation-commit-prefix"
AUTOMATION_COMMIT_MESSAGE_PREFIX_FILE_MAX_BYTES=4096
AUTOMATION_COMMIT_MESSAGE_PREFIX_MAX_BYTES=256

automation_info() {
    printf '[automation] %s\n' "$*"
}

automation_warn() {
    printf '[automation] WARN: %s\n' "$*" >&2
}

automation_die() {
    printf '[automation] ERROR: %s\n' "$*" >&2
    return 1
}

automation_now() {
    date -u '+%Y-%m-%dT%H:%M:%SZ'
}

automation_require_command() {
    command -v "$1" >/dev/null 2>&1 || automation_die "required command is missing: $1"
}

automation_resolve_opencode_config() {
    local output_file="$1"
    local error_file="$2"
    local checkpoint_error="Failed to run the query 'PRAGMA wal_checkpoint(PASSIVE)'"

    if opencode debug config > "$output_file" 2> "$error_file"; then
        return 0
    fi
    if ! rg -F "$checkpoint_error" "$error_file" >/dev/null; then
        return 1
    fi

    automation_warn "OpenCode database checkpoint failed once; retrying resolved config discovery"
    sleep 1
    opencode debug config > "$output_file" 2> "$error_file"
}

automation_require_layout() {
    [[ -f "$AUTOMATION_CONFIG" ]] || automation_die "missing $AUTOMATION_CONFIG"
    [[ -d "$AUTOMATION_TASKS_DIR" ]] || automation_die "missing $AUTOMATION_TASKS_DIR"
}

automation_validate_config() {
    automation_require_layout
    jq -e '
        def repository_path:
            type == "string" and
            length > 0 and
            (startswith("/") | not) and
            (test("^[A-Za-z]:[/\\\\]") | not) and
            (test("(^|/)\\.\\.(/|$)") | not);
        def gradle_task:
            type == "string" and
            test("^(?:[A-Za-z][A-Za-z0-9_.-]*|(?::[A-Za-z0-9_.-]+)+)$");
        def optional_gradle_task_list:
            type == "array" and
            length == (unique | length) and
            all(.[]; gradle_task);
        def gradle_task_list:
            optional_gradle_task_list and length > 0;
        (.schemaVersion == 5 or .schemaVersion == 6) and
        ((.commitPolicy // "humanApproval") == "humanApproval" or .commitPolicy == "autoCommit") and
        (.enabled | type == "boolean") and
        (.mode == "shadow" or .mode == "orchestrated") and
        (.workspaceStrategy == "inPlaceExclusive" or .workspaceStrategy == "isolatedWorktree") and
        .originalBranchDriftPolicy == "block" and
        (.worktreeBase | type == "string") and
        (.maxFixLoops | type == "number" and . >= 0 and . <= 1 and floor == .) and
        (.maxReviewCycles | type == "number" and . >= 0 and . <= 2 and floor == .) and
        (.maxReviewerRestarts | type == "number" and . >= 0 and . <= 3 and floor == .) and
        (.unitTestsEnabled | type == "boolean") and
        (.lintEnabled | type == "boolean") and
        (.commitMessagePrefixMode == "required" or .commitMessagePrefixMode == "disabled") and
        (.longCommandTimeoutMs | type == "number" and . >= 120000 and . <= 7200000 and floor == .) and
        (.autoCleanupWorktrees | type == "boolean") and
        .pushAfterAcceptance == false and
        (.approvalPhrases.proposal | type == "string" and length >= 4) and
        (.approvalPhrases.contract | type == "string" and length >= 4) and
        (.approvalPhrases.acceptance | type == "string" and length >= 4) and
        (.approvalPhrases.abort | type == "string" and length >= 4) and
        (.approvalPhrases.resume | type == "string" and length >= 4) and
        (.requiredSkills | type == "array" and length >= 6) and
        (.gradleVerification as $verification |
            ($verification | type == "object") and
            ($verification | keys == [
                "assembleTasks",
                "deviceTestTasks",
                "focusedTestTasks",
                "fullUnitTestTasks",
                "lintTasks"
            ]) and
            ($verification.fullUnitTestTasks | gradle_task_list) and
            ($verification.focusedTestTasks | gradle_task_list) and
            ($verification.assembleTasks | gradle_task_list) and
            ($verification.lintTasks | optional_gradle_task_list) and
            ($verification.deviceTestTasks | optional_gradle_task_list)) and
        ((.lintEnabled | not) or (.gradleVerification.lintTasks | length > 0)) and
        (.androidProject as $project |
            ($project | type == "object") and
            ($project.name | type == "string" and length > 0) and
            ($project.gradleDsl == "kotlin" or $project.gradleDsl == "groovy" or $project.gradleDsl == "mixed") and
            ($project.settingsFile | repository_path) and
            ((($project | has("moduleScope")) | not) or $project.moduleScope == "all" or $project.moduleScope == "primary") and
            ($project.primaryModule | type == "string" and test("^:(?:[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)*)?$")) and
            ($project.modules | type == "array" and length > 0 and all(.[];
                (.gradlePath | type == "string" and test("^:(?:[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)*)?$")) and
                (.directory | repository_path) and
                (.buildFile | repository_path) and
                (.dsl == "kotlin" or .dsl == "groovy") and
                (.type == "application" or .type == "library" or .type == "dynamic-feature" or .type == "test" or .type == "asset-pack" or ($project.capabilities.version == 1 and .type == "jvm-library")) and
                (.namespace == null or (.namespace | type == "string" and length > 0)) and
                (.applicationId == null or (.applicationId | type == "string" and length > 0)))) and
            any($project.modules[]; .gradlePath == $project.primaryModule) and
            ($project.productionPaths | type == "array" and length > 0 and all(.[];
                repository_path and ($project.capabilities.version == 1 or test("(^|/)src/main/\\*\\*$")))) and
            ($project.testPaths | type == "array" and length > 0 and all(.[];
                repository_path and ($project.capabilities.version == 1 or test("(^|/)src/(?:test|androidTest)/\\*\\*$"))))) and
        (.protectedPaths | type == "array" and length > 0 and all(.[]; repository_path))
    ' "$AUTOMATION_CONFIG" >/dev/null || automation_die "automation/config.json is invalid"
    if jq -e '.androidProject | has("capabilities")' "$AUTOMATION_CONFIG" >/dev/null; then
        node "$AUTOMATION_ROOT/automation/verification/project.cjs" "$AUTOMATION_CONFIG" "$AUTOMATION_ROOT" || automation_die "Android capability snapshot is invalid"
    fi
}

automation_require_orchestrated() {
    automation_validate_config
    [[ "$(automation_config_value '.enabled')" == "true" ]] || automation_die "automation is disabled"
    [[ "$(automation_config_value '.mode')" == "orchestrated" ]] || automation_die "automation mode is not orchestrated"
}

automation_ensure_runtime_layout() {
    mkdir -p \
        "$AUTOMATION_STATE_DIR" \
        "$AUTOMATION_EVIDENCE_DIR" \
        "$AUTOMATION_LOCKS_DIR" \
        "$AUTOMATION_WORKSPACES_DIR"
}

automation_validate_task_id() {
    local task_id="${1:-}"
    [[ "$task_id" =~ ^TASK-[A-Z0-9-]+$ ]] || automation_die "invalid task ID: ${task_id:-<empty>}"
}

automation_contract_path() {
    local task_id="$1"
    printf '%s/%s.json\n' "$AUTOMATION_TASKS_DIR" "$task_id"
}

automation_contract_relative_path() {
    local task_id="$1"
    printf 'automation/tasks/%s.json\n' "$task_id"
}

automation_state_path() {
    local task_id="$1"
    printf '%s/%s.json\n' "$AUTOMATION_STATE_DIR" "$task_id"
}

automation_evidence_path() {
    local task_id="$1"
    printf '%s/%s\n' "$AUTOMATION_EVIDENCE_DIR" "$task_id"
}

automation_workspace_path() {
    local task_id="$1"
    printf '%s/%s.json\n' "$AUTOMATION_WORKSPACES_DIR" "$task_id"
}

automation_process_descends_from() {
    local current_pid="$1"
    local ancestor_pid="$2"
    local parent_pid=""
    local depth=0

    [[ "$current_pid" =~ ^[0-9]+$ && "$ancestor_pid" =~ ^[0-9]+$ ]] || return 1
    while (( depth < 128 )); do
        [[ "$current_pid" == "$ancestor_pid" ]] && return 0
        parent_pid="$(ps -o ppid= -p "$current_pid" 2>/dev/null | tr -d '[:space:]')"
        [[ "$parent_pid" =~ ^[0-9]+$ ]] || return 1
        (( parent_pid > 1 )) || return 1
        [[ "$parent_pid" != "$current_pid" ]] || return 1
        current_pid="$parent_pid"
        depth=$((depth + 1))
    done
    return 1
}

automation_require_queue_execution() {
    local task_id="$1"
    local workspace_file queue_key group worker_pid
    workspace_file="$(automation_workspace_path "$task_id")"
    [[ -f "$workspace_file" ]] || return 0
    queue_key="$(jq -r '.queueKey // empty' "$workspace_file")"
    [[ -n "$queue_key" ]] || return 0
    [[ -n "${AUTOMATION_QUEUE_RUN_ID:-}" ]] || {
        automation_die "queued tasks must use the repository queue for execution, integration and recovery"
        return 1
    }
    if ! worker_pid="$(jq -er --arg key "$queue_key" --arg run "$AUTOMATION_QUEUE_RUN_ID" \
        'select(.active.key == $key and .active.id == $run and (.active.supervision == null or .active.supervision.state == "RUNNING")) | .active.worker.pid' \
        "$AUTOMATION_RUNTIME_ROOT/inbox/queue.json")"; then
        automation_die "current process does not own this task queue execution"
        return 1
    fi
    [[ "$worker_pid" =~ ^[0-9]+$ ]] || {
        automation_die "current process does not own this task queue execution"
        return 1
    }
    group="$(ps -o pgid= -p "$$" | tr -d ' ')"
    if [[ "$group" != "$worker_pid" ]] && ! automation_process_descends_from "$$" "$worker_pid"; then
        automation_die "current process does not own this task queue execution"
        return 1
    fi
}

automation_recheck_project_profile() {
    local task_id="$1"
    local source_root
    [[ -n "${AUTOMATION_WORKER_TOKEN:-}" ]] || return 0
    [[ -n "${OPENCODE_ANDROID_ORCHESTRATOR_QUEUE_CLI:-}" ]] || {
        automation_die "trusted profile bridge is missing"
        return 1
    }
    source_root="$(jq -er '.sourceRoot' "$(automation_workspace_path "$task_id")")" || return 1
    node "$OPENCODE_ANDROID_ORCHESTRATOR_QUEUE_CLI" _profile-recheck "$source_root" >/dev/null
}

automation_workspace_strategy() {
    local workspace_file="$1"
    jq -er '.workspaceStrategy // "isolatedWorktree"' "$workspace_file"
}

automation_workspace_task_root() {
    local workspace_file="$1"
    jq -er '.taskRoot // .taskWorktree' "$workspace_file"
}

automation_origin_path() {
    local task_id="$1"
    printf '%s/origin.json\n' "$(automation_evidence_path "$task_id")"
}

automation_approvals_path() {
    local task_id="$1"
    printf '%s/approvals.jsonl\n' "$(automation_evidence_path "$task_id")"
}

automation_read_state() {
    local task_id="$1"
    local state_file
    state_file="$(automation_state_path "$task_id")"
    [[ -f "$state_file" ]] || automation_die "state does not exist for $task_id"
    jq -er '.state' "$state_file"
}

automation_config_value() {
    local query="$1"
    jq -r "$query" "$AUTOMATION_CONFIG"
}

automation_read_commit_message_prefix_at() {
    local root="$1"
    local config_file="$root/automation/config.json"
    local prefix_file="$root/$AUTOMATION_COMMIT_MESSAGE_PREFIX_RELATIVE_PATH"
    local mode byte_count line prefix prefix_bytes
    local active_count=0

    if [[ -L "$config_file" || ! -f "$config_file" ]]; then
        automation_die "missing or unsafe automation configuration: $config_file"
        return 1
    fi
    mode="$(jq -er '.commitMessagePrefixMode' "$config_file")" || {
        automation_die "commitMessagePrefixMode is missing from $config_file"
        return 1
    }
    case "$mode" in
        disabled) return 0 ;;
        required) ;;
        *)
            automation_die "unsupported commitMessagePrefixMode: $mode"
            return 1
            ;;
    esac

    if [[ ! -e "$prefix_file" && ! -L "$prefix_file" ]]; then
        automation_die "commit-message prefix is required; fill $prefix_file before starting a task"
        return 1
    fi
    if [[ -L "$prefix_file" || ! -f "$prefix_file" ]]; then
        automation_die "commit-message prefix must be a regular file, not a symlink: $prefix_file"
        return 1
    fi
    byte_count="$(wc -c < "$prefix_file" | tr -d '[:space:]')"
    if [[ ! "$byte_count" =~ ^[0-9]+$ ]] || \
       [[ "$byte_count" -gt "$AUTOMATION_COMMIT_MESSAGE_PREFIX_FILE_MAX_BYTES" ]]; then
        automation_die "commit-message prefix file exceeds $AUTOMATION_COMMIT_MESSAGE_PREFIX_FILE_MAX_BYTES bytes: $prefix_file"
        return 1
    fi

    while IFS= read -r line || [[ -n "$line" ]]; do
        line="${line%$'\r'}"
        [[ -z "$line" || "$line" =~ ^[[:space:]]*$ || "$line" =~ ^[[:space:]]*# ]] && continue
        active_count=$((active_count + 1))
        if [[ "$active_count" -gt 1 ]]; then
            automation_die "commit-message prefix must contain exactly one non-comment line: $prefix_file"
            return 1
        fi
        if [[ "$line" == [[:space:]]* || "$line" == *[[:space:]] ]]; then
            automation_die "commit-message prefix must not have leading or trailing whitespace"
            return 1
        fi
        case "$line" in
            *[[:cntrl:]]*)
                automation_die "commit-message prefix must not contain control characters"
                return 1
                ;;
        esac
        prefix="$line"
    done < "$prefix_file"

    if [[ "$active_count" -eq 0 ]]; then
        automation_die "commit-message prefix is not configured; fill $prefix_file before starting a task"
        return 1
    fi
    prefix_bytes="$(printf '%s' "$prefix" | wc -c | tr -d '[:space:]')"
    if [[ ! "$prefix_bytes" =~ ^[0-9]+$ ]] || \
       [[ "$prefix_bytes" -gt "$AUTOMATION_COMMIT_MESSAGE_PREFIX_MAX_BYTES" ]]; then
        automation_die "commit-message prefix exceeds $AUTOMATION_COMMIT_MESSAGE_PREFIX_MAX_BYTES UTF-8 bytes"
        return 1
    fi
    printf '%s\n' "$prefix"
}

automation_commit_message_at() {
    local root="$1"
    local base_message="$2"
    local prefix

    prefix="$(automation_read_commit_message_prefix_at "$root")" || return 1
    if [[ -n "$prefix" ]]; then
        printf '%s %s\n' "$prefix" "$base_message"
    else
        printf '%s\n' "$base_message"
    fi
}

automation_validate_gradle_task() {
    local task="${1:-}"
    local safe_task_pattern='^([A-Za-z][A-Za-z0-9_.-]*|(:[A-Za-z0-9_.-]+)+)$'
    [[ "$task" =~ $safe_task_pattern ]] || automation_die "unsafe Gradle task: ${task:-<empty>}"
}

automation_validate_test_filter() {
    local filter="${1:-}"
    local safe_filter_pattern='^[A-Za-z0-9_.#$*-]+$'
    [[ "$filter" =~ $safe_filter_pattern ]] || automation_die "unsafe test filter: ${filter:-<empty>}"
}

automation_validate_gradle_group() {
    local group="${1:-}"
    case "$group" in
        fullUnitTestTasks|focusedTestTasks|assembleTasks|lintTasks|deviceTestTasks) ;;
        *)
            automation_die "unknown Gradle verification group: ${group:-<empty>}"
            return 1
            ;;
    esac
}

automation_gradle_group_command_json() {
    local group="$1"
    automation_validate_gradle_group "$group" || return 1
    automation_validate_config || return 1
    jq -ce \
        --arg group "$group" \
        --arg supervised "${AUTOMATION_WORKER_TOKEN:+yes}" \
        '["./gradlew"] + .gradleVerification[$group] + (if $supervised == "yes" then ["--no-daemon"] else [] end)'  \
        "$AUTOMATION_CONFIG"
}

# Keep Git/scope/evidence operations at the repository root. Only Gradle changes
# cwd, resolving the persisted relative build selection in the current worktree.
automation_gradle_build_root() {
    local root="${1:-$AUTOMATION_ROOT}"
    if jq -e '.androidProject.capabilities != null' "$AUTOMATION_CONFIG" >/dev/null; then
        node "$AUTOMATION_ROOT/automation/verification/project.cjs" "$AUTOMATION_CONFIG" "$root" --build-root
    else
        printf '%s\n' "$root"
    fi
}

automation_run_gradle_group() {
    local group="$1"
    local root="${2:-$AUTOMATION_ROOT}"
    local task build_root
    local -a tasks=()

    automation_validate_gradle_group "$group" || return 1
    automation_validate_config || return 1
    while IFS= read -r task; do
        automation_validate_gradle_task "$task" || return 1
        tasks[${#tasks[@]}]="$task"
    done < <(jq -er --arg group "$group" '.gradleVerification[$group][]' "$AUTOMATION_CONFIG")
    [[ "${#tasks[@]}" -gt 0 ]] || {
        automation_die "Gradle verification group is empty: $group"
        return 1
    }

    if [[ "$group" == "fullUnitTestTasks" && -n "${AUTOMATION_QUEUE_RUN_ID:-}" ]]; then
        automation_run_fresh_unit_tests "$root" "${tasks[@]}"
        return $?
    fi
    (
        local build_root
        build_root="$(automation_gradle_build_root "$root")" || exit 1
        cd "$build_root" || exit 1
        ./gradlew "${tasks[@]}" ${AUTOMATION_WORKER_TOKEN:+--no-daemon}
    )
}

# Queue execution reruns Test tasks while preserving compilation/build caches.
# The init script disables only Test output reuse, including FROM-CACHE, and
# emits actual test counts. No clean task or model polling is involved.
automation_run_fresh_unit_tests() {
    local root="$1"
    shift
    local init_file log_file result elapsed start build_root
    mkdir -p "$AUTOMATION_RUNTIME_ROOT/gradle"
    init_file="$(mktemp "$AUTOMATION_RUNTIME_ROOT/gradle/fresh-tests.XXXXXX")"
    log_file="${init_file}.log"
    cat > "$init_file" <<'GRADLE'
gradle.allprojects { project ->
    project.tasks.withType(org.gradle.api.tasks.testing.Test).configureEach { testTask ->
        outputs.upToDateWhen { false }
        outputs.doNotCacheIf('Orchestrator requires fresh unit-test execution') { true }
        if (testTask.hasProperty('dryRun')) testTask.dryRun = false
        afterSuite { descriptor, result ->
            if (descriptor.parent == null) {
                logger.lifecycle("ORCHESTRATOR_TEST_RESULT|${testTask.path}|${result.testCount}|${result.failedTestCount}|${result.skippedTestCount}")
            }
        }
    }
}
gradle.taskGraph.whenReady { graph ->
    graph.allTasks.findAll { it instanceof org.gradle.api.tasks.testing.Test }.each { task ->
        task.logger.lifecycle("ORCHESTRATOR_TEST_EXPECTED|${task.path}")
    }
}
gradle.taskGraph.afterTask { task, state ->
    if (task instanceof org.gradle.api.tasks.testing.Test && state.noSource) {
        task.logger.lifecycle("ORCHESTRATOR_TEST_NO_SOURCE|${task.path}")
    }
}
GRADLE
    start="$(date +%s)"
    set +e
    (build_root="$(automation_gradle_build_root "$root")" && cd "$build_root" && ./gradlew "$@" ${AUTOMATION_WORKER_TOKEN:+--no-daemon} --no-configuration-cache --console=plain --init-script "$init_file") 2>&1 | tee "$log_file"
    result=${PIPESTATUS[0]}
    set -e
    elapsed=$(( $(date +%s) - start ))
    [[ "$result" -eq 0 ]] || return "$result"
    # A successful build with only cached, skipped or empty suites is not proof
    # that the required regression tests actually executed.
    awk -F '|' '
      /^ORCHESTRATOR_TEST_EXPECTED\|/ { expected[$2] = 1; count++ }
      /^ORCHESTRATOR_TEST_RESULT\|/ { verified[$2] = 1; total += $3 - $5; failed += $4 }
      /^ORCHESTRATOR_TEST_NO_SOURCE\|/ { verified[$2] = 1 }
      END {
        for (task in expected) if (!verified[task]) missing++
        exit !(count > 0 && total > 0 && failed == 0 && missing == 0)
      }' "$log_file" || {
        automation_die "full unit tests produced no fresh successful test results"
        return 1
    }
    AUTOMATION_FULL_TEST_LOG="$log_file"
    AUTOMATION_FULL_TEST_ELAPSED="$elapsed"
    automation_info "fresh full unit tests executed in ${elapsed}s; log: $log_file"
}

automation_baseline_tasks_json() {
    local contract="$1" root="${2:-$AUTOMATION_ROOT}"
    if jq -e '.verification.scope != null' "$contract" >/dev/null; then
        node "$root/automation/verification/project.cjs" "$AUTOMATION_CONFIG" "$root" --select-baseline "$contract" | jq -ce '.tasks.fullUnitTestTasks'
    else
        jq -ce '.gradleVerification.fullUnitTestTasks' "$AUTOMATION_CONFIG"
    fi
}

automation_run_baseline_unit_tests() {
    local contract="$1" root="$2" json task plan
    local -a tasks=()
    if [[ "$(jq -r '.verification.scope.version // 0' "$contract")" == 3 ]]; then
        automation_info "bounded baseline uses only focused targets; supplemental regression remains deferred to final verification"
        return 0
    fi
    if [[ "$(jq -r '.verification.scope.version // 0' "$contract")" -ge 2 ]]; then
        plan="$(node "$root/automation/verification/project.cjs" "$AUTOMATION_CONFIG" "$root" --select-baseline "$contract")" || return 41
        if [[ "$(jq -r '.testSelection.mode' <<< "$plan")" == selected ]]; then
            node "$root/automation/verification/selected-tests.cjs" "$contract" "$AUTOMATION_CONFIG" "$root" "$(automation_evidence_path "$(jq -er '.id' "$contract")")" "$plan" baseline
            return $?
        fi
    fi
    json="$(automation_baseline_tasks_json "$contract" "$root")" || return 41
    while IFS= read -r task; do tasks[${#tasks[@]}]="$task"; done < <(printf '%s' "$json" | jq -r '.[]')
    [[ "${#tasks[@]}" -gt 0 ]] || return 41
    if [[ -n "${AUTOMATION_QUEUE_RUN_ID:-}" ]]; then
        automation_run_fresh_unit_tests "$root" "${tasks[@]}"
    else
        (cd "$(automation_gradle_build_root "$root")" && ./gradlew "${tasks[@]}")
    fi
}

automation_run_impact_phase() {
    local phase="$1" contract="$2" root="$3" json="$4" task
    local -a tasks=()
    automation_require_queue_execution "$(jq -er '.id' "$contract")"
    case "$phase" in
        selected) node "$root/automation/verification/selected-tests.cjs" "$contract" "$AUTOMATION_CONFIG" "$root" "$(automation_evidence_path "$(jq -er '.id' "$contract")")" "$json"; return $? ;;
        baseline-regression) node "$root/automation/verification/selected-tests.cjs" --baseline-regression "$contract" "$AUTOMATION_CONFIG" "$root" "$(automation_evidence_path "$(jq -er '.id' "$contract")")"; return $? ;;
        focused) automation_run_inventory green "$(jq -er '.id' "$contract")" "$root"; return $? ;;
        inventory-check) automation_run_inventory check "$(jq -er '.id' "$contract")" "$root"; return $? ;;
        unit|assemble|lint|device) ;;
        *) automation_die "Unknown impact verification phase"; return 41 ;;
    esac
    while IFS= read -r task; do automation_validate_gradle_task "$task" || return 41; tasks[${#tasks[@]}]="$task"; done < <(printf '%s' "$json" | jq -r '.[]')
    [[ "${#tasks[@]}" -gt 0 ]] || return 41
    if [[ "$(jq -r '.verification.scope.version // 0' "$contract")" == 3 ]]; then
        node "$root/automation/verification/bounded-execution.cjs" --run "$contract" "$AUTOMATION_CONFIG" "$root" "$(automation_evidence_path "$(jq -er '.id' "$contract")")" "$json"
    elif [[ "$phase" == unit ]]; then
        automation_run_fresh_unit_tests "$root" "${tasks[@]}"
    else
        (cd "$(automation_gradle_build_root "$root")" && ./gradlew "${tasks[@]}" ${AUTOMATION_WORKER_TOKEN:+--no-daemon})
    fi
}

automation_run_configured_unit_tests() {
    local contract="${1:-}"
    local root="${2:-$AUTOMATION_ROOT}"
    local context="${3:-}"

    [[ -n "$contract" && -f "$contract" ]] || automation_die "unit-test contract does not exist: $contract"
    automation_validate_config || return 1
    if [[ -n "${AUTOMATION_QUEUE_RUN_ID:-}" ]]; then
        [[ "$(automation_config_value '.unitTestsEnabled')" == "true" ]] || {
            automation_die "queued execution requires full unit tests"
            return 1
        }
    fi
    if [[ "$(automation_config_value '.unitTestsEnabled')" != "true" ]]; then
        automation_info "skipping ${context}unit tests (unitTestsEnabled=false)"
        return 0
    fi

    if [[ "$(jq -r '.schemaVersion' "$contract")" -ge "4" ]]; then
        automation_run_inventory green "$(jq -er '.id' "$contract")" "$root" || return 1
    else
    while IFS=$'\t' read -r gradle_task filter; do
        automation_info "running ${context}focused test ($gradle_task): $filter"
        automation_run_focused_test "$gradle_task" "$filter" "$root"
    done < <(jq -r '.targetTests[] | [.gradleTask, .filter] | @tsv' "$contract")
    fi

    automation_info "running ${context}full unit tests"
    automation_run_gradle_group "fullUnitTestTasks" "$root"
}

automation_run_configured_lint() {
    local root="${1:-$AUTOMATION_ROOT}"

    automation_validate_config || return 1
    if [[ "$(automation_config_value '.lintEnabled')" != "true" ]]; then
        automation_info "skipping Android lint (lintEnabled=false)"
        return 0
    fi

    automation_info "running configured Android lint tasks"
    automation_run_gradle_group "lintTasks" "$root"
}

automation_run_focused_test() {
    local task="$1"
    local filter="$2"
    local root="${3:-$AUTOMATION_ROOT}"

    automation_validate_config || return 1
    automation_validate_gradle_task "$task" || return 1
    automation_validate_test_filter "$filter" || return 1
    jq -e \
        --arg task "$task" \
        '.gradleVerification.focusedTestTasks | index($task) != null' \
        "$AUTOMATION_CONFIG" >/dev/null || {
            automation_die "focused Gradle task is not allowed by automation/config.json: $task"
            return 1
        }

    (
        local build_root
        build_root="$(automation_gradle_build_root "$root")" || exit 1
        cd "$build_root" || exit 1
        ./gradlew "$task" --tests "$filter" ${AUTOMATION_WORKER_TOKEN:+--no-daemon}
    )
}

# Run one focused target with fresh Test execution and machine-readable case
# results. Test assertion failures are collected instead of failing Gradle so
# the caller can distinguish approved RED from build and fixture failures.
automation_run_classified_focused_test() {
    local task="$1"
    local filter="$2"
    local root="$3"
    local result_file="$4"
    local log_file="$5"
    local init_file status build_root

    automation_validate_config || return 1
    automation_validate_gradle_task "$task" || return 1
    automation_validate_test_filter "$filter" || return 1
    jq -e --arg task "$task" \
        '.gradleVerification.focusedTestTasks | index($task) != null' \
        "$AUTOMATION_CONFIG" >/dev/null || {
        automation_die "focused Gradle task is not allowed by automation/config.json: $task"
        return 1
    }

    mkdir -p "$AUTOMATION_RUNTIME_ROOT/gradle" "$(dirname "$result_file")" "$(dirname "$log_file")"
    init_file="$(mktemp "$AUTOMATION_RUNTIME_ROOT/gradle/classified-tests.XXXXXX")"
    : > "$result_file"
    cat > "$init_file" <<'GRADLE'
import groovy.json.JsonOutput
import org.gradle.api.tasks.testing.Test
import org.gradle.api.tasks.testing.TestDescriptor
import org.gradle.api.tasks.testing.TestListener
import org.gradle.api.tasks.testing.TestResult

def outputPath = System.getProperty('orchestrator.caseResultFile')
if (outputPath == null || outputPath.isEmpty()) {
    throw new GradleException('orchestrator.caseResultFile is required')
}
def outputFile = new File(outputPath)
def appendResult = { Map value ->
    synchronized (gradle) {
        outputFile << JsonOutput.toJson(value) << System.lineSeparator()
    }
}

gradle.allprojects { project ->
    project.tasks.withType(Test).configureEach { testTask ->
        outputs.upToDateWhen { false }
        outputs.doNotCacheIf('Orchestrator requires fresh classified test execution') { true }
        ignoreFailures = true
        failFast = false
        if (testTask.hasProperty('dryRun')) testTask.dryRun = false
        addTestListener(new TestListener() {
            void beforeSuite(TestDescriptor descriptor) {}
            void beforeTest(TestDescriptor descriptor) {}
            void afterTest(TestDescriptor descriptor, TestResult result) {
                def failure = result.exceptions == null || result.exceptions.isEmpty() ? null : result.exceptions[0]
                appendResult([
                    kind: 'case', taskPath: testTask.path,
                    className: descriptor.className ?: '', name: descriptor.name ?: '',
                    result: result.resultType.toString(),
                    exceptionType: failure == null ? null : failure.class.name,
                    exceptionMessage: failure == null ? null : (failure.message ?: '')
                ])
            }
            void afterSuite(TestDescriptor descriptor, TestResult result) {
                if (descriptor.parent == null) {
                    appendResult([
                        kind: 'suite', taskPath: testTask.path,
                        tests: result.testCount, failures: result.failedTestCount,
                        skipped: result.skippedTestCount,
                        result: result.resultType.toString()
                    ])
                }
            }
        })
    }
}
GRADLE

    set +e
    (build_root="$(automation_gradle_build_root "$root")" && cd "$build_root" && ./gradlew "$task" --tests "$filter" ${AUTOMATION_WORKER_TOKEN:+--no-daemon} \
        --no-configuration-cache --console=plain --init-script "$init_file" \
        "-Dorchestrator.caseResultFile=$result_file") 2>&1 | tee "$log_file"
    status=${PIPESTATUS[0]}
    set -e
    rm -f "$init_file"
    return "$status"
}

automation_test_diff_sha() {
    local task_id="$1"
    local root="${2:-$AUTOMATION_ROOT}"
    local path tracked=0
    {
        while IFS= read -r path; do
            [[ -n "$path" ]] || continue
            if automation_array_matches_path "$AUTOMATION_CONFIG" '.androidProject.testPaths' "$path"; then
                tracked=1
                if git -C "$root" ls-files --error-unmatch -- "$path" >/dev/null 2>&1; then
                    git -C "$root" diff --binary --no-renames HEAD -- "$path"
                else
                    printf 'UNTRACKED %s\0' "$path"
                    git -C "$root" hash-object -- "$path"
                fi
            fi
        done < <(automation_product_changed_paths_at "$task_id" "$root")
        [[ "$tracked" == "1" ]] || printf 'NO-TEST-CHANGES'
    } | shasum -a 256 | awk '{print $1}'
}

automation_run_inventory() {
    local phase="$1" task_id="$2" root="${3:-$AUTOMATION_ROOT}"
    node "$AUTOMATION_ROOT/automation/verification/inventory.cjs" "$phase" \
        "$(automation_contract_path "$task_id")" "$AUTOMATION_CONFIG" "$root" "$(automation_evidence_path "$task_id")"
}

# Discovery only classifies evidence inputs. Scope gates still enforce the
# approved paths, forbidden paths, protected files and the file-count limit.
automation_is_task_test_path() {
    local task_id="$1" path="$2"
    if [[ "$(jq -r '.schemaVersion' "$(automation_contract_path "$task_id")")" -ge "4" ]]; then
        node "$AUTOMATION_ROOT/automation/verification/inventory.cjs" is-test \
            "$(automation_evidence_path "$task_id")/baseline-inventory.json" "$AUTOMATION_CONFIG" "$AUTOMATION_ROOT" "$path"
    else
        automation_array_matches_path "$AUTOMATION_CONFIG" '.androidProject.testPaths' "$path"
    fi
}

automation_require_approval() {
    local kind="$1"
    local supplied="$2"
    local expected
    expected="$(jq -er --arg kind "$kind" '.approvalPhrases[$kind]' "$AUTOMATION_CONFIG")" || {
        automation_die "unknown approval kind: $kind"
        return 1
    }
    [[ "$supplied" == "$expected" ]] || automation_die "approval option token does not match the configured $kind confirmation"
}

automation_file_sha256() {
    local file="$1"
    [[ -f "$file" ]] || automation_die "file does not exist: $file"
    shasum -a 256 "$file" | awk '{print $1}'
}

automation_current_branch() {
    local root="${1:-$AUTOMATION_ROOT}"
    local branch
    branch="$(git -C "$root" symbolic-ref --quiet --short HEAD 2>/dev/null)" || {
        automation_die "detached HEAD is not supported: $root"
        return 1
    }
    printf '%s\n' "$branch"
}

automation_path_matches() {
    local path="$1"
    local pattern="$2"
    local prefix

    if [[ "$pattern" == */ ]]; then
        [[ "$path" == "$pattern"* ]]
        return
    fi

    if [[ "$pattern" == *'/**' ]]; then
        prefix="${pattern:0:${#pattern}-3}"
        [[ "$path" == "$prefix" || "$path" == "$prefix/"* ]]
        return
    fi

    case "$path" in
        $pattern) return 0 ;;
        *) return 1 ;;
    esac
}

automation_array_matches_path() {
    local json_file="$1"
    local query="$2"
    local path="$3"
    local pattern

    while IFS= read -r pattern; do
        if automation_path_matches "$path" "$pattern"; then
            return 0
        fi
    done < <(jq -r "$query[]" "$json_file")

    return 1
}

automation_validate_worktree_allowlist_entry_at() {
    local root="$1"
    local path="$2"
    local config_file="$root/automation/config.json"
    local protected

    if [[ -z "$path" ]]; then
        automation_die "worktree allowlist entries must not be empty"
        return 1
    fi
    if [[ "$path" == [[:space:]]* || "$path" == *[[:space:]] ]]; then
        automation_die "worktree allowlist entries must not have leading or trailing whitespace: $path"
        return 1
    fi
    case "$path" in
        *[[:cntrl:]]*|*'\\'*)
            automation_die "worktree allowlist entries must use plain repository-relative paths: $path"
            return 1
            ;;
        *'*'*|*'?'*|*'['*|*']'*)
            automation_die "worktree allowlist entries must be exact file paths, not patterns: $path"
            return 1
            ;;
    esac
    case "/$path/" in
        *'//'*|*'/./'*|*'/../'*)
            automation_die "worktree allowlist entries must be normalized repository-relative paths: $path"
            return 1
            ;;
    esac
    case "$path" in
        /*|./*|.|..|.git|.git/*|docs/plans|docs/plans/*|"$AUTOMATION_WORKTREE_ALLOWLIST_RELATIVE_PATH"|"$AUTOMATION_COMMIT_MESSAGE_PREFIX_RELATIVE_PATH")
            automation_die "worktree allowlist entry is reserved or unsafe: $path"
            return 1
            ;;
    esac
    if [[ -d "$root/$path" ]]; then
        automation_die "worktree allowlist entries must identify files, not directories: $path"
        return 1
    fi

    if [[ ! -f "$config_file" ]]; then
        automation_die "missing automation configuration while validating worktree allowlist: $config_file"
        return 1
    fi
    if ! jq -e '.protectedPaths | type == "array" and all(.[]; type == "string" and length > 0)' \
        "$config_file" >/dev/null; then
        automation_die "automation protectedPaths are invalid while validating the worktree allowlist"
        return 1
    fi
    while IFS= read -r protected; do
        if automation_path_matches "$path" "$protected"; then
            automation_die "worktree allowlist must not include a protected path: $path"
            return 1
        fi
    done < <(jq -r '.protectedPaths[]' "$config_file")
    return 0
}

automation_worktree_allowlist_file_entries_at() {
    local root="$1"
    local allowlist_file="$root/$AUTOMATION_WORKTREE_ALLOWLIST_RELATIVE_PATH"
    local byte_count line existing
    local entry_count=0
    local -a entries=()

    if [[ ! -e "$allowlist_file" && ! -L "$allowlist_file" ]]; then
        return 0
    fi
    if [[ -L "$allowlist_file" || ! -f "$allowlist_file" ]]; then
        automation_die "worktree allowlist must be a regular file, not a symlink: $allowlist_file"
        return 1
    fi
    byte_count="$(wc -c < "$allowlist_file" | tr -d '[:space:]')"
    if [[ ! "$byte_count" =~ ^[0-9]+$ ]] || \
       [[ "$byte_count" -gt "$AUTOMATION_WORKTREE_ALLOWLIST_MAX_BYTES" ]]; then
        automation_die "worktree allowlist exceeds $AUTOMATION_WORKTREE_ALLOWLIST_MAX_BYTES bytes: $allowlist_file"
        return 1
    fi

    while IFS= read -r line || [[ -n "$line" ]]; do
        line="${line%$'\r'}"
        [[ -n "$line" && "$line" != \#* ]] || continue
        automation_validate_worktree_allowlist_entry_at "$root" "$line" || return 1
        if [[ "$entry_count" -gt 0 ]]; then
            for existing in "${entries[@]}"; do
                if [[ "$existing" == "$line" ]]; then
                    automation_die "duplicate worktree allowlist entry: $line"
                    return 1
                fi
            done
        fi
        entry_count=$((entry_count + 1))
        if [[ "$entry_count" -gt "$AUTOMATION_WORKTREE_ALLOWLIST_MAX_ENTRIES" ]]; then
            automation_die "worktree allowlist exceeds $AUTOMATION_WORKTREE_ALLOWLIST_MAX_ENTRIES entries"
            return 1
        fi
        entries[${#entries[@]}]="$line"
    done < "$allowlist_file"

    if [[ "$entry_count" -gt 0 ]]; then
        for line in "${entries[@]}"; do
            printf '%s\n' "$line"
        done
    fi
    return 0
}

automation_worktree_allowlist_entries_json() {
    local entries="$1"
    if [[ -z "$entries" ]]; then
        printf '[]\n'
    else
        printf '%s\n' "$entries" | jq -Rsc 'split("\n") | map(select(length > 0))'
    fi
}

automation_worktree_allowlist_file_json_at() {
    local root="$1"
    local entries
    entries="$(automation_worktree_allowlist_file_entries_at "$root")" || return 1
    automation_worktree_allowlist_entries_json "$entries"
}

automation_effective_worktree_allowlist_entries_at() {
    local root="$1"
    local resolved_root
    local lease_file="$AUTOMATION_LOCKS_DIR/repository.workspace.lease/lease.json"
    local task_id workspace_file source_root task_root resolved_source resolved_task entry

    resolved_root="$(cd "$root" && pwd -P)" || {
        automation_die "unable to resolve worktree root for allowlist: $root"
        return 1
    }
    if [[ -f "$lease_file" ]]; then
        task_id="$(jq -er '.taskId' "$lease_file")" || {
            automation_die "repository lease is invalid while resolving the worktree allowlist"
            return 1
        }
        workspace_file="$(automation_workspace_path "$task_id")"
        if [[ -f "$workspace_file" ]] && jq -e 'has("worktreeAllowlist")' "$workspace_file" >/dev/null; then
            jq -e \
                --argjson max "$AUTOMATION_WORKTREE_ALLOWLIST_MAX_ENTRIES" \
                '.worktreeAllowlist as $entries |
                 ($entries | type == "array") and
                 ($entries | length <= $max) and
                 ($entries | length == (unique | length)) and
                 all($entries[]; type == "string" and length > 0)' \
                "$workspace_file" >/dev/null || {
                    automation_die "workspace worktreeAllowlist snapshot is invalid: $workspace_file"
                    return 1
                }
            source_root="$(jq -er '.sourceRoot' "$workspace_file")" || return 1
            task_root="$(automation_workspace_task_root "$workspace_file")" || return 1
            resolved_source="$(cd "$source_root" 2>/dev/null && pwd -P || true)"
            resolved_task="$(cd "$task_root" 2>/dev/null && pwd -P || true)"
            if [[ "$resolved_root" == "$resolved_source" ]]; then
                while IFS= read -r entry; do
                    [[ -n "$entry" ]] || continue
                    automation_validate_worktree_allowlist_entry_at "$root" "$entry" || return 1
                    printf '%s\n' "$entry"
                done < <(jq -r '.worktreeAllowlist[]' "$workspace_file")
                return 0
            fi
            if [[ "$resolved_root" == "$resolved_task" ]]; then
                return 0
            fi
        fi
    fi

    automation_worktree_allowlist_file_entries_at "$root"
}

automation_effective_worktree_allowlist_json_at() {
    local root="$1"
    local entries
    entries="$(automation_effective_worktree_allowlist_entries_at "$root")" || return 1
    automation_worktree_allowlist_entries_json "$entries"
}

automation_worktree_path_is_allowlisted() {
    local path="$1"
    local entries="$2"
    local entry

    [[ "$path" == "$AUTOMATION_WORKTREE_ALLOWLIST_RELATIVE_PATH" ]] && return 0
    [[ "$path" == "$AUTOMATION_COMMIT_MESSAGE_PREFIX_RELATIVE_PATH" ]] && return 0
    while IFS= read -r entry; do
        [[ -n "$entry" ]] || continue
        [[ "$path" == "$entry" ]] && return 0
    done <<< "$entries"
    return 1
}

automation_filter_worktree_paths_at() {
    local root="$1"
    local paths="$2"
    local allowlist path

    allowlist="$(automation_effective_worktree_allowlist_entries_at "$root")" || return 1
    while IFS= read -r path; do
        [[ -n "$path" ]] || continue
        if ! automation_worktree_path_is_allowlisted "$path" "$allowlist"; then
            printf '%s\n' "$path"
        fi
    done <<< "$paths"
    return 0
}

automation_tracked_changed_paths_at() {
    local root="$1"
    local paths
    paths="$(git -C "$root" diff --no-renames --name-only HEAD -- | LC_ALL=C sort -u)" || return 1
    automation_filter_worktree_paths_at "$root" "$paths"
}

automation_untracked_paths_at() {
    local root="$1"
    local paths
    paths="$(git -C "$root" ls-files --others --exclude-standard | LC_ALL=C sort -u)" || return 1
    automation_filter_worktree_paths_at "$root" "$paths"
}

automation_changed_paths_at() {
    local root="$1"
    local tracked untracked

    tracked="$(automation_tracked_changed_paths_at "$root")" || return 1
    untracked="$(automation_untracked_paths_at "$root")" || return 1
    printf '%s\n%s\n' "$tracked" "$untracked" | awk 'NF' | LC_ALL=C sort -u
}

automation_changed_paths() {
    automation_changed_paths_at "$AUTOMATION_ROOT"
}

automation_assert_planning_artifacts_sealed() {
    local task_id="$1"
    local root="${2:-$AUTOMATION_ROOT}"
    local origin_file contract_rel plan_rel contract_path plan_path

    origin_file="$(automation_origin_path "$task_id")"
    [[ -f "$origin_file" ]] || automation_die "origin evidence is missing for $task_id"
    contract_rel="$(jq -er '.contractPath' "$origin_file")"
    plan_rel="$(jq -er '.planPath' "$origin_file")"
    contract_path="$root/$contract_rel"
    plan_path="$root/$plan_rel"

    [[ "$(automation_file_sha256 "$contract_path")" == "$(jq -er '.contractSha256' "$origin_file")" ]] || \
        automation_die "approved contract changed after contract review"
    [[ "$(automation_file_sha256 "$plan_path")" == "$(jq -er '.planSha256' "$origin_file")" ]] || \
        automation_die "approved plan changed after contract review"
}

automation_is_planning_artifact() {
    local task_id="$1"
    local path="$2"
    local origin_file contract_rel plan_rel

    origin_file="$(automation_origin_path "$task_id")"
    [[ -f "$origin_file" ]] || return 1
    contract_rel="$(jq -er '.contractPath' "$origin_file")" || return 1
    plan_rel="$(jq -er '.planPath' "$origin_file")" || return 1
    [[ "$path" == "$contract_rel" || "$path" == "$plan_rel" ]]
}

automation_product_changed_paths_at() {
    local task_id="$1"
    local root="${2:-$AUTOMATION_ROOT}"
    local path

    while IFS= read -r path; do
        [[ -n "$path" ]] || continue
        if ! automation_is_planning_artifact "$task_id" "$path"; then
            printf '%s\n' "$path"
        fi
    done < <(automation_changed_paths_at "$root")
}

automation_product_changed_paths_between() {
    local task_id="$1"
    local base="$2"
    local head="$3"
    local root="${4:-$AUTOMATION_ROOT}"
    local path

    while IFS= read -r path; do
        [[ -n "$path" ]] || continue
        if ! automation_is_planning_artifact "$task_id" "$path"; then
            printf '%s\n' "$path"
        fi
    done < <(git -C "$root" diff --name-only "$base" "$head" -- | LC_ALL=C sort -u)
}

automation_changed_paths_between() {
    local base="$1"
    local head="$2"
    git -C "$AUTOMATION_ROOT" diff --name-only "$base" "$head" -- | LC_ALL=C sort -u
}

automation_worktree_diff_sha() {
    local root="${1:-$AUTOMATION_ROOT}"
    local tracked_paths untracked_paths path
    tracked_paths="$(automation_tracked_changed_paths_at "$root")" || return 1
    untracked_paths="$(automation_untracked_paths_at "$root")" || return 1
    {
        while IFS= read -r path; do
            [[ -n "$path" ]] || continue
            git -C "$root" diff --binary --no-renames HEAD -- "$path"
        done <<< "$tracked_paths"
        while IFS= read -r path; do
            [[ -n "$path" ]] || continue
            printf 'UNTRACKED %s\0' "$path"
            git -C "$root" hash-object -- "$path"
        done <<< "$untracked_paths"
    } | shasum -a 256 | awk '{print $1}'
}

automation_worktree_diff_stat_at() {
    local root="${1:-$AUTOMATION_ROOT}"
    local tracked_paths path
    local -a paths=()

    tracked_paths="$(automation_tracked_changed_paths_at "$root")" || return 1
    while IFS= read -r path; do
        [[ -n "$path" ]] && paths[${#paths[@]}]="$path"
    done <<< "$tracked_paths"
    if [[ "${#paths[@]}" -gt 0 ]]; then
        git -C "$root" diff --stat --no-renames HEAD -- "${paths[@]}"
    fi
    return 0
}

automation_worktree_patch_at() {
    local root="${1:-$AUTOMATION_ROOT}"
    local tracked_paths untracked_paths path

    tracked_paths="$(automation_tracked_changed_paths_at "$root")" || return 1
    untracked_paths="$(automation_untracked_paths_at "$root")" || return 1
    while IFS= read -r path; do
        [[ -n "$path" ]] || continue
        git -C "$root" diff --binary --no-renames HEAD -- "$path"
    done <<< "$tracked_paths"
    while IFS= read -r path; do
        [[ -n "$path" ]] || continue
        git -C "$root" diff --binary --no-index -- /dev/null "$root/$path" || [[ "$?" -eq 1 ]]
    done <<< "$untracked_paths"
    return 0
}

automation_worktree_status_at() {
    local root="${1:-$AUTOMATION_ROOT}"
    local changed_paths path

    changed_paths="$(automation_changed_paths_at "$root")" || return 1
    printf 'branch %s\n' "$(automation_current_branch "$root")"
    while IFS= read -r path; do
        [[ -n "$path" ]] && printf 'changed %s\n' "$path"
    done <<< "$changed_paths"
    return 0
}

automation_worktree_is_clean() {
    local root="${1:-$AUTOMATION_ROOT}"
    local allowlist
    allowlist="$(automation_effective_worktree_allowlist_json_at "$root")" || return 1
    node "$AUTOMATION_ROOT/automation/verification/worktree.cjs" "$root" "$allowlist"
}

automation_create_lock_dir() {
    local lock_dir="$1"
    local label="$2"
    local owner_pid=""
    if mkdir "$lock_dir" 2>/dev/null; then
        return 0
    fi

    if [[ -f "$lock_dir/pid" ]]; then
        owner_pid="$(cat "$lock_dir/pid" 2>/dev/null || true)"
    fi
    if [[ "$owner_pid" =~ ^[0-9]+$ ]] && ! kill -0 "$owner_pid" 2>/dev/null; then
        automation_warn "removing stale $label lock owned by stopped PID $owner_pid"
        rm -f "$lock_dir/pid" "$lock_dir/acquired-at"
        rmdir "$lock_dir" 2>/dev/null || true
        if mkdir "$lock_dir" 2>/dev/null; then
            return 0
        fi
    fi

    automation_die "$label lock is already held${owner_pid:+ by PID $owner_pid}"
}

automation_acquire_lock() {
    local task_id="$1"
    local lock_dir="$AUTOMATION_LOCKS_DIR/$task_id.state.lock"
    automation_ensure_runtime_layout
    automation_create_lock_dir "$lock_dir" "task state $task_id" || return 1
    printf '%s\n' "$$" > "$lock_dir/pid"
    printf '%s\n' "$(automation_now)" > "$lock_dir/acquired-at"
    AUTOMATION_HELD_LOCK="$lock_dir"
}

automation_release_lock() {
    if [[ -n "${AUTOMATION_HELD_LOCK:-}" && -d "$AUTOMATION_HELD_LOCK" ]]; then
        rm -f "$AUTOMATION_HELD_LOCK/pid" "$AUTOMATION_HELD_LOCK/acquired-at"
        rmdir "$AUTOMATION_HELD_LOCK" 2>/dev/null || true
    fi
    AUTOMATION_HELD_LOCK=""
}

automation_acquire_run_lock() {
    local task_id="$1"
    local lock_dir="$AUTOMATION_LOCKS_DIR/$task_id.run.lock"
    automation_ensure_runtime_layout
    automation_create_lock_dir "$lock_dir" "task orchestration $task_id" || return 1
    printf '%s\n' "$$" > "$lock_dir/pid"
    printf '%s\n' "$(automation_now)" > "$lock_dir/acquired-at"
    AUTOMATION_HELD_RUN_LOCK="$lock_dir"
}

automation_release_run_lock() {
    if [[ -n "${AUTOMATION_HELD_RUN_LOCK:-}" && -d "$AUTOMATION_HELD_RUN_LOCK" ]]; then
        rm -f "$AUTOMATION_HELD_RUN_LOCK/pid" "$AUTOMATION_HELD_RUN_LOCK/acquired-at"
        rmdir "$AUTOMATION_HELD_RUN_LOCK" 2>/dev/null || true
    fi
    AUTOMATION_HELD_RUN_LOCK=""
}

automation_repository_lease_dir() {
    printf '%s/repository.workspace.lease\n' "$AUTOMATION_LOCKS_DIR"
}

automation_assert_repository_lease_available() {
    local task_id="$1"
    local lease_dir lease_file owner
    lease_dir="$(automation_repository_lease_dir)"
    lease_file="$lease_dir/lease.json"
    [[ -d "$lease_dir" ]] || return 0
    [[ -f "$lease_file" ]] || {
        automation_die "repository workspace lease is malformed: $lease_dir"
        return 1
    }
    owner="$(jq -er '.taskId' "$lease_file")" || return 1
    [[ "$owner" == "$task_id" ]] || {
        automation_die "repository workspace is leased by $owner"
        return 1
    }
}

automation_acquire_repository_lease() {
    local task_id="$1"
    local source_root="$2"
    local strategy="$3"
    local lease_dir lease_file tmp
    automation_ensure_runtime_layout
    lease_dir="$(automation_repository_lease_dir)"
    lease_file="$lease_dir/lease.json"

    if ! mkdir "$lease_dir" 2>/dev/null; then
        automation_assert_repository_lease_available "$task_id" || return 1
        jq -e \
            --arg taskId "$task_id" \
            --arg sourceRoot "$source_root" \
            --arg strategy "$strategy" \
            '.taskId == $taskId and .sourceRoot == $sourceRoot and .workspaceStrategy == $strategy' \
            "$lease_file" >/dev/null || {
                automation_die "repository workspace lease does not match the current task metadata"
                return 1
            }
        return 0
    fi

    tmp="$(mktemp "$lease_dir/.lease.XXXXXX")"
    jq -n \
        --arg taskId "$task_id" \
        --arg sourceRoot "$source_root" \
        --arg strategy "$strategy" \
        --arg acquiredAt "$(automation_now)" \
        '{taskId: $taskId, sourceRoot: $sourceRoot,
          workspaceStrategy: $strategy, acquiredAt: $acquiredAt}' > "$tmp"
    mv "$tmp" "$lease_file"
}

automation_require_repository_lease() {
    local task_id="$1"
    local source_root="$2"
    local strategy="$3"
    local lease_file
    lease_file="$(automation_repository_lease_dir)/lease.json"
    [[ -f "$lease_file" ]] || {
        automation_die "repository workspace lease is missing for $task_id"
        return 1
    }
    jq -e \
        --arg taskId "$task_id" \
        --arg sourceRoot "$source_root" \
        --arg strategy "$strategy" \
        '.taskId == $taskId and .sourceRoot == $sourceRoot and .workspaceStrategy == $strategy' \
        "$lease_file" >/dev/null || {
            automation_die "repository workspace lease is owned by another task or workspace"
            return 1
        }
}

automation_release_repository_lease() {
    local task_id="$1"
    local lease_dir lease_file owner
    lease_dir="$(automation_repository_lease_dir)"
    lease_file="$lease_dir/lease.json"
    [[ -d "$lease_dir" ]] || return 0
    [[ -f "$lease_file" ]] || {
        automation_die "repository workspace lease is malformed: $lease_dir"
        return 1
    }
    owner="$(jq -er '.taskId' "$lease_file")" || return 1
    [[ "$owner" == "$task_id" ]] || {
        automation_die "cannot release repository workspace lease owned by $owner"
        return 1
    }
    rm -f "$lease_file"
    rmdir "$lease_dir"
}

automation_transition_allowed() {
    local from="$1"
    local to="$2"
    local actor="$3"

    case "$from:$to:$actor" in
        CONTRACT_REVIEW:APPROVED_CONTRACT:human) return 0 ;;
        APPROVED_CONTRACT:PREPARING:orchestrator) return 0 ;;
        PREPARING:PENDING:orchestrator) return 0 ;;
        PREPARING:BLOCKED:orchestrator) return 0 ;;
        APPROVED_CONTRACT:PENDING:human) return 0 ;;
        TEST_FAILED:PENDING:human) return 0 ;;
        BLOCKED:PENDING:human) return 0 ;;
        CHANGES_REQUESTED:PENDING:human) return 0 ;;
        PENDING:CODING:coder-launcher) return 0 ;;
        PENDING:BLOCKED:preflight) return 0 ;;
        PENDING:BLOCKED:coder) return 0 ;;
        PENDING:BLOCKED:orchestrator) return 0 ;;
        CODING:BLOCKED:preflight) return 0 ;;
        CODING:BLOCKED:coder) return 0 ;;
        CODING:BLOCKED:orchestrator) return 0 ;;
        CODING:READY_FOR_REVIEW:quality-gate) return 0 ;;
        CODING:TEST_FAILED:quality-gate) return 0 ;;
        CODING:BLOCKED:quality-gate) return 0 ;;
        READY_FOR_REVIEW:REVIEWING:orchestrator) return 0 ;;
        READY_FOR_REVIEW:BLOCKED:orchestrator) return 0 ;;
        REVIEWING:AWAITING_HUMAN:reviewer) return 0 ;;
        REVIEWING:READY_TO_COMMIT:reviewer) return 0 ;;
        REVIEWING:CHANGES_REQUESTED:reviewer) return 0 ;;
        REVIEWING:BLOCKED:orchestrator) return 0 ;;
        BLOCKED:REVIEWING:human) return 0 ;;
        CHANGES_REQUESTED:CODING:orchestrator) return 0 ;;
        CHANGES_REQUESTED:NEEDS_HUMAN:orchestrator) return 0 ;;
        AWAITING_HUMAN:INTEGRATING:integrator) return 0 ;;
        INTEGRATING:COMPLETED:integrator) return 0 ;;
        INTEGRATING:INTEGRATION_BLOCKED:integrator) return 0 ;;
        READY_TO_COMMIT:ABORTED:human) return 0 ;;
        PREPARING:ABORTED:human|PENDING:ABORTED:human|CODING:ABORTED:human|READY_FOR_REVIEW:ABORTED:human|REVIEWING:ABORTED:human|CHANGES_REQUESTED:ABORTED:human|AWAITING_HUMAN:ABORTED:human|BLOCKED:ABORTED:human|TEST_FAILED:ABORTED:human|NEEDS_HUMAN:ABORTED:human|INTEGRATION_BLOCKED:ABORTED:human) return 0 ;;
        *) return 1 ;;
    esac
}

automation_initialize_state() {
    local task_id="$1"
    local initial_state="$2"
    local actor="$3"
    local note="$4"
    local state_file evidence_dir tmp now

    automation_ensure_runtime_layout
    state_file="$(automation_state_path "$task_id")"
    [[ ! -e "$state_file" ]] || automation_die "state already exists for $task_id"
    evidence_dir="$(automation_evidence_path "$task_id")"
    mkdir -p "$evidence_dir"
    now="$(automation_now)"
    tmp="$(mktemp "$AUTOMATION_STATE_DIR/.${task_id}.XXXXXX")"
    jq -n \
        --arg taskId "$task_id" \
        --arg state "$initial_state" \
        --arg updatedAt "$now" \
        --arg updatedBy "$actor" \
        --arg note "$note" \
        --arg queueRunId "${AUTOMATION_QUEUE_RUN_ID:-}" \
        '{queueRunId: $queueRunId, taskId: $taskId, state: $state, revision: 1, updatedAt: $updatedAt, updatedBy: $updatedBy, note: $note}' \
        > "$tmp"
    mv "$tmp" "$state_file"
    jq -nc \
        --arg taskId "$task_id" \
        --arg from "" \
        --arg to "$initial_state" \
        --arg actor "$actor" \
        --arg at "$now" \
        --arg note "$note" \
        '{taskId: $taskId, from: $from, to: $to, actor: $actor, at: $at, note: $note}' \
        >> "$evidence_dir/transitions.jsonl"
}

automation_transition_state() {
    local task_id="$1"
    local expected="$2"
    local next="$3"
    local actor="$4"
    local note="$5"
    local state_file evidence_dir actual revision now tmp

    automation_acquire_lock "$task_id" || return 1
    state_file="$(automation_state_path "$task_id")"
    evidence_dir="$(automation_evidence_path "$task_id")"
    mkdir -p "$evidence_dir"

    if [[ ! -f "$state_file" ]]; then
        automation_release_lock
        automation_die "state does not exist for $task_id"
        return 1
    fi

    actual="$(jq -er '.state' "$state_file")" || {
        automation_release_lock
        automation_die "invalid state file for $task_id"
        return 1
    }
    if [[ "$actual" != "$expected" ]]; then
        automation_release_lock
        automation_die "state mismatch for $task_id: expected $expected, found $actual"
        return 1
    fi
    if ! automation_transition_allowed "$expected" "$next" "$actor"; then
        automation_release_lock
        automation_die "forbidden transition: $expected -> $next by $actor"
        return 1
    fi

    revision="$(jq -er '.revision' "$state_file")"
    revision=$((revision + 1))
    now="$(automation_now)"
    tmp="$(mktemp "$AUTOMATION_STATE_DIR/.${task_id}.XXXXXX")"
    jq \
        --arg state "$next" \
        --argjson revision "$revision" \
        --arg updatedAt "$now" \
        --arg updatedBy "$actor" \
        --arg note "$note" \
        --arg queueRunId "${AUTOMATION_QUEUE_RUN_ID:-}" \
        '.queueRunId = $queueRunId | .state = $state | .revision = $revision | .updatedAt = $updatedAt | .updatedBy = $updatedBy | .note = $note' \
        "$state_file" > "$tmp"
    mv "$tmp" "$state_file"
    jq -nc \
        --arg taskId "$task_id" \
        --arg from "$expected" \
        --arg to "$next" \
        --arg actor "$actor" \
        --arg at "$now" \
        --arg note "$note" \
        '{taskId: $taskId, from: $from, to: $to, actor: $actor, at: $at, note: $note}' \
        >> "$evidence_dir/transitions.jsonl"
    automation_release_lock
    automation_info "$task_id: $expected -> $next"
}

automation_record_json() {
    local destination="$1"
    local tmp
    mkdir -p "$(dirname "$destination")"
    tmp="$(mktemp "$(dirname "$destination")/.record.XXXXXX")"
    cat > "$tmp"
    mv "$tmp" "$destination"
}

automation_append_json() {
    local destination="$1"
    local value
    mkdir -p "$(dirname "$destination")"
    value="$(cat)"
    jq -ce . <<< "$value" >> "$destination"
}

automation_worktree_base() {
    local configured repo_parent repo_name
    configured="$(jq -r '.worktreeBase // ""' "$AUTOMATION_CONFIG")"
    if [[ -n "${AUTOMATION_WORKTREE_BASE:-}" ]]; then
        if [[ "${AUTOMATION_TEST_MODE:-0}" != "1" ]]; then
            automation_die "AUTOMATION_WORKTREE_BASE is reserved for the test suite"
            return 1
        fi
        configured="$AUTOMATION_WORKTREE_BASE"
    fi
    if [[ -z "$configured" ]]; then
        repo_parent="$(dirname "$AUTOMATION_ROOT")"
        repo_name="$(basename "$AUTOMATION_ROOT")"
        configured="$repo_parent/$repo_name-worktrees"
    elif [[ "$configured" != /* ]]; then
        configured="$AUTOMATION_ROOT/$configured"
    fi
    case "$configured/" in
        "$AUTOMATION_ROOT/"*)
            automation_die "worktree base must be outside the source repository: $configured"
            return 1
            ;;
    esac
    printf '%s\n' "$configured"
}

automation_task_branch() {
    local task_id="$1"
    printf 'automation/%s\n' "$(tr '[:upper:]' '[:lower:]' <<< "$task_id")"
}
