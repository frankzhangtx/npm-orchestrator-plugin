# Orchestrator 合同与构建方案：Android 工程通用性复审

审核日期：2026-10-27。

审核对象：[原实施计划](orchestrator-contract-build-policy-implementation-plan-20261025.md)。插件源码基线为 `1.6.0 / 044850b1ea6b62cc66c4ac5c7a738a5fd57885b9`。

## 结论

**原方案的合同、构建策略和恢复机制可以继续使用，但不足以实现并验收“常见 Android 工程都能自动化编程”。核心增量应是由 doctor 探测目标工程能力，再驱动命令、构建策略与验证方式的自动适配；跨工程实测用于验证这套机制。**

2026-10-27 需求澄清：用户要求插件面对新工程时具备通用适配能力，AGP 4.2.2 / Gradle 6.7.1 是一个具体例子；目标不限于 WordPress、cctest 或固定的项目名单。此前审核强调代表工程验收，但仅增加验收样本不构成完整解决方案。以下“doctor 驱动的工程适配”是后续设计主线。

原计划 P00–P10 的 55/55 是上一轮故障修复的历史完成记录，可以保留。它不能直接成为新增通用性目标的完成证明。WordPress 应保留为复杂工程回归样本，`cctest` 应成为必须通过的另一个真实工程样本；不能只把文档中的工程名替换掉。

插件已有通用基础：按实际模块、source set、任务和依赖建立能力模型；支持 Kotlin/Groovy DSL、版本目录及多种 Android 模块类型。本次调用当前构建产物的 `detectAndroidProject()`，成功识别 `cctest` 的 `:app`、Kotlin DSL、`com.example.cctest`，返回 `errors=[]`。因此没有证据支持“插件只能识别 WordPress”这一判断。

不过，**静态识别通过不等于安装、Gradle 能力发现或自动编码闭环通过**。本次没有运行 Gradle、设备测试、安装迁移、队列或业务任务；下面严格区分源码明确的限制与需要补充验证的项目。

## doctor 驱动的工程适配：补充设计

### 目标与职责

面向任意新目标工程，doctor 应回答：这个工程有哪些可用构建/测试能力，当前环境是否可执行，插件应选什么适配方式，有哪些能力仍无法确认。Planner 再结合用户需求和修改范围，生成具体任务的命令与验收证据映射。doctor 不知道未来业务需求，不能只扫描一次就预先决定所有任务的验收标准。

推荐流程：

```text
目标工程
  → 静态结构与版本候选扫描
  → 实际 Gradle/JVM/插件与任务能力探测
  → 工程能力档案 + 缺口诊断 + 可适用策略
  → Planner 结合需求与影响范围生成验证计划
  → 将命令、参数、验证方式和工程指纹封存进合同
  → 执行时校验并采集真实证据
```

新增数据对象和 CLI 参数均为设计建议，不代表 1.6.0 已提供相应完整接口。

### 已有能力与需要补齐的部分

| 部分 | 当前源码情况 | 所需增量 |
|---|---|---|
| 实际运行环境 | doctor 通过 wrapper + runtime init script 检查 Gradle 的实际 JVM；底层还采集 Android/Kotlin 插件与 Test JVM 信息 | 将完整结构化结果统一纳入工程档案与诊断，不只展示版本摘要 |
| 工程结构/任务 | 安装发现模块、source set、依赖与任务；doctor 可读取既有能力快照 | doctor 对未安装工程也能建立档案；已安装工程可受控刷新，检测漂移 |
| 构建任务图 | 已有 `--entry` / `--analyze-build` 和分析缓存 | 与所选适配器、变体、环境和合同验证计划使用同一输入模型 |
| 放行策略 | 已有 build-policy suggest/apply/select，默认兼容模式 | 对已声明的项目策略自动选出任务所需子集，避免用户逐个配置辅助任务 |
| 验证证据 | 已有 JVM inventory、criteriaEvidence、设备附加任务 | 将“需求 → 证据义务 → 可用验证方式”统一建模，补全设备主导等缺口 |
| 缓存与恢复 | 已有环境/输入绑定和旧合同封存 | 工程档案、适配器版本和验证计划共同绑定，变动后精确失效 |

