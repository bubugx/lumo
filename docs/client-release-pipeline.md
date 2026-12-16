# 客户端验证、版本、发布与官网同步

本流程管理桌面客户端版本、四个平台的构建产物、GitHub Release、官网下载清单与桌面签名更新。服务端部署、移动端版本号和 npm 插件发布继续使用各自的版本与入口。

## 正常发布

1. 功能 PR 使用 Conventional Commits 的 squash 标题合并，例如 `fix: correct task recovery`、`feat: add task filters`。`fix` 默认递增 patch，`feat` 默认递增 minor，破坏性变更遵循 Release Please 的 SemVer 规则；普通文档和维护提交通常不单独触发版本递增。
2. `Verify` 检查工作区，并在 macOS、Windows 检查 Rust 库，运行 preparation、任务持久化和 Git 操作测试。PR 更新会取消同一 PR 的旧验证；合并队列的 `merge_group` 也执行同一验证。仓库分支规则应将 `Verified` 设为主分支必需检查。
3. 主分支验证成功后，`Prepare release` 自动创建或更新一份草稿 Release PR。它更新 `apps/desktop/version.txt`、桌面 package、Tauri、Cargo、Cargo.lock、Release Please manifest，以及 `docs/releases/<version>.json` 更新说明。移动端和插件版本不随之修改。
4. 核对版本与说明，将 Release PR 标为可评审并合并。机器人通过 `GITHUB_TOKEN` 写入分支后显式 dispatch `Verify`，保证验证属于该分支的实际 HEAD，不依赖机器人写入再次触发 push 事件。
5. 合并后的 `Verify` 成功时，`Client release` 检测桌面版本是否相对第一父提交改变。普通主分支提交不会重发同一版本。目标 SHA 必须在当前 `main` 历史中，并有本仓库同一 SHA 的成功 `Verify` push 记录。
6. 四个平台固定 checkout 该 SHA 后构建。正式桌面更新签名必须与仓库公钥匹配；每个平台输出 `release-source.json`，记录 SHA、桌面和移动版本、平台、检查或正式构建类型、构建时的服务 origin。
7. 汇总步骤要求所有平台齐全，逐一核对来源、版本、服务地址、文件大小、SHA-256，以及三种桌面更新的签名和签名绑定的版本。验证后生成 `release-provenance.json`，保存源提交和全部附件的哈希清单。
8. 所有产物验证成功后才创建 `v<version>` tag 和草稿 Release。上传后再次核对完整附件清单，再公开 Release。创建 tag 与发布由同一流水线执行，不依赖 `GITHUB_TOKEN` 推送 tag 去触发另一个工作流。
9. 官网同步从已公开 Release 重新读取并核对元数据、附件哈希及源 tag，然后登记下载清单与签名更新。最后实际下载产物核对 SHA-256、验签，并检查官网清单、旧版本更新接口和当前版本的 204 响应。

桌面 macOS ARM64、macOS Intel、Windows x64 的签名更新与 Android APK 同批分发。Android 保持现有独立移动版本和开发预览签名，不将其声明为正式应用商店签名包；Apple 持久应用身份签名与 Tauri 更新签名也继续分别校验。

## 一次性仓库配置

在仓库 Settings → Actions → General 允许 GitHub Actions 创建 PR。代码中的权限已按工作流设置，不需要新增长期 GitHub PAT。Release PR 保持草稿，用户审核并合并后进入正式发布。

将分支保护或 ruleset 的必需检查设为 `Verified`，并按团队规则要求 PR 与人工评审。工作流包含合并队列支持；是否启用队列由仓库设置决定。仓库设置不会因为修改 YAML 自动改变。

配置以下 Actions Variables：

| Variable | 用途 |
| --- | --- |
| `LUMO_PUBLIC_ORIGIN` | 客户端内嵌服务与官网的 HTTPS origin |
| `LUMO_UPDATER_PUBLIC_KEY` | 已分发客户端使用的 Tauri / Minisign 公钥，继续沿用现有密钥 |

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

服务器继续使用现有 `/opt/lumo` 目录、`lumo-api-1` 容器和部署账号权限。签名与官网同步的配置在构建前检查，缺少配置会停止，不生成替代密钥。

## 手动检查和失败恢复

在 Actions → Client release → Run workflow，工作流分支选择 `main`，`ref` 填已经通过主分支验证的完整 SHA 或 tag。留空时使用本次运行对应的主分支提交。

| mode | 行为 |
| --- | --- |
| `check` | 四平台检查构建，桌面使用临时更新密钥，macOS 使用独立检查身份；不创建 tag 或 Release |
| `draft` | 构建并完整校验，上传为草稿 Release，不同步官网 |
| `publish` | 构建、校验、公开 Release 并同步官网；已有公开 Release 时直接进入同步，不重建附件 |
| `sync` | 仅从既有公开 Release 重试官网同步与公网验证 |

构建失败时可重跑失败 job；同一 workflow run 已成功的平台产物保留 14 天。上传失败时，已创建的同源 tag 与草稿继续使用；草稿中的不完整或不匹配附件可以替换。正式公开后，附件不允许删除、替换或改变源提交。

四个平台已构建成功、发布步骤失败时，可以在新的手动运行中选择 `source=build`，`ref` 保持原始源 SHA，`artifact_run_id` 填原 `Client release` 运行 ID，并使用 `mode=draft` 或 `publish`。工作流验证原运行属于本仓库主分支、其工作流提交通过 Verify、四个平台 build 均成功后，直接下载同一批产物，再完整核对来源、版本、哈希与签名。产物过期或任一平台未成功时，需要重新构建。

这一恢复入口使用当前已通过主分支 Verify 的工作流提交中的发布工具，客户端版本配置和产物仍固定在原源 SHA；因此发布脚本修复后可以恢复既有版本，无需重新编译。`mode=sync` 配合原运行 ID，也可以使用已验证的新工具修复既有版本的分发。GitHub 的按标签查询不返回草稿；发布器会另外分页查找草稿，同标签有多个草稿时稳定恢复最早的一个。

官网同步失败后优先重跑 `sync` job，或者用 `mode=sync`、`ref=v<version>` 发起新运行。下载清单发布与更新数据库登记均可重试；旧运行不能把较新官网下载或签名更新清单回退。两个登记步骤不承诺跨文件系统与 SQLite 的分布式事务，部分完成时以相同版本重试收敛。

如果已经公开的安装包确实需要修改，创建新版本；不要移动已有 tag，也不要覆盖公开附件。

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

实际 GitHub 多平台构建、仓库 Secrets 和服务器 SSH 权限，需要在合并后由首次工作流验证；本地模拟不等同于真实发布或客户端安装验收。
