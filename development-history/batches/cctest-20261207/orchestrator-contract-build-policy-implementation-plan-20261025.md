# Orchestrator 合同与构建兼容机制优化实施计划

## 1. 文档状态与使用方式

| 项目 | 内容 |
|---|---|
| 创建日期 | 2026-10-25 |
| 当前阶段 | 已完成：本地 main 1.6.0；真实任务与恢复通过，未发布 |
| 实施进度 | 55 / 55 个工作项完成；11 / 11 个阶段完成 |
| 插件工程 | `/Users/zhanglong/files/npmprogram/opencode_android_orchestrator` |
| 规划源码基线 | `main`，`2d285f543417d1ac129654b7de791fce15cf049e`，版本 `1.5.0` |
| WordPress 工程 | `/Users/zhanglong/files/program/wordpresslocal/WordPress` |
| 审核依据 | [合同机制审核报告](orchestrator-audit-20261025-contracts/report.md) |
| 下一工作项 | 本次无剩余实施项；原工程升级或远程发布须后续明确指令 |
| 本文授权边界 | 用户已于 2026-10-25 明确授权按本文实施；仅完成有勾选且附证据的工作项 |

进度维护规则：

1. 每个工作项使用固定编号 `Pxx-yy`，完成后才将 `[ ]` 改成 `[x]`。
2. 阶段状态使用：`未开始`、`进行中`、`阻塞`、`待验证`、`完成`。
3. 实现完成但测试未通过时标记“待验证”，不能把所属阶段记为完成。
4. 勾选工作项时，在第 12 节填写提交、测试结果和证据路径；遇到阻碍，在第 13 节记录原因与解除条件。
5. 每次更新同步本节统计、阶段总表、当前下一工作项。进度按 55 个工作项计算，不把测试矩阵重复计入。
6. 后续需求改变时先更新第 14 节变更记录，标明受影响工作项和需要重新验证的证据。

## 2. 目标、范围与不变要求

本次包含五项相互配合的改进：

- 批准前发现构建任务图和测试框架的兼容问题。
- 增加构建任务放行名单开关，默认关闭严格校验；开启后使用精确放行策略。
- 支持工程级局部清理规则，并由合同引用本任务实际需要的子集。
- 将插件兼容失败、测试编写错误、临时环境问题和业务断言结果分开处理及计数。
- 支持保留历史证据的有限合同修订，以及独立 Review 后追加测试。

必须继续保留：

- 真实执行必要测试；编译或配置失败不能冒充有效 RED。
- 独立 Review，以及原有断言、合同、证据的完整性校验。
- 业务修改范围、测试范围、提交策略及进程所有权约束。
- 未经授权不执行远程推送，不把本地版本整理等同于发布。
- 已有任务、工作区修改和恢复记录不因升级被自动清除。

本计划不包含：业务功能重设计、默认扩大到全仓库测试、绕过审批回执、重写历史任务结果，以及自动发布 npm/GitHub。

## 3. 配置与兼容语义：实施中不得改变的约定

### 3.1 默认开关

拟在工程配置中增加以下字段；这是待实现接口：

```json
{
  "buildTaskAllowlistEnabled": false
}
```

| 情形 | 规定行为 |
|---|---|
| 新安装、新建任务，未显式开启 | 默认 `false` |
| `false`：兼容模式 | 所选入口自然触发的构建依赖、资源处理、Delete、clean 等辅助步骤不接受任务放行名单拦截 |
| `true`：名单模式 | 以工程级策略和合同选出的精确子集，检查任务、执行上下文、删除范围及阶段关系 |
| `false` 且名单不存在、过期或分析失败 | 输出诊断信息，不因此阻止正常辅助构建任务执行 |
| `true` 且必要授权缺失或失效 | 优先在批准前说明缺失项；执行中发现变化则保留现场并停止相应阶段 |
| 配置改变但任务已经批准 | 继续使用合同封存的模式，不能直接读取新配置扩大或收紧旧任务权限 |

“放行”不等于“主动运行”：关闭开关不允许代理额外追加 clean、清缓存、扩大测试套件或触发远程发布。它仅取消所选入口内部构建辅助任务的名单限制。

两种模式都继续检查实际 Test 任务及过滤器，不能借构建依赖扩大已批准测试范围。实现时必须拆开“测试边界检查”和“辅助构建任务名单检查”，避免关闭开关时一起删除质量门禁。

兼容模式不承诺对任意 Gradle 自定义代码提供安全沙箱；构建脚本自身会执行的辅助动作按工程既有流程运行。名单模式对无法确定的动作报告未知，不凭名称或 task 类型推断安全。

### 3.2 旧配置、旧合同与默认值

- 新版工程配置规范化时，缺省字段按 `false` 处理，并在新安装/升级生成结果中明确展示。
- 新生成合同必须显式封存实际模式，不能把缺省值留给执行时猜测。
- 旧合同没有新字段时保留旧执行语义，使用独立的 `legacyStrict` 兼容分支；它不是用户可设置的第三种模式。
- 升级不会把旧合同自动解释为兼容模式。旧任务切换需产生可追踪修订并完成相应授权。
- 已入队任务、尚未批准的旧草稿、新生成合同分别覆盖迁移测试；旧草稿变化后重新预览和确认。
- 新字段必须纳入合同摘要、预览、入队校验、委托匹配、执行及集成绑定，不能只影响界面文字。

### 3.3 四类记录分离

| 记录 | 作用 | 是否直接授予执行权限 |
|---|---|---|
| 构建分析报告 | 实际入口、依赖/finalizer、任务类型、删除范围、未知项、输入指纹 | 否 |
| 工程级放行策略 | 经过明确配置的允许规则和适用条件 | 作为新合同的权限来源 |
| 合同策略快照 | 本次模式、必要规则子集、阶段、策略摘要及预检结论 | 是，以正式合同授权为准 |
| 执行/修订证据 | 实际图、执行结果、版本关联、恢复动作和验证绑定 | 证明发生了什么，不反向创造授权 |

doctor 分析和策略应用分开：分析成功不能静默更改配置或生成宽泛授权。工程级策略确定后，新合同在其范围内自动选取必要规则，避免逐任务重复填写技术细节。

