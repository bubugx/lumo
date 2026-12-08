# pnpm 迁移验收（2026-11-05）

项目 JavaScript 依赖统一使用 pnpm 10.33.0，覆盖 15 个工作区（包含根目录和 AgentPlay viewer）。根目录 `packageManager` 固定版本，`pnpm-workspace.yaml` 定义工作区，内部包使用 `workspace:*`。删除 npm 锁文件及 viewer 的独立锁文件，仅保留根目录 `pnpm-lock.yaml`。Rust 继续使用 Cargo。

## 实现

- 安装、开发、检查、测试、构建、插件打包、客户端发布及部署脚本改为 pnpm，脚本参数直接传递。
- 根目录显式声明工具脚本依赖；AgentPlay 声明 viewer 工作区构建依赖，保证递归构建顺序。
- 开发使用提升式依赖布局，兼容 Expo 原生自动链接及现有原生路径。Figma 构建固定同一份 React / React DOM，避免多实例 Hook 错误。
- AgentPlay 许可证收集改为遍历实际安装的运行依赖图，不再读取已删除的 `package-lock.json`。
- Docker 使用固定版本 pnpm 和冻结锁文件；服务单独使用隔离布局，以免安装其他应用的生产依赖。安装范围实测为 81 个包。
- README、开发、迁移、移动端、更新签名、插件与部署说明已同步。当前安装与检查命令见[本机开发环境](../local-development.md)。

## 验证

| 检查 | 结果 | 记录 |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | 通过，15 个工作区 | `work/pnpm-final-install.log` |
| `pnpm run check` | 全工作区通过 | `work/pnpm-final-check.log` |
| `pnpm test` | 536 项通过，1 项 Redis 集群测试按环境跳过，0 失败 | `work/pnpm-final-tests.log` |
| `pnpm run build` | 桌面前端、官网、管理台、移动 Web、知识空间、设计稿和 AgentPlay 生产资源构建通过 | `work/pnpm-workspace-build.log` |
| 服务端纯生产依赖安装 | 新临时目录使用部署相同清单、根锁文件和安装参数通过；随后实际创建服务并请求 `/health` 返回 200 | `work/pnpm-server-production-install-isolated.log` |
| `pnpm run plugin:pack` | 知识空间打包通过，目标为项目 `work/` | `work/pnpm-plugin-pack.log` |
| AgentPlay `pnpm pack` | 预打包自动构建、许可证收集及 tgz 生成通过 | `work/pnpm-agentplay-pack.log` |
| 包内容 | 两个 tgz 不含 node_modules 或安装锁文件，发布清单不存在未解析的 `workspace:` 引用 | `work/pnpm-migration-verification.json` |
| 发布脚本参数 | `pnpm run release --help` 正常解析 | 本次终端验证 |

当前机器没有 Docker，因此本批未实际构建或运行容器镜像；已独立验证其依赖安装和服务启动链路。生产资源构建不等同于重新生成各平台原生安装包，本批未发布 npm 包或切换线上服务。
