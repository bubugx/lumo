# 部署空间

面向部署工程师的服务器、环境与集群管理插件。连接信息全局保存，不随会话切换丢失；每个会话单独选择部署环境。界面采用 Lumo 公共组件、主题与空态，按概览、服务器、环境与集群、服务管理、执行与传输、执行记录组织。

## 使用

1. 构建包含部署宿主能力的 Lumo 客户端（最低 0.1.30），构建此插件。在“工具配置 → 插件 → 导入插件”选择本目录，启用部署读写与 Agent 工具权限。
2. 添加服务器：名称、SSH 地址/端口、账号、系统，以及密码、私钥（可带口令）或本机 SSH Agent 认证。获取并核对主机指纹后保存。
3. 新建环境，选择开发/预发布/生产阶段及服务器。集群可以配置 control-plane、worker、database 等节点职责。
4. 在插件顶部或会话输入区选择当前会话环境。点击“交给部署工程师”添加任务草稿，再由用户发送任务；也可直接向部署工程师描述部署目标。
5. 在执行记录查询实时输出、退出码和最终状态。失败可重新执行，进行中的任务可取消。客户端重启后未完成记录标为中断，不自动重复部署。

支持 Linux/macOS/BSD 的 SSH + POSIX shell；Windows 服务器需开启 OpenSSH，远端使用 PowerShell。无需预装宝塔、Lumo Agent 或其他控制面板。systemd、Docker、Windows 服务、macOS launchd 可直接查询和管理；缺少运行时时会返回真实错误，Agent 可按任务使用命令安装和配置。

## Agent 接入

通过 `tools_search({query:"deploy"})` 查找模块 `plugin:lumo.deploy`，用 `tools_load` 按需加载（宿主每次最多八项），再调用返回的准确工具名。通常先调用 `deploy_context` 核对目标，再 `deploy_inspect` 检查系统。

| 工具 | 用途 |
| --- | --- |
| deploy_catalog | 全局服务器与环境的非敏感配置 |
| deploy_context | 当前会话所选环境、服务器与节点职责 |
| deploy_inspect | 系统、资源、运行时与服务探测 |
| deploy_exec | Shell / PowerShell 命令，部署、构建和运维 |
| deploy_service | systemd、Docker、Windows、launchd 服务操作 |
| deploy_transfer | SFTP 上传项目文件或下载会话产物 |
| deploy_job | 查询任务输出、退出码和终态 |
| deploy_history | 当前会话的部署记录 |
| deploy_cancel | 请求取消任务，核对远端终止结果 |
| deploy_cluster | 使用已授权节点配置集群职责 |

远端操作是异步任务，使用唯一 commandId。相同 ID、相同参数返回原任务，不重复执行；相同 ID 不同参数报错。返回 job ID 后必须用 deploy_job 查询到终态，再检查健康与版本。配置集群职责只记录拓扑，实际 Kubernetes、Docker Swarm、数据库或负载均衡安装由 Agent 根据任务执行并验证，不预先宣称集群已建好。

Agent 不能新增连接、读取连接密码/私钥、信任主机或自行绑定环境，只能操作用户已为当前会话选择的节点。用户面板可独立管理全局服务器。取消和超时会尽力终止远端进程；断网或权限不够时记录“远端状态待核对”，不能等同于已经停止远端服务。

## 文件与凭据

元数据和执行记录保存在 `~/.lumo` 实例的统一数据库部署表中，按插件隔离；SSH 凭据使用现有宿主本地 credentials 存储，不返回面板、Agent 工具或会话。Unix 凭据目录 0700、文件 0600。私钥认证临时文件在系统临时目录创建，用后删除。

上传限制在当前项目/会话工作目录，下载进入 `<项目>/.lumo/sessions/<会话>/artifacts/<任务>/`，遵循客户端目录策略。单文件上限 128 MiB，临时传输文件失败后清理，成功后重命名到目标。日志上限 512 KiB，超限仍持续读取远端输出，避免远端进程阻塞；最多六项并发任务。

## 开发与验证

```sh
pnpm --filter @lumo-app/deploy build
pnpm --filter @lumo-app/deploy test
node plugins/deploy/tests/browser.mjs
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml deployment --lib
```

真实 SSH 回归需要隔离 OpenSSH 端点，详见 `tests/README.md`。Windows 的编码与服务脚本有单元覆盖，当前工作机的实连回归使用 macOS OpenSSH；没有把未实际连接的 Windows 服务器称为已实测。