## 4. 阶段总表

| 阶段 | 内容 | 依赖 | 状态 | 完成数 | 负责人 | 提交/证据 |
|---|---|---|---|---|---|---|
| P00 | 基线与接口设计 | 无 | 完成 | 5/5 | Codex | [最终验收](orchestrator-fix-20261025-contract-policy/resume-20261026/report.md) |
| P01 | 配置开关与新旧协议兼容 | P00 | 完成 | 5/5 | Codex | [最终验收](orchestrator-fix-20261025-contract-policy/resume-20261026/report.md) |
| P02 | doctor 构建图分析与缓存 | P00 | 完成 | 5/5 | Codex | [最终验收](orchestrator-fix-20261025-contract-policy/resume-20261026/report.md) |
| P03 | 工程级策略与精确清理授权 | P01、P02 | 完成 | 5/5 | Codex | [最终验收](orchestrator-fix-20261025-contract-policy/resume-20261026/report.md) |
| P04 | 合同预检与执行守卫接入 | P01、P02、P03 | 完成 | 5/5 | Codex | [最终验收](orchestrator-fix-20261025-contract-policy/resume-20261026/report.md) |
| P05 | 测试框架兼容预检 | P00、P01 | 完成 | 5/5 | Codex | [最终验收](orchestrator-fix-20261025-contract-policy/resume-20261026/report.md) |
| P06 | 失败分类与恢复预算 | P01、P04、P05 | 完成 | 5/5 | Codex | [最终验收](orchestrator-fix-20261025-contract-policy/resume-20261026/report.md) |
| P07 | 合同修订与审核追加测试 | P04、P05、P06 | 完成 | 5/5 | Codex | [最终验收](orchestrator-fix-20261025-contract-policy/resume-20261026/report.md) |
| P08 | Planner、CLI、状态与文档 | P04、P05、P06、P07 | 完成 | 5/5 | Codex | [最终验收](orchestrator-fix-20261025-contract-policy/resume-20261026/report.md) |
| P09 | 综合回归与 WordPress 验证 | P01–P08 | 完成 | 5/5 | Codex | [最终验收](orchestrator-fix-20261025-contract-policy/resume-20261026/report.md) |
| P10 | 本地集成、清理与交付 | P09 | 完成 | 5/5 | 未分配 | [最终验收](orchestrator-fix-20261025-contract-policy/resume-20261026/report.md) |

可并行开展 P01、P02、P05；P00 必须先冻结共享接口和文件归属。P06/P07 的恢复协议在 P00 即设计，不能等守卫修完才发现旧任务无法继续。

## 5. 分阶段工作项

### P00：保存现场，冻结设计边界

- [x] **P00-01** 实施开始时重新记录插件分支/HEAD、用户改动、WordPress 分支/HEAD、安装完整性、doctor、服务/队列、lease、工作树和两个任务状态。审核时的状态仅作历史依据，不当作当前事实。
- [x] **P00-02** 建立独立插件修复分支/工作树及证据目录；明确现有未提交历史资料和 WordPress 测试/计划/合同的归属，保留原文件及摘要。
- [x] **P00-03** 定义失败分类、合同修订状态机和新旧合同模式解析表；规定修订与已有执行、Review、集成事务互斥，明确哪些证据可复用。
- [x] **P00-04** 冻结数据接口：分析报告、工程策略、合同快照、兼容诊断、分类预算、修订记录；增加新协议版本承载新语义，不把旧记录补成已批准。
- [x] **P00-05** 固化最小复现：Source Map 局部删除、已批准 lint 依赖、普通 clean 前缀任务、继承测试、准备预算耗尽、Review 补测试；记录修复前预期失败及实现分工。

涉及：审核报告、`src/queue/queue.ts`、`src/queue/delegation.ts`、合同/配置 schema、`src/trial/`。

完成标准：默认关闭开关、旧合同语义、修订授权和证据绑定均有明确设计；已有任务现场可恢复，未被修改或抢占。

### P01：配置开关与协议兼容

- [x] **P01-01** 在配置类型、schema、默认模板、安装/升级合并逻辑中加入 `buildTaskAllowlistEnabled`；新安装默认 false，升级保留已有显式选择。
- [x] **P01-02** 实现统一的有效模式解析器，覆盖新合同显式 false/true、旧合同缺省、旧草稿重新预览及无效字段；禁止使用当前配置覆盖封存合同。
- [x] **P01-03** 为新合同增加模式/策略绑定字段，扩展 schema 与运行验证；如果引入新合同版本，集中更新能力检测，避免 scattered version 判断产生相反默认值。
- [x] **P01-04** 将模式纳入摘要、批准文本、委托 grant、queue 持久化、worker 参数及集成事务；篡改模式必须使绑定校验失败。
- [x] **P01-05** 完成新安装、升级、缺省值、显式值保留、新旧合同并存、运行中修改配置的回归测试。

涉及：`templates/automation/config.schema.json`、`templates/automation/task-contract.schema.json`、`src/installer/adaptive-templates.ts`、`src/installer/upgrade.ts`、`src/config/`、`src/queue/queue.ts`、`src/queue/delegation.ts`。

完成标准：新合同默认兼容模式；旧合同仍执行旧限制；一个字段的变动不能静默改变已批准任务权限。

### P02：doctor 深度构建分析及缓存

- [x] **P02-01** 提取可由 doctor 与合同 preview 共用的任务图分析器，面向具体测试/构建入口和变体，记录依赖、finalizer、类型和辅助任务关系。
- [x] **P02-02** 增加可选深度分析接口：普通 doctor 只检查报告状态，深度分析采用明确入口、超时和资源预算。CLI 名称在实现时统一登记为新接口，不把本文示例当现有命令。
- [x] **P02-03** 提取 Delete 目标的真实路径、包含/排除模式、生成目录归属和额外动作；动态 Provider 或自定义动作无法确定时记录 unknown，不能把空文件集合当作安全证据。
- [x] **P02-04** 建立缓存指纹与失效规则，覆盖入口/参数/变体、Gradle/JDK、构建脚本、settings、wrapper、buildSrc/convention plugin、版本目录及会改变图的环境参数；报告缺失与解析失败可辨识。
- [x] **P02-05** 验证分析不执行所选任务动作、不调用 clean；同时记录配置阶段的缓存/依赖访问，验证超时和异常退出能保留诊断。对支持范围外的构建明确报告能力缺口。

