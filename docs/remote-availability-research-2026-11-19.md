> 后续实现与实际验收已完成，最新状态见 [实现与验收记录](qa/remote-availability-2026-11-19.md)。下文保留调研时的代码与环境结论，不代表实现后的现状。

调研日期：2026-11-19（Asia/Shanghai）。目标是让手机在电脑熄屏、锁屏或睡眠后，仍能启动 Lumo 工作。用户已确认当前问题发生在“没有合盖，只是熄屏或锁屏”时。本文基于当前工作区代码、这台 Mac 的只读电源检查，以及 Apple、Microsoft、Tauri 和 PiKVM 的公开资料；没有进行锁屏复现、Windows 真机测试或远程唤醒实测，没有修改系统电源设置和产品代码。

**结论：熄屏、锁屏持续工作可以实现，应作为第一阶段；真正睡眠后的按需唤醒需要额外的硬件或系统能力。** 普通 CLI、文件处理、编译、测试和无界面浏览器任务，通常不需要点亮显示器或解锁桌面。推荐先实现“接电时保持远程可用 + 原生后台处理手机请求”，再按设备能力增加 Wake-on-LAN（WOL）和局域网唤醒桥接。不能把“自动重连”“后台服务”“开启网络唤醒”中的任意一项，单独当作完整方案。

这份报告补充了 [11 月 1 日的初步方案](remote-wake-plan.md)。新增重点是现场睡眠证据、WebView 依赖、Windows Modern Standby 限制、Mac DarkWake 的处理、企业硬件方案，以及能区分故障来源的验收方法。

**现场证据说明系统确实睡过，但还不能据此认定每次手机断连的唯一原因。**

当前工作区所在设备为 MacBook Pro、Apple M1 Pro、macOS 14.4.1。只读结果如下：

| 证据 | 本次观察 | 能说明什么 |
| --- | --- | --- |
| `pmset -g custom` | 接电和电池的 `sleep` 都为 `1` | 存在空闲系统睡眠配置；不能理解为锁屏后必然精确 1 分钟睡眠，实际还受显示状态和电源 assertion 影响 |
| 同上 | 接电 `womp 1`，电池 `womp 0` | 接电网络唤醒配置已开启，但不能证明自定义 Lumo 流量可以唤醒 |
| 同上 | `tcpkeepalive 1` | 系统有睡眠期间的网络辅助能力；不等于任意用户进程和 WebSocket 持续运行 |
| `pmset -g log` | 11 月 19 日 02:47:20、12:27:33 有 `Entering Sleep state due to 'Idle Sleep'`，均使用 AC | 已经存在真正进入空闲睡眠的记录，不只是显示器关闭 |
| 同上 | 下午大量 `DarkWake`、`Maintenance Sleep`；20:12:05 因 `UserActivity Assertion` 转为 FullWake | 系统维护唤醒不能等同于持续运行 Lumo 的正常工作状态 |
| `pmset -g assertions` | 检查时未看到 Lumo 持有防空闲系统睡眠请求 | 没有现场证据证明 Lumo 在保持系统在线；瞬时检查不证明历史上从未有其他保护 |
| 产品代码检索 | 没有找到 IOPM 防睡眠、Windows Power Request、系统唤醒恢复监听或系统登录自启接入 | 当前产品缺少这部分完整能力；`launch_agent` 是业务 Agent 启动函数，不能误认作 macOS LaunchAgent |

较可能的故障链为：显示器亮着时系统暂时保持活跃 → 锁屏或熄屏后允许空闲睡眠 → Lumo 进程和网络停止正常处理 → 中继心跳失效 → 手机显示电脑不可用。要把这条链确认为本次故障，需要记录手机断连的准确时间，与系统睡眠日志对齐。

**另一个独立问题是：Lumo 的远程操作还依赖桌面界面执行。**

