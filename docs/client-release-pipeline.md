# 客户端验证、版本、发布与官网同步

本流程管理桌面客户端版本、四个平台的构建产物、GitHub Release、官网下载清单与桌面签名更新。服务端部署、移动端版本号和 npm 插件发布继续使用各自的版本与入口。

## 流程与职责

入口是 `.github/workflows/client-release.yml`：固定来源 SHA、校验版本及成功的主分支 Verify，判断本次是否需要构建或同步，并将决定写入 Actions Summary。普通功能提交没有改变桌面版本时，到这里结束。自动入口只接受主分支 Verify 完成；手动恢复从 `main` dispatch，并在 `ref` 中指定 SHA 或 tag。创建版本 tag 不再触发另一轮构建，避免发布凭据或人工恢复创建标签时重复编译。

实际发布调用 `.github/workflows/client-release-build.yml`。只有需要构建或同步的运行进入发布并发组；检查构建使用独立的并发组。这样普通 Verify 完成事件不再排在一小时的构建后面，也不会占用正式发布的等待位置。正式发布仍串行执行，既有防版本回退检查继续生效。GitHub 的并发组不保证 FIFO，并且只保留一个等待运行；应在当前版本完成发布和官网同步后，再合并下一份版本 PR。

```mermaid
flowchart TD
  A[主分支 Verify 成功 / 主分支手动运行] --> P[计划：固定 SHA、版本、验证记录]
  P -->|版本未变化| N[记录无需发布，结束]
  P -->|新构建| W[Linux：实际创建同源 tag 和私有草稿]
  W -->|新构建| F[macOS 证书与更新密钥实际签名预检]
  F --> B[四平台并行构建]
  P -->|复用成功归档| R[检查运行身份、四平台成功记录和归档有效期]
  R --> W
  W -->|复用成功归档| V
  B --> V[汇总：来源、大小、哈希、签名校验]
  V --> G[草稿上传、核对附件、公开 Release]
  P -->|已公开版本 / sync| S[官网同步]
  G -->|publish| S
  S --> E[公网下载、验签、更新接口验收]
```

产品构建始终 checkout 计划中经过验证的 SHA。汇总与官网同步另外 checkout 计划中的 `tooling_sha`，并在该目录安装其冻结依赖。自动发布使用刚通过 Verify 的来源提交作为工具版本，避免主分支在验证结束前又有新提交时，依赖尚未验证的新工具而失败。手动恢复使用本次工作流提交中的工具，该提交也必须有成功的主分支 Verify。修复发布脚本后可以恢复旧版本，无须改变旧 tag 或重新编译客户端。汇总仍从产品源码目录读取移动版本，所有平台的 `release-source.json` 必须匹配原始产品 SHA。

## 正常发布