涉及：`src/doctor/index.ts`、`src/cli.ts`、`src/installer/gradle-verification.ts`、`src/installer/capabilities-script.ts`、`src/installer/project-capabilities.ts`，新增共用图分析模块及 schema。

完成标准：能识别 WordPress Source Map finalizer；缓存有效时可复用；分析不成功在兼容模式下不形成名单阻塞，也不能误报为已验证。

### P03：工程级放行策略

- [x] **P03-01** 定义项目策略文件及 schema：精确任务路径、任务类型、允许入口/变体、依赖或 finalizer 关系、删除根目录、文件模式、策略版本、输入指纹及规则来源。
- [x] **P03-02** 从分析报告生成建议策略，区分普通构建依赖、局部生成文件清理、模块 clean、未知动作；增加独立的策略应用/更新接口，避免 doctor 检查时隐式授权。
- [x] **P03-03** 支持 WordPress 场景：允许对应变体 Source Map 任务仅清理生成 assets 中的 `**/*.bundle.map`；不自动扩展到所有 Delete、所有变体或任意目录。
- [x] **P03-04** 完成路径规范化、符号链接和根目录边界校验；名单模式下拒绝无法确认的删除范围、仓库外路径、共享缓存和越界规则。模块 clean 独立记录，只有被合同明确选择或授权为必要依赖时可运行。
- [x] **P03-05** 将策略文件纳入安装/升级保护、快照、配置摘要及恢复流程；定义人维护策略与机器生成报告的位置和职责，验证升级不覆盖用户规则。

涉及：工程策略新模块、`src/installer/`、安装 manifest/doctor、`templates/automation/verification/project.cjs`、配置验证与 protectedPaths。

完成标准：建议和授权分离；精确规则可持久化和迁移；改变规则或相关输入会触发新合同预检，已有合同权限不变。

### P04：合同预检与运行守卫

- [x] **P04-01** preview 结合所选入口、缓存报告和工程策略输出有效模式、必要辅助任务及缺失项；名单模式无法执行的合同必须在正式批准前报告原因。
- [x] **P04-02** 兼容模式取消 Delete 类型、clean 名称和辅助任务不在名单的阻塞；没有策略文件、报告过期或未知辅助动作时也不能偷偷退回严格模式。
- [x] **P04-03** 名单模式封存必要规则子集及阶段依赖闭包；解决“合同批准了 lint，但测试阶段依赖它仍被拒”的问题，必要时在预览时调整阶段授权。
- [x] **P04-04** 运行时核对实际图与合同；名单模式检查删除范围和任务动作变化，两种模式继续限制 Test 任务/过滤器、额外测试套件及未授权的主动命令。
- [x] **P04-05** 覆盖主构建、RED、GREEN、Review、集成、恢复的全部 Gradle 调用入口；验证同一合同在各阶段和服务重启后使用同一模式。

涉及：`bounded-scope.cjs`、`bounded-execution.cjs`、`bounded.init.gradle`、`inventory.cjs`、`src/queue/queue.ts`、`src/queue/tools.ts`、执行命令守卫。

完成标准：兼容模式下复现任务不再因辅助清理被挡；名单模式局部清理能过、越界操作被拒；真实测试边界没有被开关一并关闭。

### P05：测试框架兼容预检

- [x] **P05-01** 在规划预检中识别拟修改区域的测试惯例：普通 JUnit、BaseUnitTest 继承、Robolectric、参数化/动态用例和测试资源；区分已支持与无法静态确认。
- [x] **P05-02** 保留 snapshot 对未修改测试的保护；新增继承测试不能仅因冒号/extends 直接判定越界。分析父类、注解、fixture 和用例身份来源。
- [x] **P05-03** 对静态检查不能建立身份的情况提供受限运行发现或执行基线策略，在合同中明确授权范围；不扩大到整模块测试，不要求代理复制或删除标准测试基类。
- [x] **P05-04** 将规划预检结论与实际新增测试绑定；尚不存在的测试只能给出模式兼容判断，不能声称已完成运行发现。实际结构变化时走分类诊断和有限修订。
- [x] **P05-05** 验证继承不含测试方法、继承包含测试方法、参数化实例、普通 Robolectric、空基线与已有跳过用例；防止漏测继承方法、改变已有断言或制造虚假身份。

涉及：`baseline-snapshot.cjs`、`inventory.cjs`、`collect.init.gradle`、`contract.cjs`、Planner 模板和 preview 元数据。

完成标准：项目常规继承写法有受支持路径；无法确认的情况提前说明；兼容模式开关不会绕过测试真实性校验。

### P06：失败分类、预算与恢复

- [x] **P06-01** 建立结构化分类：构建/策略/框架兼容、测试准备错误、可重试临时环境故障、业务断言结果、证据或所有权异常；由工具事实分类，模型文本不能自行改变类别。
- [x] **P06-02** 分离准备修正、环境重试、兼容诊断/修订预算；兼容失败不扣测试编写次数，但仍消耗总时限和独立有限预算。同一输入的确定性失败不自动重复执行。
- [x] **P06-03** 扩展 RED 成立之前的恢复入口，覆盖已保存 baseline、未生成 red.json 的状态；修复后可通过正式事务继续，不要求删除 baseline 或重建 ledger。
- [x] **P06-04** 保留历史尝试的原始分类和计数；需要纠正旧分类时追加带原因的复核记录，通过修订决定可用余额，不覆盖旧文件。重启、重试和换版本不能绕过总预算。
- [x] **P06-05** 验证本次“两次未运行测试即耗尽准备次数”场景、环境故障恢复、未知失败停止、重复恢复请求幂等、期限耗尽及恢复中进程中断。

