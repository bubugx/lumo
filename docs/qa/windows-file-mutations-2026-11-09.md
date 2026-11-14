# Windows 文件移动底层与内部恢复屏障

本阶段补齐句柄相对文件移动原语，并把内部恢复屏障、原生会话版本和发布回执接到受保护的 Windows 活动账本。**文件移动原语尚未接入完整 writer 事务；Windows 公开活动接纳、原生上下文接纳及恢复入口仍关闭。整体 P1–P3 目标继续进行。**

## 文件移动与准备

`checkpoints/windows/mutations.rs` 以 `Directory` 和 `Entry` 封装固定目录与可移动对象。源对象通过 `NtCreateFile(RootDirectory)` 打开，持有读、写、删除权限，拒绝写入和删除共享；实际长名称、类型、完整卷/128 位文件身份与单一硬链接均需通过检查。祖先目录句柄覆盖整个操作，不使用拼接路径重新打开源对象。

`Entry::rename_to` 使用 `NtSetInformationFile(FileRenameInformation)` 和已固定的目标父目录句柄。同卷检查与空目录检查在调用前完成，整个 flags/ReplaceIfExists 区域清零，目标已存在时必须拒绝覆盖。移动后再次校验名称和完整身份，并要求同步成功；不能把同步失败解释为移动没有发生，后续事务调用方必须先保存 planned 步骤，再依据实际两端身份进行补偿。

`rename_record.rs` 独立构造对齐的 32/64 位原生结构，使用当前 Windows ABI 的字段偏移复核。准备文件和目录仅允许在验证过当前 SID/受保护 DACL 的私有暂存目录内独占创建；文件有界写入、同步并重复读取校验。恢复时打开已有暂存目录使用仅打开语义，备份目录丢失会报错，绝不重新创建后冒认原备份。

## 内部恢复屏障

`activity::Exclusive` 及其内部 `advance_native`、发布回执实现现可在 Windows 编译，并使用已有的范围锁与受保护 SQLite 账本。操作仍要求匹配的宿主、恢复 ID、files-applied 屏障、会话/账号命名空间、原生分支和发布摘要。公开 Agent/PTY 活动与原生上下文接纳没有开放。

发布提交由调用方借用受保护连接创建事务，再交给 `Proof::commit`；没有给 Windows `Ledger` 增加 `DerefMut`，不能把其中的 SQLite Connection 换出并绕过文件/VFS 守卫。释放前的只读连接有显式作用域，先关闭短数据库连接，再转换工作区锁。恢复锁的有界等待区分真实锁错误与竞争；Unix 的旧布尔接口复用同一个实现，保持失败时拒绝接纳。

## 已执行验证与未执行范围

- macOS 与实际 Ubuntu ARM64 的完整检查点回归各 **149 通过 / 8 明确忽略 / 0 失败**，其中新增两项可移植结构测试覆盖 Unicode、32/64 位布局、拒绝覆盖字段及无效名称/句柄参数。忽略项仍保留各自环境或子进程入口原因。
- 最终共享活动专项在 macOS 和 Linux 各 **13 通过 / 3 子进程入口忽略 / 0 失败**。子进程入口由对应父测试调用，不表示忽略了父场景。
- 完整 Rust 回归最终为 macOS **493 通过 / 32 明确忽略 / 0 失败**，Linux **492 通过 / 31 明确忽略 / 0 失败**。Windows 的非测试生产 library 交叉检查也通过，`windows-mutations-windows-production-check.log`；不能把它当作 Windows 运行证据。
- 最终 Windows x64 测试程序编译并链接通过，日志 `windows-mutations-cross-link-verified.log`。中途 `Ledger` 不能隐式转换为 `Connection` 的编译失败日志保留为 `windows-mutations-cross-link-final.log`；修复使用显式借用和短连接作用域，未放宽守卫接口。
- Windows 新增六项常规原语测试，覆盖拒绝覆盖、源句柄固定和反向移动、身份替换、丢失/非私有暂存目录、独占准备、硬链接、空目录及实际子进程终止后的反向移动。另有一项需要符号链接权限的明确忽略测试，以及供父测试调用的子进程入口。新增内部版本/发布测试覆盖屏障阶段、幂等版本、错误分支拒绝、发布重放和摘要冲突，并明确断言公开入口仍关闭。**这些 Windows 测试仅已编译，尚未在 Windows 运行。**
- macOS 和 Linux 的实际 Tauri/WebKit 客户端联合恢复验收分别在 `2026-11-08T22:41:48.376Z`、`2026-11-08T22:40:52.984Z` 通过：生产 App/公开 IPC、真实 Git/SQLite、持久协议 CLI 子进程覆盖文件与原始 index、未跟踪文件和历史保留、精确原生分支、实际强退重启、删除来源后的救援补偿及保护期间 PTY 拒绝。受控 CLI 不是互联网模型内容正确性验收。

机器证据为 `work/agent-install-research/windows-mutations-result.json`，保留源码摘要、编译产物摘要、日志和两个独立原生结果。当前阶段没有安装新的生产应用、发布更新源或部署服务器。

官网使用指南同步明确了联合恢复的系统范围：目前适用于 macOS/Linux，Windows 暂不提供该操作，避免通用描述使 Windows 用户误以为可用。官网检查、本地生产构建和 Chrome 生产站点验收通过；覆盖首次/再次加载、WebGL 降级及桌面/手机指南布局，结果 `windows-mutations-website-result.json`。部署仍随整体批次推进。

## 下一事务层的必要工作

1. Windows writer 使用完整文件身份，复用现有持久 planned/moved/reversing/reversed 日志，前向及补偿移动都在固定源句柄下复核身份与内容；不截断为 Unix inode。
2. 处理新建项目文件和目录的目标权限继承，保留原对象备份的 ACL/属性；不能把私有暂存的受保护 ACL 不加区分地发布到项目。文件模式、符号链接、备用数据流和只读属性策略需明确验证，不静默降级。
3. 验证文件/目录同步及重命名的实际 Windows 持久性语义，补齐原始 index 替换、失败补偿、各个退出位置与强退恢复。同步失败保留日志和现场，不吞掉错误使测试通过。
4. 完整 Windows App/IPC、真实 PTY、跨实例活动与原生上下文验收通过后，再开放公开能力；现有仅编译证据不满足这一门槛。

Windows 权限和同步设计参考官方 [CreatePrivateObjectSecurityEx](https://learn.microsoft.com/en-us/windows/win32/api/securitybaseapi/nf-securitybaseapi-createprivateobjectsecurityex) 与 [FlushFileBuffers](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-flushfilebuffers)；查阅文档不代替目标文件系统的原生验证。
