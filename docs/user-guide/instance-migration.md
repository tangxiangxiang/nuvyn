# 实例迁移

1. 在设置 → 数据与维护 → 数据完整性中检查当前实例。核对 Vault、数据库和异常项。日记密文未解密验证不代表文件缺失。
2. 未配对时优先用独立可信的历史备份离线验证。无法证明历史归属时，Owner 可核对路径、暂停外部写入、保存接管前备份及独立密码，再选回原文件确认接管。
3. 优先恢复有可靠历史证据的笔记。仅对确认无需保留且允许清理的登记，保存归档后确认清理。未登记图片在附件管理中核对。完成后重新检查。
4. 在实例迁移中导出完整加密包，另存密码并独立验证。缺项包只可验证和隔离提取。无原生保存接口的浏览器最多缓冲 64 MiB，大包请使用支持流式保存的桌面浏览器。下载取消、文件不完整或计划过期时请重新准备。
5. 空实例在 Setup 选择「从迁移包导入」。已有实例先独立保存完整备份，再进入设置 → 数据与维护 → 实例迁移。选择加密包，输入迁移包密码，验证后核对快照时间，暂停外部写入。已有实例还须输入当前 Owner 密码。确认后服务自动停止、恢复和重启，全部数据和账号将被替换，不会合并。
6. 重新登录，核对笔记及历史、附件、日记解锁、账本余额、白板内容和设置，再运行完整性检查。保留原实例和备份直至验收完成。

通过 `npm run dev` 或默认 Docker 启动的原路径导入要求本地存储通过安全检查。确认后不保留旧实例的回滚副本。中途中断请保持原路径、密钥和控制目录不变，用同一启动方式继续恢复。不要删除暂存数据或重复提交。Managed 部署继续使用双目录切换及保留的旧版本。如果存在上次切换的事务记录或保留目录，Managed 会阻止再次导入。不要手动删除记录或回滚目录。需要再次迁移时可使用独立的新目标。

每次正式导入会隔离原浏览器草稿、缓存和偏好。请先保存未提交的编辑，恢复后重新登录并刷新旧标签页。重复导入同一份包也会切换浏览器世代。仅有验证按钮时，请检查启动方式和[部署说明](../deployment/docker.md)。

[各类备份的用途](../architecture/instance-migration.md#recovery-artifacts) · [接管前备份离线提取](../deployment/backup-and-restore.md#pre-enrollment-checkpoint)

需要把受支持的托管实例恢复至首次安装状态时，请使用[实例重置](instance-reset.md)，而不是覆盖恢复或清空数据目录。

### Speech profiles and older deployments

The current schema is v74. Compatible v67–v74 packages can restore forward.
Speech settings, defaults and encrypted credentials move with a complete
package; the playback cache and temporary preview audio do not. Validate a
pre-upgrade package against the old version before upgrading. A v74 export
cannot be used to roll back to alpha.26 (v67/v68), even though the package
format is unchanged.
