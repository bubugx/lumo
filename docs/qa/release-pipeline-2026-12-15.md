# 客户端发布流水线改造验证

日期：2026-12-15。工作分支：`codex/release-pipeline`，基于 `4c560bf6db2afc48d9d2f9f903f5df02edc83922` 的独立工作区。本轮保留桌面 `0.1.69` 与移动 `0.1.25`，不创建真实 tag、Release，不连接生产 SSH。

## 改造范围

- Verify 增加主分支与 PR 验证、合并队列、过时运行取消、桌面版本一致性检查，以及 macOS / Windows Rust 检查和关键测试；汇总检查为 `Verified`。
- Prepare release 使用 Release Please 提出草稿版本 PR，同步桌面 JSON、Cargo、Cargo.lock 和版本化更新说明。显式 dispatch 机器人分支的实际 HEAD，避免依赖机器人 push 自动触发。准备中断后仍可查找既有 PR 恢复；已通过或正在运行的同版本验证不重复派发。发布完成后再次整理期间积累的主分支提交。
- Client release 固定已通过主分支 Verify 的 SHA，各平台记录来源与构建服务地址。全部附件、桌面签名和来源验证后，才打 tag 并公开 Release。公开附件不可覆盖，草稿可恢复上传。
- 官网同步单独重试，从公开 Release 校验元数据、来源、附件清单与服务地址后登记，再实际下载、验签和核对更新接口。拒绝旧任务回退官网下载与更新清单。

## 本地验证

| 验证 | 结果 |
| --- | --- |
| `pnpm run check` | 通过：ESLint、格式、工作区依赖、原生协议、架构与全部工作区类型检查 |
| `pnpm test` | 通过，退出 0 |
| 发布与部署脚本套件 | 56 项，55 通过，1 项已有持久 macOS 证书集成测试默认跳过 |
| 新增发布回归 | 24 项通过，使用真实 Ed25519 签名、临时文件和受控接口 |
| Desktop Vitest | 102 个文件、644 项通过 |
| AgentPlay viewer | 27 个文件、364 项通过 |
| Server | 38 项通过，1 项需要 Redis 集群的既有测试跳过 |
| `actionlint 1.7.12` | 三个工作流语法、表达式与 Actions 输入校验通过 |
| Release Please 配置 | 通过上游 JSON schema 校验 |
| 桌面版本检查 | package、Tauri、Cargo、Cargo.lock、manifest 和更新说明一致 |
| `git diff --check` | 通过 |

新增测试还覆盖同版本后续提交的检查构建、公开版本源提交冲突、只重试同步和普通主分支提交不重发；覆盖版本同步与缺少说明时不写入、Windows CRLF、跨平台来源 / 移动版本 / 正式构建类型 / 服务地址混用、损坏文件、错误签名公钥、来源 tag 冲突、上传中断恢复、草稿补全、公开附件不可覆盖、拒绝旧稳定版本、真实下载校验、更新接口一致性与较新官网清单保护。

详细本地日志位于工作区忽略目录 `work/qa/release-pipeline/check.log`、`test.log`。测试不会使用真实发布凭据。

## 尚需实际环境验证

本轮未运行真实 GitHub 多平台构建或生产官网同步，也未在 Windows 执行原生测试。新增 Rust job 的实际 runner、缓存与测试结果，以合并后 Actions 为准；本地工作区测试不能代替该验收。

启用前需在仓库允许 Actions 创建 PR，将 `Verified` 配成必需检查，并配置现有签名密钥及官网部署 SSH、固定主机公钥、管理员和服务地址。具体名称、正常发布与失败恢复步骤见[客户端发布流水线](../client-release-pipeline.md)。源码修改不会自动更改仓库 Settings 或 Secrets。