| 代码位置 | 当前行为 | 对远程可用性的影响 |
| --- | --- | --- |
| `apps/desktop/src-tauri/src/remote.rs:120` | Rust/Tokio 维护 WebSocket、回复协议 Ping，并把收到的消息发给 `main` 窗口 | 已有原生网络层；不应描述为“整个连接都在前端” |
| `apps/desktop/src/lib/remote.ts:66` | JavaScript `setTimeout` 驱动退避重连 | 界面被节流、挂起或卸载时，重连可能延迟或无法触发 |
| `apps/desktop/src/lib/remote.ts:837` | 前端负责消息解密、信任握手和 `dispatchRemote` | Rust Socket 在线不代表手机指令能执行 |
| `apps/desktop/src/lib/remote.ts:911` | 前端订阅状态并通过定时器推送快照 | 可能出现后台任务仍在执行，但手机收不到最新结果 |
| `apps/desktop/src/lib/hub-runtime.ts:1044` | 前端准备后调用原生 `host_execution_start` | 已有原生执行器可复用，但手机请求进入执行器前还有界面依赖 |
| `apps/desktop/src-tauri/tauri.conf.json:14` | 主窗口没有配置禁用后台节流 | 需要验证主 WebView 隐藏、最小化、锁屏后的行为 |
| `apps/desktop/src-tauri/src/plugin_surface.rs:182` | 插件 WebView 已配置 `BackgroundThrottlingPolicy::Disabled` | 这个配置没有自动覆盖主窗口 |
| `apps/desktop/src-tauri/src/lib.rs` | 关闭主窗口时阻止关闭并隐藏窗口 | 隐藏场景是正常使用路径，不能只验收窗口一直显示的情况 |
| `apps/server/src/relay.mjs:75` | 每 20 秒 Ping；下一次检测仍无 Pong 就终止连接 | 通常约一个到两个心跳周期会发现失联；增加超时不能让睡眠电脑执行任务 |

Tauri 的 API 文档说明，隐藏或最小化 WebView 默认可能节流，甚至在大约 5 分钟后卸载页面；具体行为取决于平台和版本。`background_throttling` 配置支持 macOS 14+、iOS 17+，在 Windows 不受该 API 支持。[S8] 这台 Mac 的系统版本满足 macOS 侧条件，但仓库最低支持版本为 macOS 12，因此不能仅依赖这个开关覆盖全部用户。**这是代码层面的明确风险，还不是本次锁屏故障已经复现的原因。**

**需要分别定义以下产品状态。**

| 电脑状态 | 普通 Agent 能否工作 | 需要的能力 |
| --- | --- | --- |
| 熄屏，系统仍运行，用户会话保留 | 可以 | 稳定网络、后台宿主和凭证可用 |
| 锁屏，系统仍运行，用户会话保留 | 通常可以 | 不依赖桌面解锁；需要交互认证的操作单独等待处理 |
| macOS App Nap / WebView 节流 | 可能变慢或无法接收新工作 | 正确的活动声明、减少界面依赖；不能与系统睡眠混为一谈 |
| Windows S0 Modern Standby | 普通桌面程序不能默认持续执行 | 电源/执行请求及设备策略验证，或通过支持的唤醒来源恢复 |
| 传统睡眠 S3、Mac 系统睡眠 | 不能靠已暂停的 Lumo 自己接收并执行 | 硬件网络唤醒、局域网桥接、定时唤醒等外部路径 |
| Windows 休眠 S4 | 取决于硬件、驱动与进入方式 | 单独验证 WOL/唤醒定时器，不能沿用 S3 的结论 |
| 用户注销 | 当前用户会话的 App 通常已经退出 | 独立宿主服务、正确运行身份和凭证管理 |
| 重启后尚未完成登录或磁盘解锁 | 不能沿用锁屏保障 | 自启、磁盘解锁、服务身份和账户凭证分别设计 |
| 关机 S5 | 部分 PC 支持网络或带外开机 | 主板、网卡待机供电、固件支持；Mac 需核对具体硬件能力 |
| 完全断电 | 纯软件无法执行 | 先恢复供电，再依硬件能力开机；启动后仍需恢复宿主 |

操作系统桌面锁与“系统睡着”是不同维度。手机触发 CLI 工作不要求解除桌面锁；GUI 点击、屏幕录制、弹窗授权、钥匙串确认、UAC、安全桌面等任务则有额外约束。网页自动化使用无界面浏览器通常比控制当前桌面更适合无人值守，但网站登录、MFA 等仍可能要求人工处理。

**方案一：接电时保持远程可用，是当前问题最直接、依赖最少的解决路线。**

产品提供两个独立设置：

