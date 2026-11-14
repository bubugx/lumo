# 本地 Windows 原生验收环境准备

用户没有可用的 Windows 电脑或虚拟机。本批在工作区准备独立环境，避免把交叉编译当作原生运行；用户已明确同意微软许可，Windows 安装器已启动；操作系统已完成安装并进入 Windows 桌面，产品原生验收未完成。

## 已完成

- 经微软官网正常浏览器流程选择 Windows 11 ARM64 英文镜像，下载 **8,528,523,264 字节**，SHA256 与官网核验表的 `8992f2d2cfd2fa647e579e9eb31fc21f34da8333c29b6170fde17d2ed6623e9c` 完全一致。没有关闭 TLS 或绕过安全页面。此前直接 API 请求的拒绝也保留，未当作成功。
- 下载官方 UTM **5.0.8**，校验 GitHub 发布摘要，并通过完整签名检查。直接 GitHub 域名超时，使用同一官方 GitHub asset API 下载成功；不是第三方镜像。
- UTM 原生界面读取和官方自动化接口超时，未据此重复创建或启动虚拟机。官方 app 内的 QEMULauncher 依赖继承的应用沙箱，直接运行被 OS 拒绝；没有修改或重新签名这个官方程序。
- 从同一官方 `v5.0.8` 标签取得 `QEMULauncher/main.c`、`Bootstrap.c`、`Bootstrap.h`，保留 Apache 许可头，编译独立 QA 命令行启动器。它加载原签名的 QEMU framework；仅本地启动器声明硬件虚拟化 entitlement，没有关闭系统签名、TLS、SIP 或修改官方 app。
- 实际 QEMU **10.0.12** / HVF / host CPU 探测成功创建硬件虚拟机，QMP 返回 `prelaunch`，随后正常 `quit` 并退出 0。它没有启动 Windows，也不证明 Windows/WinGet/文件恢复可用。
- VirtIO 驱动 ISO **0.1.271** 已下载，摘要与 Lima 官方 Windows 模板声明一致：`bbe6166ad86a490caefad438fef8aa494926cb0a1b37fa1212925cfd81656429`。
- 配置已通过 Lima **2.3.0** 验证并创建为 `lumo-windows-arm64`：4 CPU、6GiB RAM、80GiB 磁盘、TPM、UEFI、无宿主目录挂载、不转发用户 SSH agent、不加载用户公钥。原 Linux QA VM 已正常停止，原数据保留。

## 当前关口

用户已明确同意接受微软 Windows 11 许可并安装这台测试机。实际启动后，QMP 截图确认安装器未识别到 TPM 2.0；TIS 与 CRB 两种虚拟接口均保留失败证据。仅对此隔离测试机采用 Lima v2.3.0 官方模板记录的 `tpm: false` 安装检查兼容方式，已通过 TPM 检查。随后安装器未发现 VirtIO 系统盘，按 UTM 官方 ARM64 Windows 向导改用 NVMe 后成功安装并进入桌面；不改动宿主安全设置。这些准备不等于 Windows 产品验收通过。

Windows 安装、网络驱动、OpenSSH 和官方 Git 已完成，独立后端测试已实际运行并发现目录共享问题；修复与原生证据见 [运行续验](windows-runtime-2026-11-09.md)。仍需完成全套后端、完整客户端 IPC/PTY、CLI 安装与 WinGet 验收。当前公开 Windows 检查点恢复/清理入口仍关闭。ARM64 系统上的 x64 程序运行证据需要明确标注为系统自带的 x64 转译，不能冒充实际 x64 硬件性能。

## 文件与运行方式

环境配置：`work/qa-vms/lumo-windows-arm64.yaml`；Lima 数据：`work/qa-vms/lima/lumo-windows-arm64/`；下载及工具：`.tools/qa-windows/`。这些不加入产品运行依赖，不安装到 `/Applications`。

已获许可，本次使用以下运行方式：

```sh
LIMA_HOME=/path/to/Lumo/work/qa-vms/lima \
PATH=/path/to/Lumo/.tools/qa-windows/bin:$PATH \
.tools/qa-lima/v2.3.0/bin/limactl start --tty=false lumo-windows-arm64
```

Lima 对 shell 包装器给出未签名警告；真正执行的是已声明 hypervisor entitlement 的本地 Mach-O 启动器，其 HVF 实际探测已通过。警告保留于 `work/qa-vms/windows-create.log`，没有通过修改系统策略隐藏警告。

机器记录：`work/qa-vms/windows-environment-result.json`、`windows11-arm64.iso-download.json`、`utm-download-verified.json`、`virtio-download-verified.json`、`qemu-hvf-probe-result.json`。官方来源快照和校验日志同目录保留。

安装后通过离线 QA 介质补齐网络驱动与 OpenSSH：官方 ARM64 OpenSSH MSI 和 PortableGit 均核对官方 SHA-256，另含 Windows x64 测试程序。介质只供隔离 VM 使用，不加入产品依赖。后端程序已实际执行，完整产品验收仍未完成；桌面启动截图不能代替运行验收。
