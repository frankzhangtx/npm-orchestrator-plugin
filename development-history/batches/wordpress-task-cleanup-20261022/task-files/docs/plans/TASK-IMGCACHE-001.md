# TASK-IMGCACHE-001 — 图片编辑缓存只清理直接过期普通文件

- 目标分支：`feature-0602-cases-opencode-test`
- planningHead：`2c5e68b4cb82001a799339fa319cc33bc4b55541`
- 工作区策略：`inPlaceExclusive`；提交策略：`autoCommit`（通过构建、最新验证范围单测与独立 Review 后自动本地提交并集成，不推送远程）
- 最大改动文件数：2
- 方案批准：2026-10-19，用户通过 `方案确认` 选择「批准方案，生成计划和任务合同。」

## 1. 当前可观察行为

`WordPress/src/main/java/org/wordpress/android/ui/posts/editor/ImageEditorFileUtils.kt` 中的 `deleteFilesOlderThanDurationFromDirectory` 当前实现：

```kotlin
class ImageEditorFileUtils
@Inject constructor() {
    suspend fun deleteFilesOlderThanDurationFromDirectory(directoryPath: String, duration: Long) = withContext(IO) {
        val directory = File(directoryPath)
        if (directory.exists()) {
            directory.listFiles()?.let { files ->
                for (file in files) {
                    val ageMS: Long = System.currentTimeMillis() - file.lastModified()
                    if (ageMS >= duration) {
                        file.delete()
                    }
                }
            }
        }
    }
}
```

`ImageEditorInitializer.init()` 使用 `cacheDir/"MEDIA_EDITING"` 和 `ONE_WEEK` 调用该方法。当前对直接子目录也计算 age 并调用 `delete()`：过期空目录可能被删除，非空目录因删除失败而保留，但清理过程没有显式区分目录与普通文件。

现有测试覆盖：
- `if file inside directory is modified within given duration, it is not deleted`：新文件保留。
- `if file inside directory is modified on or after given duration, it is deleted`：过期文件删除。
- 没有子目录场景。

## 2. 目标可观察行为

只处理指定目录的直接子项，只删除其中 `isFile == true` 且 `ageMS >= duration` 的普通文件；所有直接子目录无论是否过期、是否为空都保留；不递归进入子目录，不删除子目录内的任何文件。

## 3. 验收条件

1. 指定目录中已过期的直接普通文件仍会被删除，过期判定保持 `ageMS >= duration`。
2. 指定目录中未过期的直接普通文件仍会被保留。
3. 指定目录中的所有直接子目录均保留：过期的空子目录、过期的非空子目录、子目录内的过期文件与嵌套子目录都不得被删除或遍历。

## 3.1 质量门禁与不变量

- 新增聚焦测试在修复前捕获 RED，失败原因必须是 `AssertionError`（旧空子目录被删除），不能是编译错误或夹具错误；修复后同一测试 GREEN。
- 既有 `ImageEditorFileUtilsTest` 全部通过；`:WordPress:testWordpressDebugUnitTest` 的聚焦过滤、验证范围内 Debug 单测、受影响 Debug 构建及独立 Review 全部通过。
- `deleteFilesOlderThanDurationFromDirectory(directoryPath: String, duration: Long)` 的公开签名不变；`ImageEditorInitializer.kt`、`ONE_WEEK` 和缓存目录路径不变。

## 4. 边界用例

| 场景 | 目标 |
| --- | --- |
| 直接存在的过期普通文件 | 删除 |
| 直接存在的未过期普通文件 | 保留 |
| 过期的空子目录 | 保留 |
| 过期的非空子目录 | 保留 |
| 子目录内的过期文件 | 保留，不遍历 |
| 子目录内的嵌套子目录 | 保留，不遍历 |
| 指定目录不存在 | 保持 no-op |

## 5. 精确改动文件

只允许修改，不新增或删除文件，最大改动文件数 2：
- `WordPress/src/main/java/org/wordpress/android/ui/posts/editor/ImageEditorFileUtils.kt`
- `WordPress/src/test/java/org/wordpress/android/ui/posts/editor/ImageEditorFileUtilsTest.kt`

## 6. 实现步骤

### 步骤 1（RED）：追加测试

在 `ImageEditorFileUtilsTest` 类内、现有测试方法之后追加：

```kotlin
    @Test
    fun `if directory contains subdirectories, they are preserved without recursive cleanup`() {
        // Arrange
        val directory: File = temporaryFolder.newFolder(TEST_OUTPUT_FOLDER)
        val directoryPath: String = directory.path
        val oldTimestamp = System.currentTimeMillis() - DURATION

        val emptySubdirectory = File(directory, "emptySubdirectory")
        emptySubdirectory.mkdirs()

        val populatedSubdirectory = File(directory, "populatedSubdirectory")
        populatedSubdirectory.mkdirs()
        val nestedFile = File(populatedSubdirectory, "nestedFile")
        nestedFile.createNewFile()
        val nestedSubdirectory = File(populatedSubdirectory, "nestedSubdirectory")
        nestedSubdirectory.mkdirs()

        nestedFile.setLastModified(oldTimestamp)
        nestedSubdirectory.setLastModified(oldTimestamp)
        populatedSubdirectory.setLastModified(oldTimestamp)
        emptySubdirectory.setLastModified(oldTimestamp)

        // Act
        test {
            fileUtils.deleteFilesOlderThanDurationFromDirectory(directoryPath, DURATION)
        }

        // Assert
        assertThat(emptySubdirectory.exists()).isTrue()
        assertThat(populatedSubdirectory.exists()).isTrue()
        assertThat(nestedFile.exists()).isTrue()
        assertThat(nestedSubdirectory.exists()).isTrue()
    }
```