- “接通电源时保持远程可用”：开启期间允许锁屏、允许显示器关闭，但保持系统和后台接收器可运行。手机未连接时也要生效，否则用户下次想发起工作时电脑已经睡着。
- “执行任务期间防止自动睡眠”：保护长任务。它解决执行中断问题，单独使用不能解决闲置后无法接收第一条任务的问题。

电池模式可以另设限时可用和电量阈值，不应承诺任意电池、温度或系统策略下无限运行。普通系统活动请求也不能当作覆盖用户主动睡眠、关机、低电量保护的工具。

macOS 的实现使用 `IOPMAssertionCreateWithName` 创建 `PreventUserIdleSystemSleep` 请求，退出或关闭功能时释放。Apple SDK 明确说明它允许显示器变暗、睡眠，但阻止由于用户不活动造成的系统睡眠；合盖、Apple 菜单睡眠、低电量仍可能让系统睡眠。该请求在 DarkWake 中无效，因此“已经通过网络唤醒后如何保持工作”需要另做处理。[S1][S2]

App Nap 是另一个层次：执行实际用户任务时，按需使用 `NSProcessInfo.beginActivity` 表达活动生命周期，结束后释放。[S19] 不要假设原生主进程的活动声明自然覆盖 WebKit 的所有子进程；长期目标仍应是让远程任务执行不依赖 WebView。

Windows 原生实现优先使用生命周期清晰的 `PowerCreateRequest` / `PowerSetRequest(PowerRequestSystemRequired)`；结合实际宿主和 Modern Standby 测试评估 `PowerRequestExecutionRequired`。兼容路径可用 `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`，但要由持续存在的线程持有，并在同一线程清理；不能随手放到会切换线程的异步回调里。无需申请显示器常亮。[S3][S4]

Microsoft 明确规定：Modern Standby 在电池供电时，System/Execution 电源请求会在系统睡眠超时过去 5 分钟后终止；用户主动睡眠也有覆盖规则。[S4] 因此“Windows 笔记本电池上永远远程可用”不应成为未经硬件验证的承诺。

可以先做一个不改产品的人工验证：

```sh
# macOS：保持这个终端命令运行，测试 1 小时；Ctrl+C 可提前结束。
# -i 只阻止空闲系统睡眠，不要求显示器常亮。
caffeinate -i -t 3600
```

在已接电、Lumo 已配对的情况下启动命令，然后正常锁屏，分别等待 5、15、30 分钟从手机提交一个不需要 GUI 权限的新任务。命令在计时期间也会阻止电池上的空闲睡眠，测试中应保持接电。没有必要添加 `-d`（保持显示器亮）或 `-u`（模拟用户活动）。本次调研没有运行该命令，也没有替用户锁屏。

长期的手工设置可在 Mac“系统设置 → 电池 → 选项”开启“使用电源适配器供电且显示器关闭时，防止自动进入睡眠”；桌面 Mac 对应 Energy/能源设置，名称随版本不同。[S1] “唤醒以供网络访问”是另一项能力，不能替代这个设置。

Windows 手工验证可将“接通电源后使设备进入睡眠”设为“从不”，保留显示器自动关闭与锁屏。当前 Microsoft PowerToys Awake 文档还明确说明：锁屏时停止保持显示器常亮，但所选的保持唤醒模式继续生效。[S7] 这可作为临时验证工具，具体安装版本仍需实测；正式产品应有自己的生命周期管理和状态诊断。

**方案二：把远程接收、重连和任务提交真正放到原生宿主。**

建议从现有 Rust 网络层和原生执行器继续演进，而不是重新创建一套独立执行逻辑：

```mermaid
flowchart LR
    Phone[手机] --> Relay[认证中继]
    Relay --> Host[原生后台宿主]
    Host --> Auth[解密、设备信任、请求去重]
    Auth --> Run[任务队列与执行器]
    Run --> Events[持久化状态与事件]
    Events --> Relay
    UI[桌面界面] <--> Events
```

第一步可以在当前进程内移走对主 WebView 的关键依赖，不必立刻引入系统服务。随后再依据“退出桌面界面后也能工作”“注销后也能工作”等需求拆分独立宿主。

原生宿主需要承担：