涉及：`templates/automation/verification/recovery.cjs`、`inventory.cjs`、`src/queue/queue.ts`、`src/queue/progress.ts`、恢复脚本及 stage-recovery 状态。

完成标准：失败有可理解的类别和下一步；修复兼容问题可以有界继续；不会以无限重试、重置历史或降低验证要求掩盖失败。

### P07：合同修订与 Review 追加测试

- [x] **P07-01** 实现修订事务：固定原合同版本、候选、工作区与证据摘要；记录修订原因、差异、授权来源、影响分析和新版本。活跃执行或未完成集成事务不能并行修订。
- [x] **P07-02** 划分可预先授权的有限修订与必须重新批准的扩展；范围内追加测试、兼容策略调整按封存政策处理，扩大模块/删除权限/产品要求/提交策略必须明确新授权。
- [x] **P07-03** 增加 Review 补测试路径：保留旧测试和断言，追加独立补充证据；新行为测试验证原始基线上的有效 RED，保留行为测试验证基线结果，再在候选上运行 GREEN。
- [x] **P07-04** 按依赖失效重跑：合同摘要、模式、测试、图、候选输入变化时使相应证据失效；只复用绑定仍成立的证据，不能跨候选或跨测试集合冒认通过。
- [x] **P07-05** 验证修订中断恢复、旧版本不可再次执行、新旧审批不可混用、追加测试上限、原断言弱化拒绝及最终重新独立 Review；修订链能够回溯到原任务。

涉及：`src/queue/{queue,approvals,tools,presentation,delegation}.ts`、`contract.cjs`、`inventory.cjs`、`resume-review-fix.sh`、`submit-review.sh`、证据 schema。

完成标准：合理补测和兼容修订能够完成，原历史保留；任何修订都不能悄悄改变验收要求或使用旧审批扩大权限。

### P08：Planner、CLI、状态及文档

- [x] **P08-01** 更新 Planner 和 `/change` 工作流：用户保持产品描述，插件自动识别工程惯例、选择验证入口、带入模式并执行批准前兼容检查。
- [x] **P08-02** 更新方案/合同确认展示，优先显示产品范围、实际模式、测试范围、提交策略和实质权限差异；完整技术记录可查看，不要求用户逐个填写构建辅助任务。
- [x] **P08-03** 更新 doctor/queue/status：展示分析是否过期、失败类别、各预算余额、修订版本、可恢复动作及后续任务等待原因；区分“服务运行”与“任务执行”。
- [x] **P08-04** 更新 README、QUEUE、TROUBLESHOOTING、LOCAL-TRIAL、配置示例及 CHANGELOG；统一标记默认 false、旧合同保持原语义、严格模式启用方法与修订规则。
- [x] **P08-05** 验证 CLI 帮助、JSON 输出、工具响应大小、分页证据和用户确认内容一致；不存在文档声称支持但运行时仍拒绝的开关/恢复路径。

完成标准：用户可用简短产品需求发起任务；查看状态即可理解等待或阻塞原因；切换模式的效果清楚且不依赖隐含默认值。

### P09：综合验证与 WordPress 回归

- [x] **P09-01** 完成第 8 节测试矩阵、构建和受影响测试；涉及合同、队列、安装、恢复的横向变更完成完整 Node 套件，再运行专门 Gradle 集成用例。
- [x] **P09-02** 提交候选源码、冻结本地包、保存版本/HEAD/SHA-256/SHA-512，并通过官方安装接口验证配置迁移及包内容完整性；禁止直接修改冻结包或安装目录。
- [x] **P09-03** 在独立 WordPress 副本或专用验证环境中复现主模块任务图，分别验证默认放行和名单精确放行；沿用真实工程构建脚本，不在原工程修改守卫使测试通过。
- [x] **P09-04** 通过原生 `/change` 完成与本次故障相关的最小任务，核验真实 RED/GREEN、Review、范围内构建、集成提交、退出及恢复；验证继承测试和修订补测链路，不能仅凭 doctor 通过宣布完成。
- [x] **P09-05** 演练当前搜索清空任务的“RED 前受阻＋历史两次尝试”恢复以及后续评论任务的调度连续性；优先在隔离环境重现等价状态。是否升级并恢复原工程现有任务单独记录授权范围，不能默认重跑或改写它们。

真实验证预算建议：最多 3 个冻结候选，每个候选最多 1 个原生业务任务；每轮设置固定执行及收尾期限。模式差异、负例和预算边界优先通过隔离 fixture 验证，避免用多个完整 WordPress 构建替代针对性回归。

完成标准：报告区分单元/集成/真实业务验证；原 WordPress 的已有任务与修改保留，安装及工作区状态对比有证据；若只完成隔离验证，明确原任务尚未恢复。

### P10：本地集成与交付

- [x] **P10-01** 独立审查最终差异与全部验收项，核对默认模式、新旧兼容、授权传播、证据完整性及恢复链；不得用测试通过代替代码审查。
- [x] **P10-02** 将候选版本整理为未占用、无倒退的三段数字正式本地版本；同步 package/lockfile/当前文档和断言，执行版本、升级及打包检查，保留原候选身份。
- [x] **P10-03** 将已验证提交合入插件本地 main；只处理本次改动，既有历史资料修改保持原状。若无法在保留用户改动的前提下合入，记录阻碍，不 stash/reset 清理用户内容。
- [x] **P10-04** 验证合入关系，移除本次干净临时工作树和已合入开发分支；保留 WordPress 验证分支及证据，核验相关进程、安装事务和占用的最终状态。
- [x] **P10-05** 更新计划完成数、交付报告和使用说明，写明本地版本/提交、测试范围、已知限制、原任务状态和证据位置。npm 发布、GitHub 推送由后续明确发布指令另行执行。

完成标准：实现、验证、本地集成、证据和说明均已交付；没有把未执行的发布或未恢复的任务标记为完成。

## 6. 建议的数据与恢复约束

接口名称在 P00 最终冻结，下面规定必须携带的信息，不要求照搬为现有 JSON 字段。