源码依据：[doctor](/Users/zhanglong/files/npmprogram/opencode_android_orchestrator/src/doctor/index.ts:238)、[runtime 采集](/Users/zhanglong/files/npmprogram/opencode_android_orchestrator/templates/automation/verification/runtime.init.gradle:13)、[策略接口](/Users/zhanglong/files/npmprogram/opencode_android_orchestrator/src/doctor/build-policy-cli.ts:7)。

### 1. 扫描形成工程能力档案

档案至少包含以下信息，并记录每项的来源、探测状态和指纹：

- Git 根、一个或多个 Gradle 构建根、wrapper、模块、依赖、变体、source set、构建产物目录、included builds。
- 实际 Gradle/AGP/Kotlin 版本、Gradle JVM 与测试 JVM、SDK/必要 NDK、必要的项目属性和环境输入声明。
- 真实注册的构建、JVM 测试、设备测试、lint 任务，以及任务参数和过滤能力。区分“任务存在”“配置成功”“图分析成功”和“真实测试已执行”。
- 测试框架、基类/runner、参数化或动态身份、资源依赖，以及对应采集器是否可用。
- 当前插件安装状态、仓库策略、可使用的执行方式、缺失环境和未知能力。

先扫描，再进行有预算的配置阶段探测。无法启动 wrapper 时保留静态结果和环境失败原因，不把工程错误归为业务失败。Gradle 配置阶段可能访问依赖仓库或写缓存，不能把深度 doctor 宣称为完全无副作用的文本读取。

### 2. 按能力选择适配器，不按工程名放行

适配规则应以 Gradle/AGP API、任务类型、实际属性与框架能力为输入。版本范围用于选择候选实现，实际探测用于确认可用性；不要只凭版本号或任务名判定成功。

例如旧 AGP 使用其可用的 variant/source set 接口，较新版本选择相应实现，最终产出同一种内部模块/任务模型。缺少某属性与读取属性失败应区分处理。新框架或未知构建插件没有已验证适配器时，返回精确缺口，不能自动生成未经验证的执行器并宣称兼容。

配置成功与行为验证成功分开；doctor 自身不运行未来业务任务的 RED/GREEN。

### 3. 自动调整命令与放行范围

命令应结构化为“构建根 + wrapper + 精确任务 + 参数 + 环境绑定”，随后映射为各执行环境中的命令。不能采用扫描后允许任意 `./gradlew *` 的规则。

- 无 flavor 工程可以选实际存在的 `:模块:testDebugUnitTest`；有 flavor 时选实际存在且覆盖需求的变体任务。模块名不固定为 app 或 WordPress。
- 影响公共 library 时，根据声明的影响范围和消费者依赖推导验证集合；不因其他模块较难构建便随意删除必要验证。
- 普通辅助构建任务遵循既定兼容模式；严格名单则从工程策略中选择对应闭包、删除范围和阶段关系。
- 发现 `clean`、发布、任意 Exec 等任务存在，不等于任务已获主动执行权限。命令可用性与执行授权分别计算。

默认 doctor 生成诊断/适配建议；通过显式的应用动作或已设置的自动适配策略，将范围内变更持久化。已有授权范围内的任务选择可以自动完成，不需要每个项目或每项辅助任务重复确认。扩大执行权限、改变旧合同或改变产品要求，不能由扫描结果代替授权。

### 4. 自动适配验收的技术实现，保留业务要求

验收拆为三层：

| 层次 | 例子 | 自动适配边界 |
|---|---|---|
| 产品要求 | 手机号规范化正确；点击条目进入正确详情页 | 由需求定义，doctor 不降低要求 |
| 证据义务 | 有行为断言、覆盖受影响调用方、界面变化有适用 UI 证据、构建通过 | 由任务和项目策略推导；每项都要有可解释映射 |
| 执行方式 | 具体 Gradle 任务、测试类/过滤器、JVM 或设备、采集器和报告路径 | 根据工程能力自动选择 |