- 连接状态机、主动心跳和读取超时；网络恢复和系统恢复后重建失效连接。服务端 Ping 的存在不能代替客户端在恢复后发现半开连接的能力。
- 配对凭证、加解密、可信设备认证和权限校验；迁移时不能把当前前端校验遗漏。
- 持久化请求 ID、任务受理和结果确认。手机没收到回执时查询原请求，避免因重试重复执行；复用和扩展现有执行记录与去重机制。
- 直接提交原生执行器，维护审批和取消，向手机提供快照与事件增量。宿主有网、任务已受理、任务开始运行和结果已送达应分别可观测。
- 系统恢复事件、网络变化、指数退避、重新认证、任务状态恢复及必要的断点补拉。

macOS 用户级 LaunchAgent 适合“用户已登录，锁屏后继续工作”；LaunchDaemon 属于另一种运行环境，不会自动继承登录用户的钥匙串和桌面权限。Windows 用户后台进程或登录任务可覆盖锁屏；Windows Service 可覆盖更早的生命周期，但 Session 0 隔离、用户配置目录、CLI 凭证和桌面访问要单独处理。[S13]

**后台服务不会让睡眠 CPU 自动运行。** Microsoft 的 Modern Standby 文档还说明桌面程序会被 DAM 暂停，第三方 Session 0 服务会被节流；24H2 起某些服务也可能被暂停。[S5] 原生宿主与电源管理必须一起设计。

**方案三：电脑真正睡着时，用在线的局域网设备替手机发送唤醒信号。**

可选桥接器包括支持 WOL 的路由器、OpenWrt 设备、NAS、树莓派、另一台常开电脑。手机在家使用同一局域网且目标网卡支持时，可以直接发送 WOL；手机在外使用蜂窝网络时，通常需要桥接器。

```mermaid
sequenceDiagram
    participant P as 手机
    participant C as Lumo 服务
    participant B as 在线路由器或 NAS
    participant H as 睡眠电脑
    P->>C: 请求唤醒已配对电脑
    C->>B: 有时效的认证唤醒请求
    B->>H: 局域网 Magic Packet
    H->>H: 硬件恢复并启动或恢复宿主
    H->>C: 重新认证并报告可执行能力
    C->>P: 电脑已恢复在线
    P->>H: 通过加密通道提交任务
    H->>P: 返回持久化受理回执
```

桥接器接到唤醒请求，不代表目标电脑已经可工作。产品必须等待宿主重新认证，并检查执行器和必要凭证可用；超时应明确返回“唤醒未成功”或“已开机但仍需处理登录”。

公网云服务通常不能直接向家庭 NAT 内广播。运行在目标电脑上的 Tailscale、ZeroTier 或普通 VPN 客户端，若已随电脑挂起，也不能自己接收唤醒指令。VPN 可以部署在在线路由器或桥接器上，提供到家庭网络的通道；很多三层 VPN 不转发二层广播，仍应让桥接器在本地发包。IPv6、公网地址、静态 ARP 或路由器 UDP 映射是特定环境可研究的路径，但不能成为消费级默认保障。

Windows 优先测试有线网卡、主板/UEFI 的 WOL 或 PCIe 唤醒、驱动的 Magic Packet 和唤醒权限。S3、S4、S5、Fast Startup、Modern Standby 必须分别检查，USB 网卡和扩展坞也不能默认具备同样能力。Microsoft 的 WOL 故障文档具体讨论 Windows 7/10，并明确区分显式休眠与快速启动的混合关机；不能把旧文档的一条结论无条件套到所有 Windows 11 电脑。[S9]

Mac 的“唤醒以供网络访问”针对支持的共享服务和网络条件，Apple 文档还涉及特定无线基础设施。[S2] Bonjour Sleep Proxy 是一种相关机制，但不能推导出任意第三方 WebSocket 都能唤醒。Intel/Apple silicon、接电/电池、内置网卡/USB 网卡、睡眠深度和系统版本都应实测；优先在固定接电、已验证的有线环境验收。

Mac 还有一个实现细节：WOL 可能先进入 DarkWake。Apple SDK 说明 `PreventUserIdleSystemSleep` 在 DarkWake 不生效；`NetworkClientActive` / `IOPMDeclareNetworkClientActivity` 可用于真实远程网络活动，在接电时保持 CPU、磁盘和网络可用，但受系统政策约束，客户端闲置后应释放。[S14] 原生宿主比依赖 WebView 更适合这条路径，但“网卡收到包 → 宿主获得运行机会 → 在暗屏下持续执行”仍需在实际机型证明，不能仅凭 API 文档宣布完成。

