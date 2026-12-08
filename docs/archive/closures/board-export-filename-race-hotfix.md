# Nuvyn Hotfix · Board 导出文件名竞争

**实施基线**：main `8fe600e3647a050c7af2d2d58bcd5f7e98f52137`。[Phase 3C push CI #471](https://github.com/tangxiangxiang/nuvyn/actions/runs/47971174432) 的 head/branch/event 已核对，16/16 成功后才实施。此补丁独立于 Phase 3C，不改其验收报告。当前交付本地补丁等 Owner 审查：未提交、推送、发版、部署或进入 Phase 4A。

## 根因及修复

- Phase 3C 的 `BoardEditorView.vue:881–897` 交给导出 helper 一个已选定的 Scene 和 `() => boardTitle.value`。在 `saveBoardExport.ts:26–33`，PNG/SVG 渲染后才调用这个函数，因此 A 的内容可能使用 B 或重命名后的标题。原生 .excalidraw 在 picker 前读取标题，不经过迟读路径。
- 接口从 `saveBoardExport(scene, format, readTitle)` 变为 `saveBoardExport(scene, format, title)`。页面一次同步导出入口先取原有 Scene，再读该次操作的标题字符串；模块仍用既有 `boardExportFilename` 规范化。无新增 await、取消、Scene 镜像、状态或依赖。PNG/SVG 仍是页面已接纳的 Host runtime；native 仍直接读实时 Host API，先验证再同步调用 picker，然后异步序列化与写入。离开或重新打开白板时允许已开始的导出按原流程完成。
- 不改命名规范化、默认名、扩展名、三种格式、引擎、资源引用、bytes/MIME 生成、错误提示、取消、fallback、anchor/Object URL 释放。UI、模板、CSS、资产及 SVG 校验、编辑器会话、自动保存、revision、checkpoint、视口、API、数据库和 Docker 未改。只动两个生产文件；另外补充页面测试、调整导出模块测试的调用参数，并增加文件写入/关闭失败覆盖。

## 确定性回归

用同一挂载测试和 deferred Promise，先在未修改的 Phase 3C 基线执行，以下 4 项均在**文件名断言**失败，固定标题后用同一断言验证。场景渲染器入参、下载 Blob 与额外 Scene PUT = 0 一并检查；无 sleep 或延长 timeout。

| 场景 | 基线实际文件名 | 正确行为 |
| --- | --- | --- |
| PNG A → B | Board B.png | Board A.png |
| SVG A → B | Board B.svg | Board A.svg；同一 SVG Blob/MIME |
| A 导出期间完成改名 | 改名 白板.png | 首次 Board A.png；后续 改名 白板.png |
| A → B → 重开 A | Reopened A.png | First A.png；仍使用第一次打开的快照 |

补充验证沿用 Phase 3C 的在途保存/重复导出/退出回归：持有一个原 Save 请求时导出，重复激活不创建第二个渲染，保存返回后页面可退出，晚到 Blob 仍下载，Scene 保存累计 1 次。Native 的模块测试验证调用返回 Promise 前 picker 已先于序列化启动；原页面测试验证它使用实时的未保存编辑快照。原文件工具测试保留取消、fallback、英语/中文/空标题和非法字符、下载成功及 anchor.click 抛错都释放 URL 和 anchor；新增 write/close 抛错触发原 writable abort 并传回原错误，write 失败不执行 close。渲染失败仍不下载。

## 累计验证

- Vitest 定向：27 文件 / 266 项通过。新增 4 项命名竞争 + 2 项 native writer 失败测试；强化快照对象身份检查后，页面测试 50/50 单独复跑通过。其它重复计入的用例不另加到总数。
- 行为等价：Chromium 149，Phase 3C 与候选使用同一测试，在各自独立 Vault/SQLite 实际导入固定的矩形与两个复用同一 PNG 的图片元素，通过真实菜单导出三种格式。PNG 和 SVG 均为 114×90，字节相同；SHA-256 分别为 `1dad0925fd4474a9a329ef823f67d7a5cede1efc81c98ee8052eef04b137edde` 和 `280c22f12e5b74c422f85cd71837849a69026691fa323821e747feadab29fd36`。原生 JSON 仅三个元素的 created 与同一内嵌文件的 created/lastRetrieved 因独立导入时钟不同；只替换这 5 个时间数值后其余字节一致（SHA-256 `2a168166732e4626b964d88f82ed4aa013f80d9428835432b7ad110cd267e819`）。元素 ID、顺序、资源 ID/引用关系、背景与 AppState 均保留。三个文件名、native MIME、两用一图的引用、保存轨迹与 revision 0 相同，两边导出阶段 Scene/thumbnail PUT 都是 0。
- 架构扫描：`node scripts/audit-module-boundaries.mjs` 与精确基线比较，生产跨层边逐项相同；server→src 运行时 0、AI 类型边 9；src→server、shared→src/server 运行时均 0；仅剩既有 AI profiles/settings SCC，Note Transaction SCC 未重新出现。Docker 手工拷前端实现文件仍为 0，依赖与 schema v65 不变。
- 真实浏览器专项 14/14：以上文件对照、真实原生导入/再导出、含资源 PNG/SVG/native、空白板 native、附件与 SVG 素材、Note Board Embed、移动端/桌面视口适配，以及英/中两套原生 Scroll Back to Content 退出重开。环境有 Excalidraw 外置字体网络警告，未因此更改断言或超时；本轮不是 macOS/Windows 实机。
- 未执行本 Hotfix 的完整 push CI、全仓全量测试、Docker 和 macOS 视觉矩阵；留到 Owner 授权提交推送后。既有 #471 是实施基准验证，不是本补丁的 CI。
- 客户端/服务端 TypeScript、生产构建、品牌和图标校验、`git diff --check` 均通过；图标仅保留 8 个既有软警告，构建有既有 CSS/chunk 非阻塞警告。模板和样式逐字相同。
