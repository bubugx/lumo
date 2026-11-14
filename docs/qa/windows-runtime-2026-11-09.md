# Windows 实际运行续验

本次已在隔离 Windows 11 Pro ARM64（26300）中实际运行后端测试。早期 x86_64 程序通过 Windows 自带的 x64 转译执行；后续已使用实际 ARM64 后端测试程序，不将其性能套用到 x64 实机。系统安装、官方 Git 2.56.0.windows.4 和 OpenSSH 均已就绪。完整客户端、WinGet 和公开恢复入口尚未通过验收，最终发布仍未执行。

## 最新完整回归与性能续验

为实际 ARM64 测试补齐编译时路径对应的源码夹具、Node/Git 和仅供 QA 的 Python 运行时后，完整回归取得 **477 通过、2 失败、30 明确忽略**，日志 `work/qa-vms/windows-fixture-portability-full.log`。早期缺失夹具、控制台编码和路径预期引起的失败没有计作产品通过；Python 协议测试夹具现在明确读写 UTF-8，产品及插件没有新增 Python 依赖。宿主准备测试仍对完整跨端预期作深比较，Windows 路径及编码、摘要转换由独立前端算法核对。

剩余两项涉及检查点保存期限/缺失完整快照。旧版本清理的实际 Windows 拒绝访问已用持久回收标记和接纳门锁修复，专项 **8 通过、1 子进程入口忽略**，详见[版本保留验收](cli-generation-retention-2026-11-09.md)。没有开放尚未验收的公开恢复入口。

Git 元数据查询由八次独立进程合并成三次并行查询，保留索引/分支/文件二次核验和两秒总期限。共享索引及带换行的工作区路径明确拒绝，不解析成错误的仓库绑定。改后 Windows 检查点专项 **20 通过**，千文件冷/重复保存 **1984/1551ms**，日志 `work/qa-vms/windows-batched-checkpoints.log`。八路文件读取实验反而触发超时，已恢复四路并发；失败日志 `work/qa-vms/windows-eight-readers-thousand.log` 保留，未扩大期限或删除核验。当前以 SHA256 `b2965caceee749d9123edf8b34e344b079f73d770baf405ab4e5d409cec123f7` 的四路并发 ARM64 程序重新执行全量，日志 `work/qa-vms/windows-batched-metadata-full.log`；已经完成：**480 通过、0 失败、30 明确忽略**，耗时 445.16 秒。之前两项失败均在本次完整回归通过。实际客户端 WebView2/IPC/PTY 和安装矩阵仍需独立验证，未将后端通过当作全部通过。

## 已发现并修复

- 初次测试程序缺少 Common Controls v6 manifest，系统加载时报告 `TaskDialogIndirect` 不可用。生产客户端已有该资源。新增 `scripts/build-windows-qa-tests.mjs` 从 Cargo 构建消息定位生产 `resource.lib`，为独立测试程序链接同一个资源并输出摘要，避免把测试启动失败误报为产品失败。
- 固定目录句柄只允许 READ 共享，导致后续改名、硬链接及文件事务目标父目录打开时发生 sharing violation。目录共享改为 READ/WRITE、继续拒绝 DELETE；普通文件仍拒绝写入/删除共享。扩大目录共享前保持原固定句柄并比较完整文件身份，读写前后重新验证普通目录类型。
- 新增实际 junction 重解析点转换测试，确认已固定目录被转换后不能将相对读取引向外部。修复后 Windows 文件原语 **46 通过 / 0 失败 / 5 子进程辅助入口忽略**；日志 `work/qa-vms/windows-native-focused.log`。
- 逐文件安全 spool 在 Windows 上成本过高。快照改为单个 Git `fast-import` 的长度定界 blob 输入，校验每个实际对象 ID；不输出 commit/ref/path 指令。新增包含伪 Git 指令及任意二进制的回归，检查原始字节、分支、标签、HEAD 和真实 index 不变。原先的遗留 spool 不被清理或修改。
- 原生内部测试夹具曾经过尚未开放的生产 Windows 接纳/恢复入口。Windows 单元测试现在直接覆盖相同内部登记和 source-ready 策略，生产入口仍保持关闭；不是提前开放产品能力。

## 最新 macOS 联合回归

最新 blob importer 完整 Rust：**511 通过 / 0 失败 / 34 明确忽略**，日志 `work/qa-vms/blob-import-macos-full.log`。实际 Tauri/WebKit 联合恢复、幂等重试、后续编辑保留、SIGKILL 重启及显式救援补偿通过，日志 `work/qa-vms/blob-import-macos-native.log`。

千文件专项冷保存约 343ms、重复保存约 295ms；它是该机器本次专项结果，不代替其他平台耗时。仍保持原 2 秒快照上限。

工作区类型检查与测试通过；桌面 201 项、服务端 24 项通过及 1 项环境跳过。

## Windows ARM64 性能续验

此前千文件捕获在重读后约 1658ms，剩余 Git 写入超出原 2 秒时限。将独立的索引/名称查询、HEAD/分支复核、清单 blob/工作树写入并行化，保留原期限、目录固定句柄、全量内容重读、索引与分支复核。没有通过放宽超时或缩减检查换取通过。

实际 Windows ARM64 程序重新构建并下载核验后，专项 **1 通过**：冷保存 **1785ms**、重复保存 **1440ms**。相同改动的 macOS 检查点测试 **23 通过**。证据：`work/qa-vms/windows-parallel-thousand-clean.log`、`work/qa-vms/checkpoint-parallel-macos.log`；这些是本次隔离虚拟机测量，不代表所有 Windows 电脑性能。

## 尚在执行

Windows 完整检查点复测、ARM64 本机指令集测试构建，以及后续完整后端、CLI 安装和客户端 IPC/PTY 验收。原始失败日志保留，尚未把部分通过当作整体完成。此次运行时修复使先前暂存的生产包过时，发布前必须重新构建并核验签名。
