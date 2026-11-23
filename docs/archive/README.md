# 归档：SDD 规范化前的文档

本目录保留 2026-11-18 ~ 11-23 阶段产出的原始文档，**只作追溯用，不再维护**。
现行有效文档见 `docs/proposal.md`、`docs/design.md`、`docs/tasks.md`、`docs/layouts/`、`docs/project_rules.md`。

| 归档文件 | 内容 | 收敛去向 |
|---|---|---|
| `01-需求规格说明书.md` | 背景、范围、FR、非功能、验收 | `docs/proposal.md` |
| `02-数据边界.md` | 三系统职责矩阵、只读/受限写入、禁止事项 | `docs/proposal.md` §7、`docs/design.md` §9 |
| `03-输入输出规格.md` | 字段映射、校验、Out 清单 | `docs/proposal.md` §7、`docs/design.md` §4 |
| `04-待确认与决策记录.md` | C-01~C-19 已确认、D-02~D-26 待确认 | 已确认项进 proposal；未决项进 `docs/tasks.md` 的待确认区 |
| `05-源系统核查记录.md` | 两个源库的实测证据（表结构、填写率、匹配率） | `docs/design.md` §4 数据事实 |
| `06-开发需求（80%范围）.md` | 数据流、8 个模块、Excel 结构、状态机 | `docs/proposal.md` + `docs/design.md` |
| `07-技术设计.md` | 选型、表结构 DDL、引擎伪码、API、里程碑 | `docs/design.md`（Phase 3 收敛） |

> 注意：归档文档里的机台序列号、零件号、订单号为真实业务标识，仅在私有库中留存，不得外发。
