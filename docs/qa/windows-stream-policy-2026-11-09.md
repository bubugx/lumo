# Windows 检查点的数据流与属性边界

本批补齐文件内容完整性策略，防止将只保存默认数据流的检查点误报为完整文件。它不开放 Windows 联合恢复；Windows 原生文件系统、同步、权限和完整客户端验收仍待取得，P1–P3 目标保持进行中。

## 行为与实现

现有检查点清单表示普通文件的内容、Git 模式和文件大小，未表示 Windows 命名数据流和特殊文件属性。Windows 读取路径现在通过已固定文件句柄查询 `FileStreamInfo`，按实际数据流记录验证，而不只拒绝含冒号的路径。普通名称指向的文件即使含 `Zone.Identifier`、其他命名数据流或目录附加数据，也不能作为完整快照保存；原文件及其数据流保持原样。系统不支持数据流枚举时明确拒绝，不将“不支持查询”解释为“没有其他数据”。

文件只接受当前清单能够处理的普通属性组合。只读、隐藏、系统、压缩、加密、稀疏等尚未表示的属性会给出不可完整保存的原因，不隐式清除属性或提升权限。目录只读标志虽不按普通文件的方式限制读写，也不在移动时静默丢弃。归档位作为普通写入的系统记账状态允许存在；本策略不宣称保存所有 Windows 元数据。

`windows/streams.rs` 是与系统调用分离的有界记录解析和属性策略。它检查 24 字节固定头、UTF-16 名称、8 字节链表对齐、长度及下一个偏移、负大小、重复默认流和 128 KiB 上限。依据 Microsoft 文档，默认流既接受 NTFS 的 `::$DATA`，也接受其他支持文件系统可返回的空名称；不把缓冲区尾部当作额外记录。原生查询只在缓冲不足时有界增大缓冲，不使用路径重开代替句柄身份。

`windows/handles.rs` 在文件读取和目录枚举前后复查属性与数据流，并核对默认流大小和文件类型。`windows/mutations.rs` 在打开可移动对象以及移动前后复查；检测到不支持的内容时停止，若移动已经完成则由既有持久日志保留现场，不将报错误认为尚未修改。原对象的备份与补偿仍使用句柄相对、拒绝覆盖的移动。

## 测试范围

四项可移植测试覆盖普通/空默认流、空文件和大尺寸、缓冲尾部、任意顺序命名流、重复默认流、截断头和名称、越界/未对齐偏移、负值、非法 UTF-16，以及所有未支持属性位。它们可在 macOS/Linux 验证记录策略，不能证明 Windows API 的运行行为。

Windows 原生用例进一步断言：通过普通名称读取含附加流的文件和目录被拒绝，原默认及命名流均保留；只读/隐藏文件读取失败后属性和内容不变，明确复原属性后普通读取可继续；可移动后端拒绝命名流和只读来源，不生成替换或备份。这些用例已交叉编译，尚未在 Windows 执行。

数据流与属性实现只涉及 Windows 句柄代码和新增的可移植策略。macOS/Linux 实际客户端联合恢复证据继续使用同批 `windows-admission-{mac,linux}-native-result.json`；没有把这些结果标作 Windows 验收，也没有为 Windows 专属改动重复宣称新的 Unix 原生验收。

同批最终 Linux 完整回归另外暴露 CLI 操作锁被并行 fork 短暂继承导致的误报，已通过修复前确定性失败用例确认并修正，详见[CLI 版本保留验收](cli-generation-retention-2026-11-09.md)。该跨平台修正另做完整回归和官方 CLI 原生安装验证，不计作数据流 API 的 Windows 运行证据。

## 最终本地结果

- macOS 完整 Rust **510 通过、33 明确忽略、0 失败**，日志 `windows-streams-mac-rust-complete.log`。
- 实际 Ubuntu ARM64 完整 Rust **509 通过、32 明确忽略、0 失败**，日志 `windows-streams-linux-rust-fixed.log`。保留原失败批次，未覆盖成成功日志。
- 新增四项数据流/属性策略和真实 fork 回归均包含在上述完整结果内；Windows 原生用例已编译但未运行。
- Windows x64 非测试 library 检查与完整测试程序编译、链接通过，日志 `windows-streams-production-check-complete.log` 和 `windows-streams-cross-link-complete.log`。
- macOS/Linux 均重新启动隔离 Tauri/WebKit 客户端，经生产 UI 和原生 IPC 完成官方 Codex 0.167.0 的安装、更新、检测、幂等重放及移除，并确认用户配置未变。结果为 `windows-streams-{mac,linux}-cli-result.json`，没有执行模型任务或改动用户全局 CLI 安装。此处没有重跑七天退役策略的三个后台周期，相关既有证据仍在版本保留验收文档中。

用户已确认暂时没有 Windows 测试环境；当前仍明确区分内部实现/交叉编译和目标系统运行，未开放未验收的公开恢复能力。用户也再次明确整体完成后需要重新编译打包客户端、更新下载/更新源并部署服务器，发布仍属于完整目标的必要交付。

## 官方契约参考

- [FILE_STREAM_INFORMATION](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_file_stream_information)：默认流的两种名称、文件系统支持边界及不足缓冲语义。
- [FILE_STREAM_INFO](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_stream_info)：记录布局和 8 字节对齐。
- [GetFileInformationByHandleEx](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-getfileinformationbyhandleex)：按句柄查询及无流时的 `ERROR_HANDLE_EOF`。

编译、回归、源文件摘要及系统能力边界记录在 `work/agent-install-research/windows-streams-result.json`。官网的 macOS/Linux 联合恢复范围保持准确。本批没有安装或发布新的生产客户端、插件或站点。
