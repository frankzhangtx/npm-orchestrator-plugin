# 插件 1.5.0 最小范围验证优化

用户批准的范围：先清理 WordPress 状态，再实施插件优化及版本 1.5.0；本批次不包含新的 WordPress 业务试运行、原工程升级、远程推送或 npm 发布。

## 已实现

- 新任务使用 scope v3：批准前只读预览固定 HEAD 上的测试、模块、变体及命令清单，合同绑定配置和预览；无法确定范围时停止，不自动扩大。
- 基线测试可选且默认关闭。默认只保存源码/配置快照，不伪造测试通过；普通 Java/Kotlin 测试允许追加已声明用例，未知测试机制、删除或改写既有定义会被阻止。
- RED/GREEN 只运行批准的聚焦测试。Review 独立进行并可复用同候选有效 GREEN；最终提交后的验收重新运行聚焦测试，并执行明确列出的补充回归与构建任务。
- 默认保留增量产物并允许构建缓存，必要的 Test 仍实际执行。clean 仅能显式选择，且仅所选模块一次；不自动清缓存、clean 或使用 --rerun-tasks。
- Gradle 任务图在执行前拒绝越界 Test、已知验证任务及 Delete/clean。最终验收恢复只重跑失败项，已通过检查点需绑定完全相同的提交、源码、配置、环境及证据。
- 旧审批保持原语义，新建旧协议任务需要明确审阅的原因。同步规划、执行、Review 技能和当前版本文档。

## 验证

详见 verification-summary.json。定向验证覆盖新协议、源快照、RED/GREEN、入口审批、完整队列、恢复、旧协议兼容、资源安装、版本、升级和包内容。真实 Gradle 9.4.1 验证编译 UP-TO-DATE/FROM-CACHE 与实际 Test 执行，并确认越界依赖在执行前被拒绝。不是全仓库测试套件，也未宣称 1.5.0 在 WordPress 完成真实业务任务。

完整正常队列：基线 0 次，RED 1 次，GREEN 1 次，Review 验证复用，最终聚焦 1 次，明确批准的 assemble 1 次，Gradle help 0 次。另一个队列用例确认最终 lint 失败后恢复仅重新运行 lint。两条模拟队列总耗时约 114 秒，不代表模型执行 WordPress 编程任务的耗时。

## WordPress 状态

清理证据在相邻 wordpress-150-preimplementation-cleanup-20261022 批次。此次再次只读核验：原分支 feature-0602-cases-opencode-test、HEAD 0e0124d1cfba308a52e3d43ff60b71e7680f56c1、Git 干净；原 1.4.0 安装未变，doctor、installation.ok、restoration.ok 均通过；队列为空并暂停，无草稿、任务或锁。见 wordpress-final.json、wordpress-doctor.json。

## 实际限制

snapshot 静态识别刻意只支持可确认的普通测试定义；继承、动态、别名或嵌套等不确定情况会停止并要求重新规划，不会自动启用基线或扩大执行范围。编译依赖仍由已选 Gradle 任务决定，缓存命中和具体耗时取决于工程。新的 Gradle guard 已用本机缓存的 9.4.1 实跑；6.7.1 参数读取采用既有 collector 的兼容方式，本批次未额外下载旧版 Gradle 进行实跑。

## 最终本地交付

- 功能提交：`cd215a523478560ffc4142e813380da87fad3473`。
- 独立版本整理提交 / 本地 main：`2d285f543417d1ac129654b7de791fce15cf049e`，版本严格为 `1.5.0`。
- 冻结包：`frankzhang2026-opencode-android-orchestrator-1.5.0.tgz`；SHA-256：`5c81f761d907756ffe7aab7c3632fa580db14d702fc2e5e16aadc1ab3bf7431b`；完整 SHA-512 见 candidate.json。295 个包文件与已提交源码和 main 构建结果逐字节一致。
- 版本、文档、升级、包检查通过后，已快进合入 main；临时工作树、临时分支及用于保护历史记录的临时 stash 均清理完成。
- 合并前的 43 个历史文件逐文件校验并保留原字节和权限；这些既有未提交历史记录及本批次证据保留在源码仓库 development-history 下，未混入功能/版本提交。
- 旧基线恢复额外 19/19 通过；源快照与 inventory 26/26。详细分组验证记录含重跑说明，不把重复用例相加为唯一总数。
- 合并后再次检查 WordPress 安装和恢复比较通过，见 wordpress-after-merge.json。未安装 1.5.0 到 WordPress，未推送 GitHub，未发布 npm。