桥接请求只需包含目标设备标识、必要的网卡地址和短时凭证，不必传任务正文或系统密码。任务仍通过原有的端到端加密链路下发。若希望用户点一次就完成“唤醒并提交”，可以由手机保留待提交请求，在宿主上线后发送；手机退到后台仍要可靠交付，则需额外设计加密暂存、有效期、取消、去重和明确受理状态。当前移动端文档写明离线不排队执行命令，这一体验属于新增能力。

**方案四：利用已有远程桌面和系统网络唤醒，作为条件成立时的辅助入口。**

Windows Modern Standby 官方文档确实列出了 Wake on Remote Desktop，这说明存在操作系统支持的特定网络唤醒场景。[S6] 唤醒来源文档进一步限定此处的远程桌面/文件共享唤醒需要以太网连接，不能默认支持 Wi-Fi；USB 有线网卡也可能在待机时失去唤醒能力。[S17] 还需要满足具体设备、网络连通性、远程桌面设置及电源条件；Windows Home 不能作为内置 RDP 主机，Pro、Enterprise、Education 等受支持版本可以。[S12] 也不能因此推导出睡眠中的第三方 VPN 或 Lumo WebSocket 同样可达。

Mac 可使用系统“远程登录”提供 SSH，适合在电脑仍在线且已完成必要解锁时启动、诊断宿主。[S15] 屏幕共享、RDP、第三方远控可以处理某些 GUI 或登录问题，但这些软件的“远程唤醒”仍取决于支持的系统路径、同网段在线设备或硬件。它们不是绕开物理供电和系统睡眠限制的通用办法。

**方案五：对可用性要求更高的设备，使用带外管理或独立执行主机。**

| 方案 | 价值 | 使用条件和边界 |
| --- | --- | --- |
| Intel AMT / vPro 等 PC 带外管理 | 从正常 OS 之外控制开机、电源，部分配置支持远程控制台 | 只有适配硬件与已配置的管理功能可用；不是每台 Intel 或 Windows 电脑都有。具体机型和管理配置需另验，不能当作当前 Windows 功能已实现 |
| Apple Lights Out Management（LOM） | 官方提供远程启动、关机、重启 | 适用特定 Mac mini / Mac Studio / Mac Pro；要求同一 MDM、同一局域网子网、以太网、证书与另一台充当控制器的 Mac。本次官方支持列表没有 MacBook Pro [S10] |
| PiKVM / IP-KVM + 电源控制 | 独立设备提供画面、键盘，并可接 PC 主板电源按钮 | ATX 接线适合兼容台式 PC；MacBook 不具备通用 ATX 接口。预启动画面、视频输出和键盘接受情况按机型验证，不能保证所有 FileVault 画面都可操作 [S11] |
| 在线 USB/蓝牙输入桥 | 在支持外设唤醒的电脑上模拟受支持的输入唤醒 | 需要另一个在线硬件、对应系统唤醒权限和真实兼容性，无法自动绕过锁屏认证 |
| 智能插座 + 来电自动开机 | 少数固定台式机可作为恢复供电后的启动方式 | 必须具备相应固件支持；不适合作为执行中的日常断电“唤醒”。MacBook 有电池且行为不同 |
| 定时唤醒 | 按上班时间或固定周期恢复并检查工作 | macOS `pmset`、Windows 唤醒定时器各有硬件和电源条件；有等待时间，不能承诺手机随时立即启动 [S16] |
| 常开的低功耗主机或 NAS/小服务器 | 让日常开发笔记本可以休息，手机仍有执行节点 | 主机可仅做唤醒桥，也可直接执行任务；后者需同步工作区、依赖、权限和状态 |
| 云端执行节点 | 消除对家里笔记本电源的依赖 | 适合可迁移的仓库和无界面任务；本机文件、专有软件、设备外设、密钥和 macOS 专属流程不能自动迁移 |

若长期目标是“任何时候都能发起工作”，更稳健的架构是账户下有一个明确可用的执行节点，可以是接电桌面机、低功耗小主机或云节点；需要本机资源时再唤醒相应电脑。跨节点不能盲目重试，必须确认工作区版本、任务副作用和凭证归属。

**建议按以下顺序落地，不把硬件兼容性混入首期承诺。**