已有 `File`、`TemporaryFolder`、`DURATION`、`TEST_OUTPUT_FOLDER` 和 `test {}` 导入/常量足够，不需要新增导入。

### 步骤 2：验证 RED

运行：

```bash
./gradlew :WordPress:testWordpressDebugUnitTest --tests "org.wordpress.android.ui.posts.editor.ImageEditorFileUtilsTest"
```

预期：
- 新测试在 `assertThat(emptySubdirectory.exists()).isTrue()` 失败：旧空子目录被当前实现删除，实际 `false`。
- 既有两条文件测试通过。
- 不得出现编译错误或夹具错误。

### 步骤 3（GREEN）：最小实现

只修改 `deleteFilesOlderThanDurationFromDirectory`，增加普通文件判断，保留原有 age 计算和 `>=` 判定：

```kotlin
    suspend fun deleteFilesOlderThanDurationFromDirectory(directoryPath: String, duration: Long) = withContext(IO) {
        val directory = File(directoryPath)
        if (directory.exists()) {
            directory.listFiles()?.let { files ->
                for (file in files) {
                    if (file.isFile) {
                        val ageMS: Long = System.currentTimeMillis() - file.lastModified()
                        if (ageMS >= duration) {
                            file.delete()
                        }
                    }
                }
            }
        }
    }
```

### 步骤 4：验证 GREEN 与门禁

- 重跑步骤 2 的聚焦过滤测试，全部通过。
- 由 executor 按 `verification.scope` 运行受影响 Debug 构建、最新单测和独立 Review；不运行 Release 或未受影响的完整任务矩阵。
- 如聚焦测试仍失败，只允许在本任务两个文件内做最多 1 次修复循环；不得放宽测试或改变验收值。

## 7. 测试选择与影响范围

- 聚焦类：`org.wordpress.android.ui.posts.editor.ImageEditorFileUtilsTest`
- 聚焦任务：`:WordPress:testWordpressDebugUnitTest`
- 测试类型：JVM 文件系统单元测试，使用 `TemporaryFolder`。
- 选择理由：唯一生产改动位于 WordPress 模块的图片编辑缓存工具；现有测试类已覆盖同一入口和过期规则。
- 既有两条测试作为 preserved baseline；新增测试覆盖空子目录、非空子目录、子目录内旧文件和嵌套子目录。

## 8. 允许路径、禁止路径与非目标

允许路径仅上述两个文件。禁止路径包括 `automation/**`、`.opencode/**`、`.automation-plugin/**`、`scripts/automation/**`、`opencode.json`、`AGENTS.md`、`.automation-worktree-allowlist`、Gradle/构建文件、`docs/plans/TASK-IMGCACHE-001.md`、`ImageEditorInitializer.kt` 和 `libs/image-editor/**`。

非目标：
- 不修改 `deleteFilesOlderThanDurationFromDirectory` 的公开签名。
- 不修改 `ImageEditorInitializer.kt`、`ONE_WEEK` 时长或缓存目录路径。
- 不修改过期判定公式、时间来源、`>=` 边界语义或目录不存在时的 no-op 行为。
- 不新增递归清理，不删除任何子目录，不改变子目录内容。
- 不修改其他图片编辑源码、依赖、Gradle 或构建配置、自动化基础设施或文档。
- 不新增设备/仪器化测试，不推送远程。

## 9. 设备/模拟器策略与残余风险

不需要设备或模拟器。残余风险：`File.isFile` 按 Java 语义识别普通文件；符号链接等特殊项不会被当作普通文件删除。目录时间戳设置依赖底层文件系统，但测试使用 `TemporaryFolder` 的本地临时目录，与现有过期文件测试一致。

## 10. 执行与恢复策略

- verification：version 2；scope version 1 / mode affected / variants debug / maxManualRetries 1；inventory focusedBaseline / existingSkips reject / emptyBaseline reject；maxPreparationFixes 1。
- recovery：baseline-only，环境重试 2 次，手动恢复 1 次，同失败重试 2 次，窗口 30 分钟，退避 2 秒到 30 秒。
- execution：单次执行最多 2 小时，单阶段最多 1 小时，TERM 宽限 10 秒。
- stageRecovery：RED/GREEN/Review 各自最多 2 次环境重试、2 次同失败重试，窗口 30 分钟，退避 2 秒到 30 秒。
- 自动重试只针对确定性验证中的临时环境故障；不重放模型调用或提交，不改变输入、测试或范围。
- 工作区 `inPlaceExclusive`，提交策略 `autoCommit`：通过构建、最新范围单测与独立 Review 后自动本地提交并集成，不推送远程。