| 对象 | 必备信息 |
|---|---|
| 分析报告 | schema、工程/构建根、入口及参数、变体、图节点/边、删除目标模式、unknown 原因、输入指纹、生成时间、耗时与退出结果 |
| 工程策略 | schema、版本、规则 ID、精确任务、入口/阶段条件、允许删除根与模式、来源、关联分析指纹 |
| 合同构建策略 | 显式开关、工程策略摘要、选取的规则、阶段安排、兼容结论；兼容模式不强制依赖名单存在 |
| 失败记录 | task/version/run/attempt、阶段、结构化类别、原始退出码、是否执行到测试、预算扣除类型、原因及证据摘要 |
| 修订记录 | 原/新合同摘要、原因、批准来源、候选/工作区指纹、保留证据、失效证据、需重跑阶段、状态和期限 |

建议新增的有限预算与既有总时限绑定：兼容修订上限初始为 2，Review 追加测试修订上限初始为 1；最终值在 P00 根据原有字段兼容性固化。它们不能重置总执行时限、准备错误次数或环境重试记录。

修订只对明确变更触发重新验证；确定性失败在输入不变时不自动重试。对旧合同升级模式或增加删除授权，需要正式修订，不支持手工改 queue.json、生改合同或删除 evidence。

## 7. 实施拆分与提交建议

| 批次 | 对应阶段 | 可独立评审的产出 |
|---|---|---|
| A | P00、P01 | 模式规范、协议字段、默认值与旧合同兼容 |
| B | P02、P03 | 图分析、缓存、精确工程策略及安装迁移 |
| C | P04 | 合同预览、两种模式的执行闭环 |
| D | P05、P06 | 测试框架兼容、分类预算及 RED 前恢复 |
| E | P07 | 版本化修订、追加测试与证据继承 |
| F | P08、P09、P10 | 用户入口、真实验证及本地交付 |

各批次先补必要复现/回归，再实现，通过对应测试后提交。跨批次接口变化必须同步调用方和 schema；不能只发布关闭守卫的半成品并声称整套方案完成。

## 8. 验证矩阵

以下全部属于最终验收，执行时填写“结果”和“证据”。`未执行`不能当通过，环境不具备时标记阻塞及替代验证的边界。

| ID | 场景 | 预期结果 | 结果 | 证据 |
|---|---|---|---|---|
| V01 | 新安装缺省开关 | 新配置 false，新合同显式兼容模式 | PASS | [rc2-package-tests.log](orchestrator-fix-20261025-contract-policy/resume-20261026/rc2-package-tests.log) |
| V02 | 升级已有显式 true/false | 保留原选择，安装一致性通过 | PASS | [rc2-package-tests.log](orchestrator-fix-20261025-contract-policy/resume-20261026/rc2-package-tests.log) |
| V03 | 旧合同缺少新字段 | 保留旧守卫语义，不静默放松 | PASS | [templates-final.log](orchestrator-fix-20261025-contract-policy/resume-20261026/templates-final.log) |
| V04 | 执行中改变工程配置 | 已批准合同模式不变；变更绑定可诊断 | PASS | [final-focused.log](orchestrator-fix-20261025-contract-policy/resume-20261026/final-focused.log) |
| V05 | 兼容模式＋无名单＋Source Map Delete | 所选测试图不因名单缺失或 Delete 类型被拒 | PASS (real graph) | [wordpress-policy-results.json](orchestrator-fix-20261025-contract-policy/resume-20261026/wordpress-policy-results.json) |
| V06 | 兼容模式＋正常 clean 依赖 | 允许依赖执行，不额外主动追加 clean | PASS (real Gradle) | [build-policy-boundaries-2.log](orchestrator-fix-20261025-contract-policy/resume-20261026/build-policy-boundaries-2.log) |
| V07 | 名单模式＋精确局部清理规则 | 必要任务通过，只覆盖批准的生成文件范围 | PASS (real Gradle) | [build-policy-boundaries-2.log](orchestrator-fix-20261025-contract-policy/resume-20261026/build-policy-boundaries-2.log) |
| V08 | 名单模式＋未授权清理/扩大删除范围 | 批准前或运行复核时阻断，原因明确 | PASS (negative cases) | [build-policy-boundaries-2.log](orchestrator-fix-20261025-contract-policy/resume-20261026/build-policy-boundaries-2.log) |
| V09 | 名单模式＋符号链接/根目录越界 | 不可借路径别名扩大授权 | PASS (negative cases) | [build-policy-boundaries-2.log](orchestrator-fix-20261025-contract-policy/resume-20261026/build-policy-boundaries-2.log) |
| V10 | 普通任务名以 clean 开头但无删除 | 不仅凭名称判为清理；名单模式按实际规则校验 | PASS (real Gradle) | [build-policy-boundaries-2.log](orchestrator-fix-20261025-contract-policy/resume-20261026/build-policy-boundaries-2.log) |
| V11 | 已批准 lint 是测试依赖 | 阶段闭包可表达并执行；不能仍按顶层命令误拒 | PASS (real Gradle) | [build-policy-boundaries-2.log](orchestrator-fix-20261025-contract-policy/resume-20261026/build-policy-boundaries-2.log) |
| V12 | 额外 Test 套件或不同过滤器被依赖引入 | 两种模式都继续执行测试范围约束 | PASS (negative cases) | [build-policy-boundaries-2.log](orchestrator-fix-20261025-contract-policy/resume-20261026/build-policy-boundaries-2.log) |
| V13 | 图缓存命中/脚本或环境输入变化 | 有效缓存复用，变化时失效并说明原因 | PASS | [full-suite-frozen-rc1.log](orchestrator-fix-20261025-contract-policy/resume-20261026/full-suite-frozen-rc1.log) |
| V14 | 分析超时、unknown 动作、报告损坏 | 不伪报通过；兼容模式不因名单分析失败阻塞辅助任务 | PASS | [full-suite-frozen-rc1.log](orchestrator-fix-20261025-contract-policy/resume-20261026/full-suite-frozen-rc1.log) |
| V15 | 新增 BaseUnitTest 继承测试 | 有受支持身份发现方式，不要求去除基类 | PASS (WordPress rc1) | [native-rc1/task-result.json](orchestrator-fix-20261025-contract-policy/resume-20261026/native-rc1/task-result.json) |
| V16 | 父类已有测试、参数化/动态身份 | 不漏测、不捏造；范围不支持时批准前说明 | PASS (scoped support) | [framework-tests-final.log](orchestrator-fix-20261025-contract-policy/resume-20261026/framework-tests-final.log) |
| V17 | 未修改旧继承测试、Robolectric、fixture | 保持原验证能力，不引入新误报 | PASS (source + Gradle) | [real-gradle-inventory.log](orchestrator-fix-20261025-contract-policy/resume-20261026/real-gradle-inventory.log) |
| V18 | 兼容失败后再遇到测试准备错误 | 分开扣预算，旧尝试仍可追溯 | PASS | [legacy-two-attempts-2.log](orchestrator-fix-20261025-contract-policy/resume-20261026/legacy-two-attempts-2.log) |
| V19 | 业务断言失败/编译失败/网络失败 | RED 含义准确，分类与恢复行为不同 | PASS | [stage-recovery-timeout-rerun.log](orchestrator-fix-20261025-contract-policy/resume-20261026/stage-recovery-timeout-rerun.log) |
| V20 | 同输入重复恢复、服务重启、期限耗尽 | 请求幂等，不重置预算、不无限重试 | PASS | [revision-interruption-followup-2.log](orchestrator-fix-20261025-contract-policy/resume-20261026/revision-interruption-followup-2.log) |
| V21 | baseline 已存在且 red.json 不存在 | 正式修订/恢复可继续，不删历史证据 | PASS | [revision-interruption-followup-2.log](orchestrator-fix-20261025-contract-policy/resume-20261026/revision-interruption-followup-2.log) |
| V22 | Review 要求追加边界测试 | 有限补测、验证新证据、重新独立 Review | PASS (queue fixture) | [supplemental-queue.log](orchestrator-fix-20261025-contract-policy/resume-20261026/supplemental-queue.log) |
| V23 | 修改原断言、扩大模块、跨候选复用 | 被拒或要求新授权，不能冒用原结果 | PASS (negative cases) | [templates-final.log](orchestrator-fix-20261025-contract-policy/resume-20261026/templates-final.log) |
| V24 | 修订中断、重复批准、旧合同再次执行 | 原子恢复；旧版本不重复运行；批准不跨版本混用 | PASS (interruption case) | [revision-interruption-followup-2.log](orchestrator-fix-20261025-contract-policy/resume-20261026/revision-interruption-followup-2.log) |
| V25 | 默认/名单模式真实 WordPress 图 | 两种模式符合各自语义，保留实际命令与日志 | PASS (dry-run only) | [wordpress-policy-results.json](orchestrator-fix-20261025-contract-policy/resume-20261026/wordpress-policy-results.json) |
| V26 | 原生业务任务全流程 | COMPLETED＋有效 RED/GREEN＋Review APPROVED＋本地集成提交 | PASS（rc.2 原生业务及自动恢复） | [business-acceptance.json](orchestrator-fix-20261025-contract-policy/resume-20261026/native-rc2-ready/business-acceptance.json) |
| V27 | 搜索清空等价受阻状态及后续任务 | 有界恢复、工作区释放后正常推进，不抢占 lease | PASS (recovery and scheduler reservation) | [legacy-followup-final-2.log](orchestrator-fix-20261025-contract-policy/resume-20261026/legacy-followup-final-2.log) |
| V28 | 安装升级/恢复及包级检查 | 配置、manifest、文件、实际 host/worker 包身份一致 | PASS（rc.2 原生业务及自动恢复） | [business-acceptance.json](orchestrator-fix-20261025-contract-policy/resume-20261026/native-rc2-ready/business-acceptance.json) |