1. 功能 PR 使用 Conventional Commits 的 squash 标题合并，例如 `fix: correct task recovery`、`feat: add task filters`。`fix` 默认递增 patch，`feat` 默认递增 minor，破坏性变更遵循 Release Please 的 SemVer 规则；普通文档和维护提交通常不单独触发版本递增。
2. `Verify` 始终检查工作区。原生输入改变、路径未分类、比较失败、比较基线没有成功的主分支 Verify，或手动 / 合并队列执行时，在 macOS、Windows 检查 Rust 库并运行 preparation、任务持久化和 Git 操作测试。仅文档、界面或服务目录改变，且基线已有成功主分支验证时，允许跳过原生矩阵；Rust、锁文件、脚本、协议、编译内嵌资源及未知路径仍要求原生验证。`Verified` 同时检查分类结果、工作区结果以及原生矩阵的成功或符合条件的跳过，分类失败不放行。PR 更新会取消同一 PR 的旧验证。仓库分支规则应将 `Verified` 设为主分支必需检查。
3. 主分支验证成功后，`Prepare release` 自动创建或更新一份草稿 Release PR。它更新 `apps/desktop/version.txt`、桌面 package、Tauri、Cargo、Cargo.lock、Release Please manifest，以及 `docs/releases/<version>.json` 更新说明。移动端和插件版本不随之修改。
4. 核对版本与说明，将 Release PR 标为可评审并合并。机器人通过 `GITHUB_TOKEN` 写入分支后显式 dispatch `Verify`，保证验证属于该分支的实际 HEAD，不依赖机器人写入再次触发 push 事件。
5. 合并后的 `Verify` 成功时，`Client release` 检测桌面版本是否相对第一父提交改变。普通主分支提交不会重发同一版本。目标 SHA 必须在当前 `main` 历史中，并有本仓库同一 SHA 的成功 `Verify` push 记录。
6. 正式新构建先在 Linux 重新确认来源通过主分支 Verify，使用与最终发布相同的凭据实际创建固定来源 tag 和私有草稿。写入 403 会在分配 macOS runner、编译四平台之前停止。随后在 macOS 解码、导入既有 P12，核对固定证书指纹，并对小文件实际签名；更新私钥也对小文件签名，使用既有公钥验证内容和签名绑定的版本。失败时停止四平台编译。四个平台固定 checkout 产品 SHA 后构建，每个平台输出 `release-source.json`，记录 SHA、桌面和移动版本、平台、检查或正式构建类型、构建时的服务 origin。
7. 汇总步骤要求所有平台齐全，逐一核对来源、版本、服务地址、文件大小、SHA-256，以及三种桌面更新的签名和签名绑定的版本。验证后生成 `release-provenance.json`，保存源提交和全部附件的哈希清单。
8. 所有产物验证成功后才向预检创建的私有草稿上传安装包。上传后再次核对完整附件清单，再公开 Release。预检不上传占位安装包，也不公开草稿。相同来源和版本重试时复用 tag 和草稿；已经公开的附件保持不可变。
9. 官网同步从已公开 Release 重新读取并核对元数据、附件哈希及源 tag，然后登记下载清单与签名更新。最后实际下载产物核对 SHA-256、验签，并检查官网清单、旧版本更新接口和当前版本的 204 响应。

桌面 macOS ARM64、macOS Intel、Windows x64 的签名更新与 Android APK 同批分发。Android 保持现有独立移动版本和开发预览签名，不将其声明为正式应用商店签名包；Apple 持久应用身份签名与 Tauri 更新签名也继续分别校验。

## 一次性仓库配置

在仓库 Settings → Actions → General 允许 GitHub Actions 创建 PR。默认发布使用工作流的 `GITHUB_TOKEN`。若实际 tag / Release 写入仍被 GitHub 拒绝，可配置专用于本仓库的 `LUMO_RELEASE_TOKEN`；预检、上传和同步使用同一凭据选择。它需要 Contents 写入、Actions 读取，以及完成 Release PR 标签登记所需的 Issues 写入、Pull requests 读取。具体缺失权限以 GitHub 响应为准，不能仅凭 YAML 或仓库默认权限推断。脚本不从本机登录自动复制 token，也不自动创建仓库 Secret。Release PR 保持草稿，用户审核并合并后进入正式发布。

将分支保护或 ruleset 的必需检查设为 `Verified`，并按团队规则要求 PR 与人工评审。工作流包含合并队列支持；是否启用队列由仓库设置决定。仓库设置不会因为修改 YAML 自动改变。

配置以下 Actions Variables：

| Variable | 用途 |
| --- | --- |
| `LUMO_PUBLIC_ORIGIN` | 客户端内嵌服务与官网的 HTTPS origin |
| `LUMO_UPDATER_PUBLIC_KEY` | 已分发客户端使用的 Tauri / Minisign 公钥，继续沿用现有密钥 |
| `LUMO_MACOS_ARM64_RUNNER` | 可选；留空使用 `LUMO_MACOS_INTEL_RUNNER`，两者都为空时使用 `macos-26-intel` 交叉构建。只有确认本仓库可获得原生 ARM runner 后，才设置为 `macos-26` 等已验证标签 |
| `LUMO_MACOS_INTEL_RUNNER` | 统一选择 Intel 原生验证、签名预检、Intel 构建及默认 ARM 交叉构建主机；未设置为 `macos-26-intel`，本仓库已验证备用 `macos-15-intel` |

配置以下 Actions Secrets：