1. 完成故障分层和现场复现。记录锁屏/显示状态、睡眠/恢复、电源来源、原生连接最后收包时间、界面处理时延和任务回执。离线可能来自睡眠、断网、进程退出或界面暂停，不能只凭一次心跳超时就显示“电脑睡眠”。
2. 实现接电远程可用模式和执行中防睡眠。在支持的 macOS 上补主 WebView 的后台策略，作为过渡措施；同时检查 Windows 的具体后台行为，不使用无效的跨平台开关宣称问题已解决。
3. 将重连、信任握手、远程任务提交和事件同步移至原生宿主。补系统恢复后的重新认证、半开连接超时、状态补拉、任务去重和清晰的“已受理”回执。
4. 接入登录自启、崩溃恢复和明确的后台退出语义。按需要再提供独立宿主，验证用户会话、CLI 认证和操作系统权限。
5. 以可选功能增加局域网唤醒桥，按机型和网卡做兼容列表。支持“唤醒中 → 主机上线 → 可以执行”，不把发送 Magic Packet 当作成功。
6. 再考虑独立执行节点、云端加密暂存、企业带外管理。它们解决更高可用性需求，也引入部署和凭证管理成本。

建议的首期产品承诺是：“在接电、联网、已登录且远程模式开启的受支持电脑上，熄屏和锁屏后仍可从手机发起并完成后台任务。”手动睡眠、合盖、注销、系统升级重启、磁盘解锁和断电恢复应作为各自可见的能力状态。

**验收必须包含真实手机发起新任务，不能只检查 Socket 或已有任务还活着。**

| 场景 | 操作 | 需要证明 |
| --- | --- | --- |
| 接电熄屏 | 5 / 15 / 30 / 120 分钟后，手机提交新任务 | 宿主可执行、任务实际开始、结果到达；显示器可以继续关闭 |
| 接电锁屏 | 同上，且桌面始终锁定 | 普通 CLI 不依赖解锁，权限相关任务能明确等待 |
| 主窗口隐藏/最小化 | 隐藏超过 10 分钟再提交 | 超过常见 WebView 节流窗口后仍可处理 |
| 网络短断 | 断网后恢复，手机保留原请求 ID | 无需回到电脑操作，恢复状态一致，不重复执行 |
| 真正睡眠 | 无桥接器和有桥接器分别测试 | 无能力时报告不可用；有能力时等宿主确认后提交 |
| Mac DarkWake | 桥接唤醒，持续运行实际 CLI 任务 | 不只是出现一次 Wake 记录，任务能够完成并回传 |
| Windows 不同待机 | `powercfg /a` 确认 S3 或 S0 Low Power Idle 后分组 | 电源请求和唤醒行为与实际待机模型匹配 |
| AC 切换电池 | 启用模式后拔电源并观察阈值策略 | 用户能理解可用性变化，任务不会被误报成功 |
| 客户端崩溃/退出/登录自启 | 分别触发并重新登录 | 恢复受控，主动退出不被错误当作崩溃不断重启 |
| 重启和磁盘加密 | 保留 FileVault/BitLocker 实际配置测试 | 区分网络在线、磁盘可访问、用户已登录、CLI 已认证；不承诺自动跨越认证 |
| 远端手机网络 | 手机使用蜂窝网络，而电脑留在家中 | 验证真正的外网中继或桥接路径，而非只在同 Wi-Fi 下成功 |
| GUI 与 CLI | CLI、无界面浏览器、桌面自动化分别测试 | 每类任务能力独立，不能以 CLI 成功推断锁屏桌面自动化也成功 |

供后续定位使用的只读命令；Windows 诊断参数参见 Microsoft 文档。[S18]

```sh
# macOS
pmset -g custom
pmset -g assertions
pmset -g log
```

```powershell
# Windows，部分诊断需要管理员终端；本次未在 Windows 上执行。
powercfg /a
powercfg /requests
powercfg /lastwake
powercfg /devicequery wake_armed
powercfg /waketimers
# Modern Standby 设备可另外生成诊断报告：
powercfg /sleepstudy /output "$env:TEMP\lumo-sleepstudy.html"
```

本次已完成代码与官方依据交叉核对，没有进行强制睡眠或锁屏操作，也没有 Windows 实机和 WOL 兼容性结果。上面的验收项是实施后的验证要求，不能视为已通过的测试。