优先复用并扩展现有测试：`bounded-intake.test.mjs`、`bounded-execution.test.mjs`、`bounded-verification.test.mjs`、`bounded-queue.test.mjs`、`bounded-gradle.integration.mjs`、`baseline-snapshot.test.mjs`、`inventory-evidence.test.mjs`、`stage-recovery.test.mjs`、`queue-recovery.test.mjs`、`queue-review-continuity.test.mjs`、`supplemental-evidence.test.mjs`、doctor/安装/升级测试。

测试命令在插件源码工程执行：先 `npm run build`，再按实际变更运行受影响 Node 测试；横向集成后执行 `npm test`。Gradle `.integration.mjs` 不属于默认 `tests/*.test.mjs` 套件，需单独列入验证记录。无需为纯文档更新运行 Android 构建。

## 9. WordPress 现场保护和恢复安排

审核时观察到：搜索清空任务受阻，评论复制任务等待；原工作区保留测试、合同和计划。实施时必须重新读取现场，不能根据此描述直接终止进程、切分支或恢复任务。

优先使用独立副本/验证工作区完成新包验证。只有明确属于本次恢复范围时，才在原工程暂停调度、升级和修订任务；按顺序保存现场、确认无活动执行、使用官方安装事务、复核安装、创建修订、取得有效授权、请求恢复。

原搜索清空任务不得通过下面方式“修复”：删掉前两次 RED 尝试、手动增加预算、直接修改 sealed 合同、删除工作区 lease、人工提交业务代码冒充自动集成。

工程级开关默认 false 不自动改变这两个历史合同。要让旧任务使用新模式，必须走 P07 的版本化修订。验证新功能、恢复旧业务任务、发布新版是三个分别记录的交付状态。

## 10. 回滚与异常处理

- 新分析器失败：保留报告与错误；兼容模式继续原构建路径，名单模式在授权无法确认时停止，不把 unknown 自动变成允许。
- 合同修订失败：保留原合同及候选，回到可诊断状态；未完成的新版本不能入队执行。
- 安装升级失败：通过官方事务恢复 manifest、受管文件与策略，不用单纯 git checkout 代替安装恢复。
- 新版本无法完成真实回归：保存冻结包、失败日志和原现场对比，停止继续放宽规则，不报告为已完成。
- 原工程有非本任务改动或其他活跃操作：保留并隔离，记录阻碍及归属；不自动清理用户现场。
- 合入本地 main 受用户未提交资料影响：保留已验证分支及证据，不能为满足收尾而重置用户内容。