| Secret | 用途 |
| --- | --- |
| `APPLE_CERTIFICATE` | 现有持久 macOS 签名 P12 的 base64 |
| `APPLE_CERTIFICATE_PASSWORD` | P12 密码 |
| `TAURI_SIGNING_PRIVATE_KEY` | 与更新公钥配对的签名私钥 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 更新私钥密码；无密码时可为空 |
| `LUMO_DEPLOY_SSH_KEY` | 官网现有部署账号的 SSH 私钥 |
| `LUMO_DEPLOY_KNOWN_HOSTS` | 已核对的服务器主机公钥记录，不在 CI 临时信任扫描结果 |
| `LUMO_DEPLOY_HOST` | SSH 目标，例如 `deploy@host` |
| `LUMO_DEPLOY_ADMIN` | 现有 Lumo 管理员邮箱，远端更新登记用于审计 |
| `LUMO_RELEASE_TOKEN` | 可选；默认 CI token 无法执行发布写入时使用本仓库专用的发布凭据；不用于客户端构建或 PR 验证 |

服务器继续使用现有 `/opt/lumo` 目录、`lumo-api-1` 容器和部署账号权限。签名与官网同步的配置在构建前检查，缺少配置会停止，不生成替代密钥。

macOS 预检使用临时 keychain，并在成功或失败后清理。预检和构建都继续使用 `apps/desktop/src-tauri/macos-signing.json` 中的固定身份。预检不会保存 P12、签名私钥或其密码到日志、附件和源码。

临时 keychain 必须加入用户搜索列表，供 `codesign` 取得已导入的私钥；仅传 `--keychain` 不足以避免授权等待。预检保存并在退出时恢复原搜索列表，再删除临时 keychain。2026-12-17 使用既有加密 P12 的真实签名检查定位并修复了这一问题；可在配置既有签名备份的 macOS 上以 `LUMO_VERIFY_RELEASE_P12=1` 运行对应回归，其他环境默认跳过该凭据集成检查。

## 手动检查和失败恢复

在 Actions → Client release → Run workflow，工作流分支选择 `main`，`ref` 填已经通过主分支验证的完整 SHA 或 tag。留空时使用本次运行对应的主分支提交。

| mode | 行为 |
| --- | --- |
| `check` | 四平台检查构建，桌面使用临时更新密钥，macOS 使用独立检查身份；不创建 tag 或 Release |
| `draft` | 构建并完整校验，上传为草稿 Release，不同步官网 |
| `publish` | 构建、校验、公开 Release 并同步官网；已有公开 Release 时直接进入同步，不重建附件 |
| `sync` | 仅从既有公开 Release 重试官网同步与公网验证 |

构建失败时可重跑失败 job；同一 workflow run 已成功的平台产物保留 14 天。预检创建的 tag 和私有草稿固定到原始已验证提交。修复构建环境或发布工具时可以继续重试同一版本；若必须改变产品源码，需要递增版本，不能移动既有 tag。上传失败时，已创建的同源 tag 与草稿继续使用；草稿中的不完整或不匹配附件可以替换。正式公开后，附件不允许删除、替换或改变源提交。

例如，只有 macOS Intel 构建失败时，在该运行选择 **Re-run failed jobs**。不要选择 Re-run all jobs，否则会主动重编译另外三个已经成功的平台。

四个平台已构建成功、发布步骤失败时，可以在新的手动运行中选择 `source=build`，`ref` 保持原始源 SHA，`artifact_run_id` 填原 `Client release` 运行 ID，并使用 `mode=draft` 或 `publish`。工作流验证原运行属于本仓库主分支、其工作流提交通过 Verify、四个平台 build 均成功后，直接下载同一批产物，再完整核对来源、版本、哈希与签名。产物过期或任一平台未成功时，需要重新构建。

这一恢复入口使用当前已通过主分支 Verify 的工作流提交中的发布工具，客户端版本配置和产物仍固定在原源 SHA；因此发布脚本修复后可以恢复既有版本，无需重新编译。`mode=sync` 配合原运行 ID，也可以使用已验证的新工具修复既有版本的分发。GitHub 的按标签查询不返回草稿；发布器会另外分页查找草稿，同标签有多个草稿时稳定恢复最早的一个。

官网同步失败后优先重跑 `sync` job，或者用 `mode=sync`、`ref=v<version>` 发起新运行。下载清单发布与更新数据库登记均可重试；旧运行不能把较新官网下载或签名更新清单回退。两个登记步骤不承诺跨文件系统与 SQLite 的分布式事务，部分完成时以相同版本重试收敛。

如果已经公开的安装包确实需要修改，创建新版本；不要移动已有 tag，也不要覆盖公开附件。

