# 实例重置

打开 **设置 → 数据与维护 → 实例重置**。实例重置会永久清除当前 Nuvyn 的应用数据，
然后在**原 Vault 和 Data 路径**重新初始化，进入 Setup。它不会格式化磁盘，也不是物理安全擦除。

如需保留数据，请在重置前通过「实例迁移」导出并妥善保存完整迁移包。
重置本身不会导出备份，也不保留可以回滚的旧实例。

## 操作

1. 停止在 Nuvyn 之外写入 Vault 和 Data 的工具。
2. 输入当前 Owner 密码并手动输入 `RESET`，确认重置。
3. 等待服务自动重启，在同一浏览器完成 Setup。连接中断时查看状态，不要再次提交重置。

原账户、会话、文档、白板、日记、账本、应用附件和 Vault 的 Git 历史均不保留。
Docker 的挂载和卷、项目自身 Git 仓库、宿主环境变量以及外部 Master Key 不会被清除。
请将独立备份保存在活动存储目录之外。若无法证明某个目录或文件属于当前实例，
重置会拒绝继续，而不是尝试清空该目录。

## 重置后导入或找回初始化令牌

重置完成后，服务不会再次打印首次安装令牌。原浏览器可在一小时内凭重置回执创建 Owner 或确认网页导入。
回执过期或更换浏览器时需要 Bootstrap Token。使用默认 `data` 目录的开发实例可在项目根目录
另开一个本机交互终端执行以下命令，无须停止服务。

~~~powershell
node --import tsx scripts/reset-setup.ts
~~~

将显示的令牌填入 Bootstrap Token 栏，迁移包密码仍使用导出时的密码。不要分享令牌、截图或重定向输出。
命令只在重置已完成且尚未创建 Owner 时有效，不会更换令牌或再次重置。网页导入步骤见[实例迁移](instance-migration.md)。

## 平台与中断

原生开发继续使用 `npm run dev`，无须设置额外的工作目录。
默认 Docker 和 Linux Managed Storage 保持原有存储布局。重置不需要访问 Docker Socket，也不会删除卷。
实际存储必须通过路径、文件身份、权限和挂载检查；网络卷、跨入其他挂载的路径或无法验证的资源会阻断重置。

已确认的重置如果在删除或初始化中途被中断，正常启动时会继续完成同一次操作；不会尝试复原已删除的数据。
启动也不会再次执行已完成的重置。若系统无法验证操作状态，会停止启动以保护其他数据。
不要为了解锁启动而手动编辑事务记录。进程中断恢复不等同于断电持久化证明。

要恢复此前的数据，请按[实例迁移](instance-migration.md)使用正式完整迁移包和受支持的导入目标。
缺项包和接管前备份不能用于正式覆盖恢复。重置不会事先验证外部备份，也不承诺恢复未导出的数据。

### Windows 权限诊断

普通账户正常使用时无需运行 ACL 修复脚本。以下诊断仅用于排查存储校验失败。

遇到 `reset-windows-filesystem-unverified` 时，在启动服务的同一普通账户下进入项目目录，
将参数替换为实际 Vault 和 Data 目录（数据库所在目录），执行只读检查。

~~~powershell
node --import tsx scripts/check-reset-storage.ts '.\src\content' '.\data'
~~~

只需提供以 `[nuvyn] instance-reset Windows storage` 开头的一行。字段依次为存储范围、阶段、
对象类型、原因、主体类别、权限来源、写入权限掩码、异常类型和 HRESULT。超时或启动失败会单独标明。
在固定本地 NTFS 上，Vault 和 Data 可以从父目录继承账户 SID 或 Authenticated Users
的普通修改权限（Modify）。这类目录无须执行权限修复。重置控制目录仍要求私有 ACL。
服务停止后，重置会锁定两棵目录树的待删除对象，核对文件身份和内容，并通过同一句柄删除。
如果遇到 `reset-windows-handle-unavailable`，请关闭占用文件的程序，确认系统允许 Windows PowerShell
运行本地句柄检查，再正常启动以继续已确认的事务。

`outside-writer` 表示发现不支持的权限，例如外部主体的显式写入、删除子项、修改 ACL 或接管所有权。
此诊断不表示已有进程正在写入。保留现场，避免递归修改权限。

如果日志显示 `root-acl root outside-writer … inherited`，且当前账户独占本项目默认的
`src/content` 和 `data`，可以停止服务和外部写入，确认已有独立备份，再由原运行账户执行：

~~~powershell
node --import tsx scripts/repair-reset-storage.ts --apply
~~~

此命令会永久关闭受影响根目录的权限继承，保留可信主体和只读主体的权限，移除外部写入主体在该根上的继承授权，
并为当前账户保留修改权限。Windows 会把新权限传播到继承这些目录权限的子项。项目父目录和独立保护的控制目录保持原有权限。
共享目录、依赖其他服务账户的目录或自定义路径请勿使用。命令会重新验证两棵目录树，成功后再启动服务。
如遇显式外部授权、所有者不符或校验失败，保留日志并核对权限。权限修复和实例重置需要分别执行。

如果网页返回 `dev-reset-windows-acl-unverified`，保留运行 `npm run dev` 的终端中以
`[nuvyn] instance-reset Windows ACL` 开头的一行。它记录检查阶段、失败原因、异常类型和 HRESULT，
省略路径、账号 SID 和应用数据。

也可以在项目目录执行以下只读检查。把路径换成运行实例实际 Data 目录下已有的控制目录。
这条命令只检查目录权限，不会启动服务、安装 ACL 或触发重置。

~~~powershell
node --import tsx scripts/check-reset-control-acl.ts 'C:\path\to\data\.nuvyn\instance-reset'
~~~

如果目录尚未创建，使用已报错的启动终端日志进行诊断。保留已有控制目录和事务记录供检查。