## 11. 最终交付清单

最终完成必须具备：默认开关生效、名单模式精确授权、旧合同兼容、doctor 预检与缓存、测试框架兼容路径、分类恢复预算、有限修订和补测、CLI/文档、自动化及真实验证证据、本地集成和现场对比。

交付报告至少列出：源码与版本、候选摘要、合入 SHA、测试通过/失败/跳过数、真实任务 ID、实际 Gradle 入口、RED/GREEN/Review/集成结果、原 WordPress 状态、临时开发资源清理结果、未完成项和明确限制。

若只完成其中一批，按实际阶段报告，不能用“开关已加上”代表整个优化计划已完成。

## 12. 实施进度记录

实施时在本表追加记录，不覆盖之前的验证结论。

| 日期时间 | 工作项 | 状态变化 | 完成内容/决定 | 提交或制品 | 验证及证据 | 下一步 |
|---|---|---|---|---|---|---|
| 2026-10-25 | 计划编写 | 文档已创建 | 整理四项机制优化与默认关闭名单开关；55 个工作项，28 项验证场景 | 无代码提交 | 依据既有审核和源码只读检查；本轮未运行实施测试 | 等待后续实施指令，从 P00-01 开始 |

后续每条记录至少包含一个工作项编号；“测试通过”需写具体套件、命令和日志路径；“未测”说明原因。完成阶段时同步第 4 节总表。

## 13. 阻碍与待决事项

这里记录设计阶段需落实的具体决策和实施中遇到的阻碍，不表示本次已发现新的运行故障。

| 编号 | 事项 | 解决阶段 | 当前状态 | 解除条件 |
|---|---|---|---|---|
| D01 | 新配置/合同字段与协议版本号 | P00、P01 | 已实施并验证 | 集中解析规则和迁移测试确定，旧语义不变 |
| D02 | 工程策略及分析报告存放位置、安装保护方式 | P00、P03 | 已实施并验证 | 人维护授权与机器报告分离，升级/恢复可验证 |
| D03 | Gradle 动态删除目标、自定义动作、跨版本 API 支持范围 | P02、P03 | 已实施并验证 | 明确 supported/unknown，真实图与负例验证通过 |
| D04 | 新增/继承测试身份的受限发现与基线执行方式 | P05 | 已实施并验证 | 不扩大用例范围且能验证真实身份 |
| D05 | RED 前恢复和修订的预算/证据状态机 | P00、P06、P07 | 已实施并验证 | 旧尝试保留、幂等与中断恢复测试通过 |
| D06 | 原 WordPress 当前任务是否纳入实际升级恢复 | P09 | 原工程不纳入；仅隔离等价验证 | 实施时确认当前现场及授权范围，不能由计划文本推断已执行 |

## 14. 方案变更记录

| 日期 | 变更 | 影响范围 |
|---|---|---|
| 2026-10-25 | 首版：纳入兼容预检、精确清理、分类预算、有限修订/补测；增加默认 false 的构建任务名单开关 | P00–P10；当前仅计划，不实施 |


### 2026-10-25 实施记录（P00-01、P00-02）

基线和原版 doctor 均成功；`original-baseline.json` 中 installation.ok=true，`original-doctor.json` 中 ok=true。原 WordPress HEAD 为 7f4781706cf279aa2eacd8f4948f8e9564617fbd，搜索任务 ABORTED、评论任务 CANCELLED；本次不重跑它们。插件 main 为 2d285f5，用户历史资料修改的路径/摘要保存在 `preexisting-source-files.json`。已建立 `fix/1.6.0-contract-policy` 独立工作树，全部证据位于 [批次目录](orchestrator-fix-20261025-contract-policy/)。下一步冻结接口并实现 P01；尚未完成任何新功能验证。

P00-03、P00-04：接口与互斥/证据失效状态机已记录于 [design.md](orchestrator-fix-20261025-contract-policy/design.md)。新合同协议 V9；兼容修订上限 2，补测上限 1，不延长原期限。实现和验证仍未完成。

### P01 完成记录

P01-01–P01-05：新增默认 false 配置、升级保留显式选择、V9 显式封存策略、旧合同 legacyStrict、摘要/确认文本/委托匹配和执行参数绑定。`npm run build` 通过；`node --test --test-concurrency=4 tests/contract-build-policy.test.mjs tests/bounded-intake.test.mjs tests/adaptive-templates.test.mjs tests/upgrade.test.mjs` 39/39 通过，见 [p01-tests.log](orchestrator-fix-20261025-contract-policy/p01-tests.log)。工程策略升级不覆盖已有文件。真实 Gradle 构建图正反例首轮通过，见 [build-policy-gradle.log](orchestrator-fix-20261025-contract-policy/build-policy-gradle.log)；P02–P04 全部验收尚未完成。未打包、未升级原 WordPress、未合入 main。

### 构建策略、框架预检和 RED 前恢复进展

P02-01/02/04、P03-01/02/04/05、P04-01/02：已实现共享图分析、doctor 显式入口/深度模式、缓存状态、精确规则、建议与显式 apply、路径边界和项目策略摘要校验。`build-policy-unit.log` 4/4 通过，真实 Gradle 首轮 1/1 通过；动态动作、全部阶段及真实 WordPress 验收尚未完成。P05-01/02：提交快照预检和 V9 继承方法解析已接入，父类缺失/歧义/动态身份仍拒绝静态映射。`p05-progress-tests.log` 44/44 通过。P06-01/03：新增兼容分类和正式 RED 前恢复分支；[pre-red-recovery.log](orchestrator-fix-20261025-contract-policy/pre-red-recovery.log) 1/1 队列回归通过，完整 fixture 链路完成，baseline 字节、历史尝试和总截止时间保留。P06-02/04/05 的全部预算、历史复核和中断验收仍未完成。所有代码仍在隔离工作树，未冻结候选、未合入 main、未改动原 WordPress。

### 2026-10-26 续接记录（P02–P09）