| 失败位置 | 恢复入口 | 是否重新编译 |
| --- | --- | --- |
| 版本计划或配置检查 | 修复实际配置后重新运行相同 ref | 尚未开始编译 |
| tag / 草稿写入预检 | 根据完整 GitHub 错误修复发布凭据，再重跑失败任务 | 尚未开始签名或编译 |
| 签名预检 | 恢复原 P12、对应密码或更新密钥后重跑失败 job | 预检成功后才开始 |
| 某个平台构建 | 原运行 Re-run failed jobs | 只重跑失败平台 |
| 汇总、GitHub API 或上传 | 原运行重跑失败 job；发布工具已修复时使用 `artifact_run_id` | 复用成功归档 |
| 公开 Release 后官网同步 | `mode=sync`、`ref=v<version>` | 否；无需旧构建归档 |
| 归档已过期或缺失 | 从同一已验证源码重新构建 | 是；不能跳过来源和签名校验 |

复用归档时，计划阶段要求旧运行为本仓库主分支的已完成 Client release，工作流来源提交通过 Verify，四个平台均有成功构建记录，并且四份 `client-<platform>` 归档未过期。支持改造前的直接构建 job 和改造后的可复用工作流 job。下载后仍重新核对产品来源、版本、哈希和签名。同步一个已经公开的版本时，不要求保留这些构建归档。

GitHub 读取请求遇到网络错误、429、部分 5xx 或明确限流的 403 时，最多尝试三次，单次重试等待不超过 5 秒。普通权限 403、404、较长限流直接失败，错误保留 HTTP 状态、GitHub request ID、结构化错误消息和要求的权限；凭据与控制字符会被过滤。POST、PATCH 和上传不做盲目重试；重跑发布步骤时先读取既有草稿和附件，再补齐缺失内容。

分发验收以并发 2 完整下载并校验产物，不跳过哈希或签名。临时读取错误最多三次，等待不超过 5 秒，所有尝试共用单个读取预算：元数据 30 秒、安装包 5 分钟。权限、缺失文件、JSON、哈希和签名错误直接失败；某项失败会中止其他正在读取的产物，不会继续登记成功。

遇到 `Resource not accessible by integration` 时，核对失败请求、job 的实际 token 权限、仓库规则与限流状态。不能仅凭 YAML 中的 `contents: write` 就判断仓库一定接受写入。恢复方式是先修复实际权限问题，再复用已验证归档；不要通过移动 tag 或覆盖公开附件绕过错误。历史 0.1.70 的 403 未取得足够证据定位到某一条仓库规则，本次不将其宣称为已重现并修复。

## 构建速度与缓存

Intel macOS runner 可通过仓库变量 `LUMO_MACOS_INTEL_RUNNER` 统一选择，未设置时使用 `macos-26-intel`。此变量同时作用于原生 Verify、签名预检、Intel 客户端构建，以及未单独配置 `LUMO_MACOS_ARM64_RUNNER` 时的 ARM64 交叉构建主机。遇到 GitHub 报告无法获取 hosted runner 时，可选择官方支持的 `macos-15-intel` 作为备用，并先验证对应的主分支提交。 runner 切换不改变客户端目标架构、签名证书、公钥或来源 SHA。

| 平台 | Runner | 构建与缓存 |
| --- | --- | --- |
| macOS ARM64 | 默认 `macos-26-intel`；可通过 `LUMO_MACOS_ARM64_RUNNER` 显式选择已验证的原生 ARM runner | 目标固定为 `aarch64-apple-darwin`，使用 Rust 依赖缓存；默认配置优先保证 runner 可分配 |
| macOS Intel | `macos-26-intel` | 原生 `x86_64-apple-darwin`，沿用已有 Rust 缓存 key |
| Windows x64 | `windows-2025` | 原生 MSVC，沿用已有 Rust 缓存 key |
| Android ARM64 | `ubuntu-24.04` | JDK 17、固定 SDK / NDK / CMake 版本；缓存项目 `.tools/gradle`，启用 Gradle build cache |

Node 堆上限继续为 8 GiB，避免已经发生过的 Vite 默认堆内存溢出。pnpm 使用冻结 lockfile 和 store 缓存。Rust 禁用 release 增量编译；缓存按系统、架构、目标和依赖区分，不合并 Verify 的测试 profile 与 release profile。正式安装包、更新归档和 APK 已经压缩，Actions 上传使用 `compression-level: 0`，避免再次压缩消耗 CPU。

