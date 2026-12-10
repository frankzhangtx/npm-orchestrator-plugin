# WordPress 未完成任务与状态清理

按用户要求完成清理，使用已安装 1.3.6 的官方 abort 流程。

- TASK-IMGCACHE-001@1 从 BLOCKED 转为 ABORTED；唯一未提交代码及计划保存于归档提交 `5e4acf4f3f324df58ca634d86cc36b7c92c24f85`，没有推送。
- 已回到 `feature-0602-cases-opencode-test`，业务 HEAD `2c5e68b4cb82001a799339fa319cc33bc4b55541` 不变，工作区干净。
- 停止服务，确认没有活动执行、待处理请求和目录 lease 后，将旧运行记录逐文件核验归档并移出工程。旧历史记录、3 个未入队草稿、通知保存在 `runtime-after-abort.tgz`，操作前记录保存在 `runtime-before.tgz`。
- 通过官方 pause 初始化空队列；当前无任务、无草稿、无故障、无占用，服务停止、队列暂停。
- 安装完整性和 doctor 均通过，1.3.6 配置、受管文件和安装备份字节/权限完全不变。原基线比较中的分支/状态差异是本次中止切回原业务分支的预期效果，不宣称与清理前工作树状态相同。
- 未运行构建或业务测试：本次只清理运行状态，未修改业务主分支代码或插件安装。

详情见 `cleanup-receipt.json`、`queue-final.json` 和 `final-baseline-comparison.json`。归档包按仓库 *.tgz 规则仅在本地保留。历史状态含旧占用记录，不应直接覆盖回运行目录；需要排查时先解压至独立目录。