**资料与适用范围（2026-11-19 查阅）。**

| 编号 | 原始资料 | 本文用途 |
| --- | --- | --- |
| S1 | [Apple：设置睡眠与唤醒](https://support.apple.com/guide/mac-help/set-sleep-and-wake-settings-mchle41a6ccd/mac) | 熄屏时防自动系统睡眠、接电设置 |
| S2 | [Apple：睡眠时共享 Mac 资源](https://support.apple.com/guide/mac-help/share-your-mac-resources-when-its-in-sleep-mh27905/mac) | 网络访问唤醒的适用范围，不能泛化为任意流量 |
| S3 | [Microsoft：SetThreadExecutionState](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-setthreadexecutionstate) | 系统活动请求、显示器与用户主动睡眠的区别 |
| S4 | [Microsoft：PowerSetRequest](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-powersetrequest) | System/Execution 请求和 Modern Standby 电池限制 |
| S5 | [Microsoft：为 Modern Standby 准备软件](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/prepare-software-for-modern-standby) | 桌面应用暂停、服务节流及 24H2 相关行为 |
| S6 | [Microsoft：Modern Standby 网络连接](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/modern-standby-network-connectivity) | Wake on Remote Desktop 等特定受支持场景 |
| S7 | [Microsoft：PowerToys Awake](https://learn.microsoft.com/en-us/windows/powertoys/awake) | 当前文档的锁屏与显示器行为；以安装版本实测为准 |
| S8 | [Tauri：WebviewWindowBuilder.background_throttling](https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindowBuilder.html#method.background_throttling) | WebView 默认后台行为及平台支持限制 |
| S9 | [Microsoft：Wake on LAN 行为](https://learn.microsoft.com/en-us/troubleshoot/windows-client/setup-upgrade-and-drivers/wake-on-lan-feature) | S3/S4/S5、快速启动的差异；正文具体范围为 Windows 7/10 |
| S10 | [Apple：Lights Out Management](https://support.apple.com/guide/deployment/lights-out-management-payload-settings-dep580cf25bc/web) | 支持机型、MDM、局域网控制器与以太网要求 |
| S11 | [PiKVM：WOL](https://docs.pikvm.org/wol/)；[ATX 电源板](https://docs.pikvm.org/atx_board/) | 在线硬件发包和台式机电源按钮接入 |
| S12 | [Microsoft：允许远程桌面访问](https://learn.microsoft.com/en-us/windows-server/remote/remote-desktop-services/remotepc/remote-desktop-allow-access) | RDP 主机版本限制 |
| S13 | [Microsoft：交互式服务](https://learn.microsoft.com/en-us/windows/win32/services/interactive-services) | Session 0 与用户桌面的边界 |
| S14 | 本机 Apple SDK：`IOKit.framework/Headers/pwr_mgt/IOPMLib.h` 的 `kIOPMAssertPreventUserIdleSystemSleep`、`kIOPMAssertNetworkClientActive` 注释；Foundation `NSProcessInfo.h` | 防空闲睡眠、DarkWake、网络活动声明的准确语义；本机 `man caffeinate` 核对临时验证命令 |
| S15 | [Apple：远程登录](https://support.apple.com/guide/mac-help/allow-a-remote-computer-to-access-your-mac-mchlp1066/mac) | SSH 的系统入口 |
| S16 | [Apple：定时启动或关闭](https://support.apple.com/guide/mac-help/schedule-your-mac-to-turn-on-or-off-mchl40376151/mac) | 定时唤醒与 FileVault 登录边界 |
| S17 | [Microsoft：Modern Standby 唤醒来源](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/modern-standby-wake-sources) | 远程访问的以太网要求、USB 网卡和外设唤醒限制 |
| S18 | [Microsoft：powercfg 命令参数](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/powercfg-command-line-options) | 电源请求、唤醒来源和 SleepStudy 诊断 |
| S19 | [Apple：App Nap](https://developer.apple.com/library/archive/documentation/Performance/Conceptual/power_efficiency_guidelines_osx/AppNap.html) | 应用活动声明与 App Nap；归档开发文档，需按系统版本验证 |

Intel AMT 在本文中是需要进一步核对具体硬件的备选方向；本次访问 Intel 产品页返回 403，因此没有把该页面当作已成功核对的来源，也没有给出未验证的机型或配置步骤。
