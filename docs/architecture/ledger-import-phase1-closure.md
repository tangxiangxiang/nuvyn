# Nuvyn Ledger Import — Phase 1 收尾报告

## 1. 状态与边界

- 分支：`feature/ledger-import`（本地新建，未提交、未推送）
- 基线：`d89513190eeed5833a523f9a658b4786eff08c27`，GitHub main，保留 `fix(projects): protect linked resources and concurrent edits, stabilize home activity` 的全部改动。
- 开始时工作区干净，远程不存在该 feature 分支。没有修改 main、Tag、Release 或 NAS。
- 基线 [CI #696](https://github.com/tangxiangxiang/nuvyn/actions/runs/51736150461) 14/16：Unit、E2E shard 1/4 失败；其余 14 个 job（包括 Windows、macOS Intel、Docker）成功。这是本阶段开工前的远程状态，不能宣布完整 CI 通过。
- 完工复核远程 main 已在开发期间前进到 `a92bfad884e35a3c2f56bba34bc0f179260f98d8`（Activity 初始年度与分组 Ledger summary 修复），[CI #697](https://github.com/tangxiangxiang/nuvyn/actions/runs/51740600550) 正运行。该提交修改了 Ledger API 测试的既有断言，与本阶段新增测试位置不同；未合并、未 rebase、未改动 main。待下一轮获准同步新基线后再执行累计验证。
- 仓库内 Ledger 审计文档及最近全系统审计修复提交已检查。独立的最新 `nuvyn-full-system-audit.md` 文件未获当前会话 Library 读取权限，未假称已阅读全文。基线保留该轮修复，无直接修改其业务逻辑。

本阶段只完成协议、只读快照、序列化、结构与一致性校验、基线比较、财务不变量比较与测试。未实现导入、覆盖、预览 UI、AI Agent、第三方平台账单或生产数据操作。

## 2. 现有模型调查

现有 `analysisExport.ts` 和 `shared/ledgerAnalysis.ts` 的分析导出读取一致的 SQLite snapshot，带当前余额、原子交易、扣减及排除标记，但它仅输出 active rows，且会将还款优惠的持久化 Income companion 转为带负值的 Expense。它不表达完整分类目录、版本化账本基线、回收站删除批次、预算周期及 Projects 引用，不适合直接作为可编辑后回导的账本协议。原有分析导出完全保留。

现有 SQLite 账本已经具有：
- 账户/分类/交易稳定 ID、version、createdAt、updatedAt；
- 组合交易 group ID；实际本金与利息、返利、手续费分别存储；
- 收入扣减 JSON（项目只有 ID、名称、金额，**没有独立备注**）；
- 统计排除 sidecar；已删除交易、删除批次/成员及归档状态；
- 单一全局预算周期配置、默认及独立周期预算；
- Projects 对稳定 Ledger 交易 ID 的引用；
- SQLite revision journal，事务写入、乐观并发版本及原有创建幂等机制。

全量实例迁移按权威数据表保真；交换协议不是实例迁移的替代，不复制认证数据、底层 SQLite 结构或业务模块正文。

## 3. 协议选择

采用 **B：只读完整账本基线 + 独立变更集**。

完整版往返虽然直观，但 AI 必须重写整份巨大文件，遗漏/重排/修改事实的风险明显；变更集只包含明确修改的对象、字段和目标值，输出体积与修改数相关，稳定 ID、版本冲突、重复提交及差异预览更易处理。基线可分段供 AI 阅读，但必须共享同一明确的源身份及指纹。比较详情见 [ledger-exchange.md](ledger-exchange.md)。

- 基线：`nuvyn-ledger-exchange` v1。
- 变更：`nuvyn-ledger-changeset` v1，`baseline` + `changes` + `categoryMappings`。
- 新增只读 `GET /api/ledger/exchange-export`，复用 owner middleware、no-store、错误边界；原分析导出 API/前端入口无修改。没有 POST/PUT 导入端点。
- 共享 DTO 只表达已存在的领域事实。显示性的图标、卡号、认证、密钥、Session、其他模块的内容和非 Ledger 项目信息不导出。
- 所有金额保持整数最小货币单位；运行时拒绝非整数 token、超出安全整数、未知字段、不支持版本、无效引用和异常活跃组合。输出校验哈希并用原有业务投影重新对账。

## 4. 字段修改与基线

允许的变更集字段：账户名、分类名、交易对象/地点/备注/分类 ID、独立收入的扣减项目名称（按已有扣减 ID）。分类合并通过源分类 ID → 目标分类 ID 显式映射表达，不删除分类或原记录；链式、循环、重复源和重复变更拒绝。

实际写入前仍必须由现有服务执行归档账户白名单、非系统/非内建分类、同类别类型、有效目标、历史备注长度、扣减金额和 ID 保持等规则。删除记录、内部 companion 不可直接修改。Phase 1 的结构解析不代表已获写入许可，完整语义验证及预览属于 Phase 2。

来源采用现有已登记 DB 存储配对 UUID 的域分离 SHA-256，不输出原始配对 UUID；未登记、配对意图未结束、标记损坏时拒绝，不自动创建身份。通过 verified instance restore 的同源账本保留身份。复制完全相同的配对数据库同属一个 lineage，这是有意的边界；若未来需要区分独立克隆，另行设计身份生命周期。

基线 SHA-256 覆盖稳定排序的完整导出 state（包括全部记录版号、revision、预算、回收站、项目关联等），不覆盖导出时间。导出使用单个 SQLite deferred read snapshot；并发写入不能把新旧数据混合。基线改变后旧 proposal 必须拒绝，既有 revision/expectedVersion 与全基线结合；客户端宣称的结果不能代替真实账本重读。哈希是内容指纹，不是签名。确认阶段必须在同一个写事务内重新计算并验证。

## 5. 财务不变量

实现精确事实对比 `assertLedgerExchangeFinancialFactsUnchanged`。比较每条交易的稳定身份、金额、类型、业务时间和账户关系，以及组合成员、扣减 ID/金额/顺序、排除状态、账户期初和实际余额、预算规则与金额、归档、回收站、项目引用。组织字段与服务管理的版本/更新时间在允许范围内可变化。服务内部 parent 编辑可能同步 companion 备注/地点及版本，必须保持其财务事实。

总收入、净支出、还款本金及每账户余额使用现有 `projectLedgerStatistics`、`deriveCurrentBalance`，不创建新的计算规则。逐月账户变化、周期支出、Activity 计数的合同来自不可变的逐笔输入，实际回归测试调用现有月度、预算和 Activity 投影，验证整理前后相等；错误金额相互抵消时仍被逐笔事实比较发现。Phase 2 还需对实际授权字段、版本增量、数据库未导出字段及受影响月份/周期复算进行交易内检查。

## 6. 示例

两份 JSON 均来自隔离测试数据库中通过真实 Ledger Service 创建的**合成数据**，并由正式解析器验证：
- `examples/ledger-exchange-v1.json`：完整基线。
- `examples/ledger-changeset-v1.json`：同一基线下精简的账户、收入来源、扣减名称及普通支出调整。

示例变更结构（ID 和哈希仅示意，真实可解析文件见附件）：

```json
{
  "format": "nuvyn-ledger-changeset",
  "version": 1,
  "baseline": {
    "sourceLedgerId": "<export.state.sourceLedgerId>",
    "fingerprint": "<export.fingerprint>"
  },
  "changes": [
    {
      "kind": "transaction",
      "id": "<existing transaction ID>",
      "expectedVersion": 1,
      "fields": { "payee": "工作餐", "note": "午餐" }
    }
  ],
  "categoryMappings": []
}
```

## 7. 修改文件

| 文件 | 作用 |
|---|---|
| `shared/ledgerExchange.ts` | 共享 v1 交换及变更集契约 |
| `server/ledger/exchange.ts` | 一致性快照、序列化、确定性指纹、独立复核、基线和不变量比较 |
| `server/ledger/exchangeValidation.ts` | 严格 JSON 整数 token、字段结构、基本引用/组完整性校验 |
| `server/ledger/routes/projections.ts`, `routes/shared.ts` | 新的 owner-only 只读导出 endpoint |
| `server/migration/pairing.ts` | 暴露既有 DB-side 配对只读身份，不改变配对状态机 |
| `server/ledger/exchange.test.ts` | 合成真实账务、并发、基线、精度、结构、不变量及示例测试 |
| `server/__tests__/helpers/ledgerDb.ts` | 仅测试可从实际迁移的模板建立独立 WAL 文件，减少重复磁盘 DDL |
| `server/__tests__/ledger-api.test.ts` | HTTP auth、读取、no-store、原分析导出和不存在写入 endpoint 的回归 |
| `server/__tests__/instance-migration.test.ts` | 既有加密实例往返中额外核对源/恢复账本完全一致的交换快照 |
| `docs/architecture/ledger.md`（交叉链接）、`ledger-exchange.md`、本报告、`examples/*.json` | 规范、阶段说明及实证示例 |

## 8. 验证结果

| 验证范围 | 实际结果 |
|---|---|
| 新协议 + 原有分析导出、projections、预算、Service CRUD/幂等，以及 Ledger 迁移/持久化/存储配对相关测试（8 个文件，单 worker） | **261/261 通过**，含 10 项新增交换协议场景 |
| Ledger API 定向测试（新 exchange endpoint、原 analysis export、交易创建/编辑及排除状态） | **4/4 通过** |
| 加密实例迁移实际 export + staged restore（既有 Projects / 附件 / Ledger 组合交易往返测试追加交换快照精确对比） | **1/1 通过**；恢复前后源身份、指纹、全部 state 相同 |
| Server TypeScript | 通过 |
| Git Diff whitespace | 通过 |

合计 **266 项相关测试通过**（不计重复的开发期定向执行）。首次八文件并行运行 257/261，4 项超过原有 5 秒超时（2 项已有存储配对进程测试、2 项新交换测试）。未出现业务断言失败；为新测试采用真实迁移模板复制、在独立数据库内用单事务构造已提交 fixture，避免重复 DDL / fsync；在资源紧张的云端以单 worker 重新验证 261/261，未改超时或原有断言，不把并行压力风险视为已消失。未执行全仓测试、完整 E2E 或生产构建，遵循开发阶段约束。

## 9. 工程熵与迁移

新功能本身需要协议边界、校验与确定性快照的必要复杂度；实现只在 Ledger 服务周围新增两个服务端文件和一个共享类型文件，复用现有 SQLite、Node crypto、领域 decoder、余额/统计/时间/货币/组合交易规则、HTTP owner 验证。没有重复财务计算、全局缓存、状态管理、额外日志、依赖或循环依赖；未改现有业务写入口。

数据库 Schema 保持 v92，零迁移、零新表/字段。旧生产库正常迁移至 v92 后无需额外迁移；未登记存储身份需走**既有**可信配对流程，不允许交换读操作自动登记。加密实例迁移验证覆盖已关联 Ledger 的有效、回收站组合交易和身份/指纹保真。

## 10. Phase 2 建议与未验证风险

1. 在独立只读 planner 中限制上传大小、深度、重复 JSON object key、记录数；当前文本解析器使用 Node 的 JSON.parse 语义（重复对象键最后值生效），Phase 1 没有上传入口，不允许将该解析器直接暴露给网络。
2. 以真实 snapshot 作为唯一基线；匹配 proposal 的 source + digest；展开映射，校验实际可编辑范围和版本，计算预览、分类统计变化和拒绝原因；绝不从 AI 提供的金额或校验结论直接写入。谨慎处理目标分类重名和映射/单笔编辑冲突。
3. 确认前再在同一事务重新验证，使用现有 service mutation，严格检查原子事实/逐月和周期对账、Projects、Activity 与回收站，并保证任一错误全部回滚。无效或旧基线文件拒绝；合法 no-op 不改变 version。
4. 大账本使用全量 JSON 与完整指纹是有意的安全取舍：当前 O(N) 读取/内存；生产规模压力、跨平台本机性能尚未验证。如需做流式读取或体积上限，应以测量决定，不为理论性能先建设新持久化基础设施。
5. 当前仓库 CI 基线仍失败；本地定向验证不等于全量 CI。完整验证留待正式提交审查；不提前修复无关基线问题。
6. 本阶段不创建实际导入接口、不写入用户账本、不自动进入 Phase 2。

**结论：Phase 1 开发与定向验证完成后停在审查门禁，等待用户确认。尚未提交、推送、合并或发版。**