本轮沿用隔离修复工作树，证据追加到 [resume-20261026](orchestrator-fix-20261025-contract-policy/resume-20261026/)。原 WordPress 安装检查退出 0、installation.ok=true，原版 doctor 通过；原任务仍为 COMPLETED / ABORTED / CANCELLED，未重跑、未升级。

- P02-03/05、P03-03、P04-03/04：真实 Gradle 正负例通过（`build-policy-boundaries-2.log`），覆盖空生成目录、精确模式、lint 依赖、clean 前缀、替换/追加 Delete 动作、Provider、符号链接及额外 Test。补充生成目录归属检查。WordPress 副本 210 节点图在 compatible/allowlist 两种模式均返回 0，Source Map 仅匹配生成 assets 的 `**/*.bundle.map`（`wordpress-policy-results.json`）；这些是 dry-run，未冒称运行了业务测试。
- P05-03/04/05：`framework-tests-final.log` 16/16 通过；受限运行身份发现、继承既有方法、不改父类、GREEN 身份完整性、runner class literal、typed constructor、普通 Robolectric 源码形态均有回归。参数实例/跳过/空基线继续沿用 `test-inventory.test.mjs` 覆盖，真实 Gradle 参数实例回归也在运行。`wordpress-framework.json` 用真实 BaseUnitTest 源码确认映射，并明确 testsExecuted=false。
- P07-01/02/03/04：`revision-queue-3.log` 完成兼容修订 → 归档 → 新 RED/GREEN → Review → 自动本地集成；`supplemental-queue.log` 完成独立 Review 后预授权追加行为测试的同等闭环。修复隔离 abort 误读原工程合同的缺陷，封存旧候选、测试、证据和截止时间。补测仅允许追加，不能改写旧断言。中断/预算边界仍继续验收，尚不勾选 P07-05。
- P08-01/02/04：Planner 与 /change 使用 V9；确认文字展示模式、修订和累计诊断上限；更新 README、QUEUE、TROUBLESHOOTING、LOCAL-TRIAL、CHANGELOG。完整 CLI/状态响应验证尚在继续。
- 首轮全量 `full-suite.log`：478/484 通过，6 项为本轮模板/协议更新后的静态清单、摘要、文件数量断言；已修正断言，并启动 `full-suite-2.log`。源码后续发现的真实 BaseUnitTest 解析边界另有上述聚焦回归。不能将仍在运行的全量测试记为通过。
- 尚未冻结候选、尚未执行原生业务任务、尚未合入 main 或发布。原插件 main 中的历史资料修改保持原样。

### 2026-10-26 方案细化（P06、P07）

历史失败只追加工具依据的复核记录，不修改原 evaluation。明确批准的兼容修订可新增至多 2 次诊断额度，累计已用次数保留，批准文字展示累计上限；最多 2 次兼容修订，重启/同版本重试不会新增额度，原准备/环境预算及总截止时间不变。这落实“通过修订决定可用余额”，避免两次历史兼容失败仍被新合同立即挡死。范围内补测预授权不会新增兼容诊断额度。该细化正在通过 `legacy-two-attempts.log` 验证，未通过前不勾选 P06 的对应工作项。

## 15. 最终交付记录（2026-10-27）

本地 main **1.6.0 / 044850b1ea6b62cc66c4ac5c7a738a5fd57885b9**。本次临时分支及 source 工作树已清理；既有 50 个用户资料文件摘要保持一致。原工程未升级、原任务不重跑，未 npm 发布或远程推送。

最终完整 Node 回归 493 项：492 通过、1 项新增后续调度 fixture 声明错误。修正其明确的 legacy fallback 原因与 humanApproval 策略后，相同用例独立 1/1 通过。没有把已加载旧测试文件的完整运行伪报为一次 493/493；原始失败和复测均保留。版本整理 43/43、main 构建通过，main 运行时代码与实跑 rc.2 相同。P09-01 按“完整套件执行＋失败定位修正＋受影响复测”验收。

rc.2 原生任务 TASK-HOST-CASE-POLICY-RC2-20261026：RED 7 项中 2 项预期断言失败、GREEN 7/7、0 跳过、独立 Review APPROVED，聚焦测试、assembleWordpressDebug 和集成检查通过；集成 fe0a529b6432a08feaa6249573908a7788441ca9。driver VERIFIED / COMPLETED / error=null，副本自动恢复成功。

P00-05、P04-05、P06、P07、P08 的补充证据包括真实 Gradle 正反例、原生全阶段 V9 合同、历史两次失败追加复核、PREPARED 时 SIGKILL 后正式恢复、Review 补测、预算/期限和旧版本禁止重跑、状态分页与授权检查。P09-05 的后续调度验证到下一任务取得释放的执行槽，不冒称另外执行了真实评论业务。P10-01 进行了单独源码审查，记录明确作者身份；真实业务由 scheduled-reviewer 独立批准，不将其冒称为另一代理审查了插件源码。

真实 Android 范围仅 WPUrlUtilsHostCaseTest 7 项和指定 Debug 构建。严格名单在 WordPress 验证为 210 节点图 dry-run；修订与补测链路主要由完整队列 fixture 覆盖。动态身份不匹配仍停止，不能改写原断言；兼容模式不是任意 Gradle 代码的安全沙箱。

最终证据索引：

- [完整交付报告](orchestrator-fix-20261025-contract-policy/resume-20261026/report.md)
- [代码审查记录](orchestrator-fix-20261025-contract-policy/resume-20261026/implementation-review.md)
- [rc.2 业务及制品身份验收](orchestrator-fix-20261025-contract-policy/resume-20261026/native-rc2-ready/business-acceptance.json)
- [原工程最终对比](orchestrator-fix-20261025-contract-policy/resume-20261026/original-final.json)
- [最终包身份与摘要](orchestrator-fix-20261025-contract-policy/resume-20261026/final-package/identity.json)
- [最终队列及进程状态](orchestrator-fix-20261025-contract-policy/resume-20261026/final-queue-state.json)

rc.1 原 driver 恢复失败、rc.2 克隆前置拒绝、fixture 配置错误及先前超时均保留。rc.1 后经精确恢复 API 验证，rc.2 完整自动恢复通过；不能把整轮描述为所有步骤首次通过。