版本计划和 tag / 私有草稿预检仅使用 Node 内置模块，不安装工作区依赖。汇总与官网同步使用隔离 linker，只安装 `@lumo/server...` 的生产依赖；实际的客户端与签名预检继续使用完整冻结依赖。这样避免在每个元数据 job 恢复约 263 MB 的完整 pnpm store、安装 Expo、编辑器和插件构建工具。最小安装回归已在不含其他 app、插件和根开发依赖的临时目录中通过：78 项依赖条目，离线 store 安装及模块加载共 1.07 秒；这不是 GitHub 冷网络耗时的承诺。

服务端部署的同源 CI 复用、SSH 预检、有限并发构建及分阶段耗时见[平台部署](platform-deployment.md#部署验证与耗时记录)。

签名预检固定使用已验证可用的 Intel runner，不依赖可选的 ARM 构建容量。2026-12-17 的真实运行发现 `macos-26` 预检持续排队、未分配 runner；仓库历史 `3134cc3` 也记录过 ARM hosted 容量不可用。仅凭镜像目录存在该标签不能证明本仓库当前能获得容量，因此默认恢复 Intel，原生 ARM 作为显式配置入口。

缓存可被淘汰，依赖、Rust 版本和 runner 镜像变化也可能使其失效。冷构建仍需完整编译。Gradle 缓存以及可选原生 ARM 构建的实际提速，要以成功分配 runner 后的冷运行和热运行测量；不能把排队、历史汇总或同步耗时当作四平台构建耗时。

暂不改变现有 Rust 的 `opt-level=s`、thin LTO、`codegen-units=1`，也不删除模型、渲染和其他运行功能来缩短编译。构建速度优化集中在 runner、缓存、排队和失败恢复。

## 近期故障与耗时审查（2026-12-16）

核对了公开 GitHub API 中最近 30 次 Client release 运行及代表性运行的 job / step 时间，同时核对仓库发布记录和保留的 0.1.70 错误日志。以下为客户端构建 step 的实际耗时，包含前端、原生编译及打包，不将整个 step 都记为 Rust 编译时间。

| 发布 / 运行 | ARM64 macOS | Intel macOS | Windows | Android | 结果与原因 |
| --- | --- | --- | --- | --- | --- |
| [0.1.65 / 48594417055](https://github.com/bubugx/lumo/actions/runs/48594417055) | 44:11 | 48:02 | 17:53 | 6:03 | 发布成功；整轮 56:33，两个 macOS 均使用 Intel runner，尚无 Rust 构建缓存步骤 |
| [0.1.66 / 49092522873](https://github.com/bubugx/lumo/actions/runs/49092522873) | 45:48 | 26:11 | 18:20 | 4:15 | 发布成功；整轮 49:19，ARM64 仍为 Intel 交叉构建 |
| [0.1.69 / 49435855381](https://github.com/bubugx/lumo/actions/runs/49435855381) | 未开始 | 未开始 | 19:35 | 0:44 后失败 | macOS 证书导入失败；Android 在构建 step 失败，公开注解未给出足够细节，未猜测其具体原因 |
| [0.1.70 / 49693649130](https://github.com/bubugx/lumo/actions/runs/49693649130) | 45:47 | 38:51 | 19:38 | 4:04 | 四平台构建成功；后续 Release 创建 403，重复尝试后人工恢复。更早一轮另发生过证书导入失败和 Vite 约 2 GiB 堆溢出 |
| [0.1.71 / 49713236429](https://github.com/bubugx/lumo/actions/runs/49713236429) | 52:52 | 34:32 | 10:38 | 6:10 | 四平台与汇总验签成功，发布步骤失败；整轮 59:41。仓库根 API 尾斜杠问题已由既有 `5291074` 修复 |
| [0.1.72 / 49859417437](https://github.com/bubugx/lumo/actions/runs/49859417437) | 42:00 | 43:50 | 16:21 | 5:22 | 四平台、发布及官网同步全部成功；正式发布运行共 55:31，来源固定为 `1c22ee9` |

另一个[普通主分支运行 49714953472](https://github.com/bubugx/lumo/actions/runs/49714953472) 于 04:02:36 UTC 创建，计划 job 到 04:49:37 UTC 才开始：等待 **47 分 01 秒**，实际计划只运行 **20 秒**，构建、发布与同步全部跳过。此前全工作流的 `client-release` 并发组把无须发布的计划也锁在长构建后面；入口与实际发布分离直接消除了这类排队。

0.1.71 的 ARM64 job 还用了 2:54 保存 Rust 缓存。因此不能把“配置缓存”视为已经证明提速；必须比较命中情况、恢复和保存开销。Windows 同轮的构建 step 为 10:38，低于此前多轮约 18–20 分钟，但版本和 runner 同时变化，不能把全部差异归因于缓存。

已经合入远端的修复（`b62b24d`、`431d61b`）包括归档恢复、分页查找草稿、组件型 Release Please 分支发现，以及生成元数据的 Prettier 格式化。本轮在保留这些修复后继续优化，不重复创建版本 PR 或重新发布历史版本。

判断一次发布成功，应同时确认该运行确实执行了 `release` 和需要的 `sync`，二者成功，附件和公网验收记录完整。仅有计划 job 成功、其余全部跳过的绿色运行，表示“本次无须发布”。

2026-12-17 的 0.1.72 正式运行在修复 runner 分配和预检 keychain 搜索列表后完成：真实签名预检为 2 秒，汇总与公开 Release 的 job 为 50 秒，官网同步与公网验收 job 为 49 秒，公开附件共 12 个。此前的最终源码 Verify 为 [49857343053](https://github.com/bubugx/lumo/actions/runs/49857343053)，其工作区、Windows 和 macOS 原生检查均成功。最初因 ARM runner 无法分配而取消的运行不计入 55:31。

两个 macOS 构建都恢复了 Rust 的部分匹配缓存；ARM64 的 Rust release 编译记录为 38:37，Intel 为 39:20，远高于签名和上传耗时。Intel 保存 Rust 缓存另用 2:52。对比 0.1.71，ARM64 和 Android 构建 step 分别缩短约 20.6% 和 13.0%，Intel 和 Windows 则分别增加约 26.9% 和 53.8%；源码、依赖及缓存状态不同，这些是观测值，不是受控性能实验，也不足以承诺每次几分钟完成。当前已验证的是四平台发布与官网同步链路；macOS 编译仍是主要耗时。

## 0.1.73–0.1.77 的补充审查（2026-12-18）

以下读取各正式运行的最终 job / step 时间。总历时从首轮创建到最终成功，包含重试和恢复；0.1.77 的四平台只编译一次。

| 版本 / 正式运行 | ARM64 macOS | Intel macOS | Windows | Android | 总历时 | 尝试次数 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [0.1.73 / 49972663855](https://github.com/bubugx/lumo/actions/runs/49972663855) | 34:09 | 23:30 | 15:21 | 1:41 | 42:37 | 1 |
| [0.1.74 / 50025932174](https://github.com/bubugx/lumo/actions/runs/50025932174) | 29:15 | 28:15 | 15:28 | 1:50 | 38:36 | 1 |
| [0.1.75 / 50108996230](https://github.com/bubugx/lumo/actions/runs/50108996230) | 32:22 | 32:25 | 17:02 | 2:36 | 44:03 | 1 |
| [0.1.76 / 50216140401](https://github.com/bubugx/lumo/actions/runs/50216140401) | 36:41 | 22:27 | 13:07 | 2:22 | 43:55 | 1 |
| [0.1.77 / 50240006444](https://github.com/bubugx/lumo/actions/runs/50240006444) | 36:22 | 36:44 | 15:43 | 2:08 | 78:54 | 4 |

0.1.77 首次签名预检无法获取 hosted runner，四平台尚未开始。重试获取 runner 后完成全部构建，但创建 tag 和 Release 分别收到 403；使用已有登录账号恢复同一批附件后，原 CI 复核并完成同步。检查当时 job 实际权限包含 `Contents: write`，本轮只读查询仓库 ruleset 列表为空；这些证据仍不足以证明 403 对应哪条 GitHub 规则。旧客户端丢弃了错误正文，本轮补上结构化错误、要求的权限与请求 ID，后续可据实际错误处理。

同轮三个桌面构建均完整命中 Rust 依赖缓存，Windows Rust release 为 14:02，macOS Intel 为 32:58，ARM64 为 34:10；缓存显示 up-to-date。因此主要编译时间不能解释为缓存未启用，也不能通过重新上传相同依赖缓存消除。继续保留现有优化和签名参数，后续若调整 LTO、codegen 或使用原生 ARM runner，需要独立测量包体、性能和设备兼容性。

当前改动将写入能力检查提前、缩小元数据依赖、按已验证基线判断是否需要原生矩阵、让部署复用同一干净提交的 CI，并修复验收读取和浏览器等待。新工作流尚需真实 CI 检查和下一轮发布测量；没有将此次本地回归宣称为已解决 hosted 容量、GitHub 权限规则或所有平台编译耗时。

## 本地归档与既有手动入口

保留 `source=archive` 应急路径。每个平台使用新版 `pnpm run client:build <platform>` 从同一干净提交构建，将输出分别放在归档分支的 `mac-arm64/`、`mac-x64/`、`windows-x64/`、`android/` 下。每个目录都必须包含构建器生成的 `release-source.json`。填写 `artifact_ref` 后，归档仍经过同样的汇总、签名、来源与版本校验，不执行归档中的脚本。检查构建不能导入为正式发布。

`check` 仅支持 `source=build`；验证已签名归档时使用 `draft`，可以在公开前完成完整校验。

自动同步要求 Release 带有新版来源清单。已有历史 Release 仍可通过本地既有操作入口登记，未设置 `LUMO_RELEASE_SHA` 时保留历史元数据兼容：

```sh
pnpm run release --tag v0.1.69 --verify
```

本机部署配置仍由 `deploy/.env.local` 加载，显式环境变量优先。`--verify` 需要配置更新公钥。此入口只登记已发布客户端，不部署服务端，也不发布 npm 插件。

仅维护版本元数据时，可在 Release PR 工作区运行：

```sh
node scripts/desktop-release-version.mjs --write
pnpm exec prettier --write apps/desktop/package.json apps/desktop/src-tauri/tauri.conf.json .release-please-manifest.json
node scripts/desktop-release-version.mjs --check
```

`version.txt` 为桌面版本输入；写入命令先验证更新说明，再同步其他文件，不修改第三方依赖版本。

## 证据与验证范围

Actions 保留 `release-metadata` 和 `distribution-verification` 两份产物，包含版本清单、来源 SHA、附件哈希、更新说明及公网检查结果，保留 90 天。签名密钥、SSH 私钥和服务器运行配置不会写入这些文件。

本地回归测试使用真实 Ed25519 签名与临时文件，模拟 GitHub 接口和分发服务，覆盖版本漂移、混合来源、错误公钥、上传中断、公开附件不可覆盖、源 tag 冲突、旧版本发布和官网回退、分发下载损坏及更新接口不一致。`actionlint` 检查工作流语法与表达式。

本轮本地执行 `node --experimental-strip-types --test scripts/tests/*.test.mjs`：70 项，68 通过，2 项持久证书 / P12 集成检查按默认条件跳过，0 失败。另以既有加密 P12 显式运行 `LUMO_VERIFY_RELEASE_P12=1 node --experimental-strip-types --test scripts/tests/release-preflight.test.mjs`，3 项全部通过，实际签名后恢复了原 keychain 搜索列表。新增验证使用真实 Tauri 临时密钥签名，拒绝错误公钥和损坏私钥；覆盖归档过期 / 缺失、可复用 job 名称、主分支持续推进时的工具固定、旧版本同步的工具验证、读取重试上限和写入不盲重试。发布相关脚本的 ESLint、全部变更文件的 Prettier、四个工作流的 actionlint 1.7.12 校验均通过。actionlint 本轮禁用了未安装的 ShellCheck 集成，不将其记作 ShellCheck 验证。

最终源码在 GitHub 的 Linux 工作区验证中，发布脚本 70 项内 65 通过、5 项 macOS 条件检查跳过，0 失败；桌面 821 项、AgentPlay viewer 364 项全部通过，服务端 41 项通过、1 项依赖 Redis 的集成检查跳过。macOS 和 Windows 原生 Verify、持久 P12 的 CI 签名预检以及四平台正式打包均已实际通过。0.1.72 的公开 Release 与官网同步成功，证明了本次已配置 Secrets 和服务器 SSH 权限可用；本地和 CI 验证不等同于每个平台的实际安装验收。原生 ARM64 runner 容量、Gradle 冷热缓存收益和后续发布成功率仍需继续观察。