允许在保持同一证据义务的前提下选择兼容的采集器与命令；替代验证方式须说明等价性，并在新合同或已有授权范围内选用。不能把“没有设备”变成“设备相关要求通过”，不能把“编译失败”当 RED，也不能因为测试解析不了就删除用例或弱化断言。

已有测试框架可以证明需求时就沿用它，不要求旧工程为插件升级 AGP、Gradle 或 JUnit。若产品需求无法由当前可用方式证明，应在编码前说明具体缺口，而不是直到 GREEN 或 Review 才发现。

### 5. AGP 4.2.2 / Gradle 6.7.1 的处理示例

该组合应作为一个受支持适配路径的实例。AGP 4.2 官方表列出的最低 Gradle 为 6.7.1；Gradle 6.7.1 的运行 JVM 范围为 Java 8–15。[AGP 官方文档](https://developer.android.com/build/releases/agp-4-2-0-release-notes)、[Gradle 6.7.1 官方兼容表](https://docs.gradle.org/6.7.1/userguide/compatibility.html)

当前插件已经存在相关兼容实现和独立集成用例：[兼容说明](/Users/zhanglong/files/npmprogram/opencode_android_orchestrator/docs/GRADLE-6.7.1.md:9)、[Android 采集用例](/Users/zhanglong/files/npmprogram/opencode_android_orchestrator/tests/gradle671-android.integration.mjs:29)、[队列集成用例](/Users/zhanglong/files/npmprogram/opencode_android_orchestrator/tests/gradle671-queue.integration.mjs:16)。说明记录了 AGP 4.2.2 / Gradle 6.7.1 / Kotlin 1.4.32 / Corretto 8u312 的历史 fixture；它不是对未知目标工程所有依赖与插件的通过承诺。本轮没有重新执行这些用例。

doctor 在具体目标上应依次：

1. 确认 wrapper、实际加载的 AGP/Kotlin 与实际 Gradle JVM。若 Java 版本不兼容，输出环境问题；在既有环境选择策略内可为本任务选择兼容且已安装的 JDK，并重新探测，不修改用户全局 Java 配置。
2. 选择与该版本相容的探测/采集实现，读取实际模块、变体、source set 和注册任务，不使用只在新版本存在的 API。
3. 检查依赖解析、SDK 和拟用测试框架；形成可执行能力列表。缺依赖或无设备与“不支持该 AGP”分别报告。
4. 由 Planner 根据本次需求选出精确测试和构建入口，保留原工程构建流程，生成适用的证据映射。
5. 在执行与恢复时核对同一档案指纹；实际环境变化后重新探测，受影响的旧证据失效。

### 6. 通用性应如何验收

核心通过条件是：**一个未按工程名写过分支的新工程，经探测后能形成正确的能力档案、命令与验证计划，并在声明支持的能力范围内完成真实任务。**

样本按能力轴组织：旧/新工具链、DSL、模块布局、flavor、included build、测试执行方式、安装状态和环境输入。增加变形验证：更换模块名、包名、工程路径、构建根或 flavor 后，选择结果跟随探测变化；同版本但具有不同自定义任务的工程不能共用未经核验的图与权限。未知能力应提前诊断，不能被算作验证通过。

WordPress、cctest 和独立 Gradle fixture 是这套机制的回归样本，不构成工程名称白名单。第 G01–G08 项应围绕这条主线细化，而不是发展成逐个工程的特例修补。

## 主要发现

### R1 · 高：真实工程验收只有 WordPress，无法覆盖新增目标

**证据。** 原计划 [P09](orchestrator-contract-build-policy-implementation-plan-20261025.md#p09综合验证与-wordpress-回归)（原文件第 219–229 行）要求 WordPress 图与业务回归；V25–V28 和最终交付记录仍主要指向同一工程。最终记录明确真实 Android 范围是 `WPUrlUtilsHostCaseTest` 7 项及指定构建，严格名单在 WordPress 只完成图 dry-run。

**影响。** 即使该轮 55 项全部完成，也没有证明新安装的简单工程、旧手工安装工程、现代 convention plugin 工程、设备主导的 UI 需求能够完成相同流程。这是验收覆盖缺口，不能据此声称这些工程全部运行失败。

**修改建议。** 将新增目标的完成条件改成“声明支持的工程类型各有对应证据”。至少要求 `cctest` 和 WordPress 各一个真实 `/change` 闭环；另外覆盖含 `build-logic` 的现代多模块样本。普通 Gradle fixture、任务图 dry-run、真实 Android 测试和真实自动编码任务分列记录。名单模式至少增加一次真实执行，不能仅以 dry-run 代替。

### R2 · 高：`includeBuild` 被明确拒绝，会阻断采用该方式的构建逻辑工程

**证据。** [capabilities-script.ts](/Users/zhanglong/files/npmprogram/opencode_android_orchestrator/src/installer/capabilities-script.ts:5) 对非空 `gradle.includedBuilds` 直接抛出异常；该脚本拼入安装能力发现脚本。发现命令失败时，[gradle-verification.ts](/Users/zhanglong/files/npmprogram/opencode_android_orchestrator/src/installer/gradle-verification.ts:598) 返回 `GRADLE_TASK_DISCOVERY_FAILED`。此外，[build-policy.cjs](/Users/zhanglong/files/npmprogram/opencode_android_orchestrator/templates/automation/verification/build-policy.cjs:113) 只接受一个根图标记。

**影响。** 不仅跨业务仓库的 composite build 受限，使用 `includeBuild("build-logic")` 引入 convention plugins 的工程也落入这项拒绝条件。Gradle 官方将 included build 作为共享构建逻辑的一种组织方式；included build 与普通 subproject 的身份和配置不同，不能当同一模块表处理。[Gradle 官方文档](https://docs.gradle.org/current/userguide/composite_builds.html)

**修改建议。** 最低支持目标应包含仓库内、只提供构建插件的 included build，并单独定义其输入指纹、任务身份和恢复边界。跨业务 included build 则需补充 build 身份与模块/任务联合标识、图收集和测试证据绑定。仓库外输入继续有明确边界。不能只删除异常，也不能依赖 `buildTaskAllowlistEnabled=false`：这里的失败发生在能力发现阶段。

`cctest` 当前只有 `include(":app")`，没有这个具体障碍；R2 是通用性目标的已确认缺口。

### R3 · 高：`cctest` 不是可直接升级的受管安装，原计划没有验收这种迁移

**证据。** [cctest 配置](/Users/zhanglong/files/program/cctest/automation/config.json:2) 是 `schemaVersion: 3`，仍声明 Scheduler/Superpowers 旧依赖；[旧 /change](/Users/zhanglong/files/program/cctest/.opencode/commands/change.md:15) 使用旧工作流。实际检查未发现 `.automation-plugin/manifest.json`。当前插件模板配置为 schema 6，安装升级要求有效 manifest。

插件已有手工 V3 迁移说明：[MIGRATION.md](/Users/zhanglong/files/npmprogram/opencode_android_orchestrator/docs/MIGRATION.md:174)。说明明确：历史合同/证据不自动导入；不同内容的受管目标会形成 `FILE_CONFLICT`；旧 Scheduler 引用不会由安装器自动移除。

**影响。** npm 发布成功不会自动使该工程具备 1.6.0 能力。直接调用 `upgrade` 缺少所需清单；直接用新版文件覆盖则会丢失旧配置归属和恢复依据。原计划中的新安装、受管安装升级验证不能替代此类迁移验收。

**修改建议。** 接入预检必须区分：无安装、健康受管安装、手工旧版、受管内容漂移。对 `cctest`，先在隔离副本保存旧文件、合同、工作流和运行状态，再按迁移规则形成冲突清单与保留方案，通过官方安装接口验证。历史任务保留历史身份，不补造 V9 授权；原工程仍保留当前修改与历史证据。迁移完成后再进行新任务验收。

### R4 · 高：核心行为验证依赖本地 JVM 测试，设备测试不能直接替代该角色

**证据。** [contract.cjs](/Users/zhanglong/files/npmprogram/opencode_android_orchestrator/templates/automation/verification/contract.cjs:62) 要求启用单元测试并提供 `targetTests`；[collect.init.gradle](/Users/zhanglong/files/npmprogram/opencode_android_orchestrator/templates/automation/verification/collect.init.gradle:75) 要求每个 inventory target 是 `org.gradle.api.tasks.testing.Test`。设备任务已有能力发现、scope 和附加证据支持，不能说“完全不支持设备测试”；但它们不能直接充当该采集器的 RED/GREEN 目标。

`cctest` 已有真实 Espresso 界面流程测试：[IntelligentRoutingFlowTest.kt](/Users/zhanglong/files/program/cctest/app/src/androidTest/java/com/example/cctest/IntelligentRoutingFlowTest.kt:33)。Android 官方也将本地测试与 instrumented 测试区分为不同命令和结果路径。[Android 官方测试文档](https://developer.android.com/studio/test/command-line)

**影响。** 仅增加 BaseUnitTest 继承兼容，不能覆盖必须通过 Activity 导航、交互、XML 或 Compose UI 验收的全部需求。能提供真实 JVM 行为测试并附加设备证据的 UI 需求可能已可行；只有设备测试才能证明的变化仍存在明确的模型限制。

**修改建议。** 定义验证执行方式及各自证据协议：JVM、设备、必要的构建/lint 证据。对于设备主导需求，要明确设备选择、精确过滤、真实执行标识、用例身份、RED/GREEN、设备不可用与业务失败分类。不能为满足现有模型添加无关 JVM 测试，也不能将截图或构建成功当行为通过。JUnit5、参数化、Robolectric 和 Compose 分别标注已测范围；源码中已有 Jupiter 注解识别，不能将 JUnit5 一概标为不支持。

### R5 · 高：未定义工具链认证范围，尚不能判断 `cctest` 的实际组合可运行

**证据。** `cctest` 使用 [AGP 8.9.1、Kotlin 2.0.21](/Users/zhanglong/files/program/cctest/gradle/libs.versions.toml:2)、[本地 Gradle 9.4.1 ZIP](/Users/zhanglong/files/program/cctest/gradle/wrapper/gradle-wrapper.properties:4)、compileSdk 35。该 ZIP 在当前机器存在。`sourceCompatibility`/`jvmTarget` 为 11 是编译目标，不能当作运行 Gradle 的 JDK 版本。

AGP 8.9 官方兼容表列出 Gradle 最低/默认 8.11.1、JDK 17。这没有给出“Gradle 9.4.1 必然失败”的结论，也没有替插件的采集和守卫证明兼容。[AGP 8.9 官方兼容表](https://developer.android.com/build/releases/agp-8-9-0-release-notes)

原计划 P02-04 已要求记录 Gradle/JDK 等输入，这一点应保留。但“记录了版本指纹”与“该版本组合通过执行验证”是两件事；例如严格删除分析还依赖 [Gradle 内部动作类名](/Users/zhanglong/files/npmprogram/opencode_android_orchestrator/templates/automation/verification/build-graph.init.gradle:44)，需要跨版本验证。

**修改建议。** 增加明确的工具链表，区分已验证、探测可用但未认证、明确不支持。`cctest` 的实际组合必须占一行，覆盖发现、图分析、真实测试采集、守卫与恢复。预检解析真实 Gradle JVM、测试 JVM、SDK、wrapper 分发及项目属性；失败时先区分工程自身环境和插件适配问题。不能为取得通过而默默改项目 wrapper 或构建插件版本。

### R6 · 中：隔离工作区的环境输入传递仍需作为通用接入能力验收

**证据。** [project.cjs](/Users/zhanglong/files/npmprogram/opencode_android_orchestrator/templates/automation/verification/project.cjs:328) 会拒绝含非 `sdk.dir` 配置的 `local.properties` 进入隔离构建，且忽略文件不会自动复制。原计划主要关注构建输入摘要与 WordPress 恢复，对新工程的本地参数、私有依赖访问和多构建根环境准备没有独立验收。

**影响。** 工程在开发者原目录能构建，不代表隔离执行目录能获得同样环境。当前 `cctest` 的 `local.properties` 经脱敏检查只有 SDK 项，因此这条限制不是它当前的已知阻碍；其 wrapper 使用本机绝对分发路径，则必须在实际运行主机上检查可达性。

**修改建议。** 保留拒绝未知输入的边界，提供明确的环境声明与注入方式；普通构建参数与凭据分开处理，凭据不进入源码、合同正文或日志。把 SDK、本地 wrapper、私有仓库、嵌套 Android 根目录和恢复后的环境一致性纳入接入检查。已有兼容模式只放宽辅助任务名单，不解决环境传递问题。

## `cctest` 当前判定

| 项目 | 本次观察 | 可得出的结论 |
|---|---|---|
| 工程静态识别 | `:app`，Kotlin DSL，namespace/applicationId 均正确，`errors=[]` | 已通过静态识别 |
| 构建配置 | AGP 8.9.1 / Kotlin 2.0.21 / Gradle 9.4.1 / SDK 35 | 实际组合需执行验证 |
| 自动化安装 | 手工 V3 配置，无安装 manifest | 需要旧版接入迁移，不能直接当受管安装升级 |
| 源码与测试 | XML/ViewBinding；7 个 JVM 测试类；另有 AndroidJUnit4/Espresso 测试 | 应分别覆盖逻辑任务与界面任务 |
| 既有 JVM 报告 | 34 项，0 失败/错误/跳过，时间为 2026-08-19 | 仅历史事实，不是本次测试结果或 1.6.0 验收 |
| 环境文件 | SDK 项存在；本机 Gradle ZIP 存在；未读取输出凭据值 | 当前静态前提可见，不能替代构建结果 |
| 1.6.0 原生任务 | 本次未运行 | 暂不能声明已可完整自动编码 |

最低验收流程应当是：

1. 保存原工程分支/HEAD、未提交内容、旧安装文件与任务状态，在隔离副本验证手工 V3 迁移，明确冲突归属和恢复方案。
2. 以实际工程配置完成工具链与 Gradle 能力发现，确认 `:app` 的真实测试、构建、lint 和设备入口；这些任务名应来自探测，不能手工复制 WordPress 清单。
3. 验证既有 JVM 基线。按当前 AGENTS.md，人工执行本地基线命令使用独立的 `./gradlew testDebugUnitTest`。后续插件的受限任务、参数和证据采集调用应与仓库规则显式对齐，不能静默绕过。
4. 从现有 routing 逻辑选择一个明确、可测试的小行为需求，经原生 `/change` 生成 V9 合同并完成有效 RED、GREEN、独立 Review、本地集成及退出恢复。不能先手工实现业务再冒充自动化闭环。
5. 另设真实 UI 验收用例，验证设备证据路径；需要设备才能证明的行为先解决 R4，不能将纯逻辑任务成功扩展为全部 UI 能力已通过。
6. 对照原状态验证安装、分支、用户改动、任务证据、进程和工作区恢复。副本通过与原工程接入完成分别记录。

## 建议增加的支持矩阵

下面是新增验收要求，不是已经完成的能力声明。避免完整笛卡尔积，优先让每个代表样本覆盖多项差异。

| 样本/类型 | 必须覆盖的差异 | 最低证据 |
|---|---|---|
| `cctest` | 单应用、Kotlin DSL、版本目录、现代工具链、手工 V3 迁移、XML/ViewBinding | 迁移与恢复；JVM 行为任务完整闭环；UI/设备专项 |
| WordPress | 大型多模块、旧工具链、测试基类、复杂构建辅助任务 | 保留既有闭环；新增修改触及相关能力时复测 |
| 现代多模块 Android 样本 | application + library + JVM 依赖、`includeBuild(build-logic)`、自定义 source set | 能力发现及真实任务闭环；验证模块/测试边界 |
| 多 flavor/变体样本 | 多维 flavor、禁用变体、同名测试、不同测试资源 | 实际选择正确变体，不漏测、不扩大执行范围 |
| 嵌套 Android 构建 | Git 根与 Gradle 根不同、自定义 projectDir | 安装、执行、证据、恢复均解析同一构建根 |
| 测试方式样本 | 普通 JUnit4、Jupiter、Robolectric、参数化/动态身份、Espresso/Compose | 按声明支持的方式取得真实执行与精确身份；不支持项提前说明 |
| 环境及安装样本 | 全新安装、受管升级、手工安装；SDK/本地分发/必要环境参数 | 分类正确、迁移可恢复、输入可重建、不泄露凭据 |

平台和任务边界也必须写明：macOS/Linux/Windows 的支持状态、KMP/NDK/混合工程是否纳入、是否只支持有限文件数的小行为任务、构建配置修改是否需要独立流程。原生 Windows 或更复杂工程不能仅凭存在 `gradlew.bat` 就列为已支持。暂未认证的类型保持可诊断状态，并给出扩展计划；不能为凑齐“全部支持”而弱化验证。

## 对原计划的具体调整建议

| 编号 | 调整 | 对应原章节 | 完成标准 |
|---|---|---|---|
| G01 | 增加产品级支持范围与任务类型表 | 第 2 节、P00 | 明确哪些工程/验证方式必须成功、哪些需要专项接入 |
| G02 | 增加新工程接入与安装状态预检 | P01、P08 | 可区分 `cctest` 的手工 V3 和受管升级，迁移差异可审阅 |
| G03 | 扩充 included build 和多构建身份模型 | P02、P04 | convention plugin 样本通过；跨构建任务/证据不混淆 |
| G04 | 增加工具链及环境验证表 | P02、P06 | 实际版本组合、隔离环境和失败归因有证据 |
| G05 | 区分 JVM 与设备行为验证 | P05、P07 | UI 需求有适用的行为证据协议，不制造无关单测 |
| G06 | 将 WordPress 专项回归扩展为跨工程验收 | P09、第 8 节 | `cctest` 必过；其他代表样本按上表有对应证据 |
| G07 | 按样本记录真实执行和恢复 | P09、P10 | 包身份、合同、命令、用例结果、Review、集成和现场对比完整 |
| G08 | 分开维护历史完成与新增目标进度 | 第 1、4、11、14、15 节 | 原 55/55 保留；通用性工作另列待完成项，不能沿用原完成结论 |

建议优先顺序：先确认 G01/G02/G04 并在 `cctest` 副本打通逻辑任务，再完成 G03 的现代多模块样本和 G05 的设备行为路径，最后统一验收 G06–G08。过程继续保留测试真实性、独立 Review、合同封存、有限恢复及原工程保护。

另有一个低优先级文档同步项：原计划顶部仍写“未发布”，而 [npm 发布状态记录](orchestrator-fix-20261025-contract-policy/resume-20261026/npm-publication-status-20261027.json) 已是 `PUBLISHED_VERIFIED`、`latest=1.6.0`。应更新当前状态，并将此前“未发布”保留为当时的历史记录。

## 本次审核证据与范围

- 读取原计划、上次交付记录及插件 `1.6.0` 的能力发现、安装迁移、合同、测试采集和构建守卫源码。
- 对 `cctest` 执行只读静态检测 API，检查配置、测试结构和历史报告；对环境文件只做必要的脱敏检查。
- 查阅 Gradle/Android 官方资料，用于核对 included build、测试方式和 AGP 版本表；未据版本号推断未经运行证实的失败。
- 本轮仅新增这份审核报告，未修改原实施计划、插件、Android 产品代码或安装状态。未执行构建、安装、升级、业务任务、提交或发布。
