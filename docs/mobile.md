# Lumo 移动端

## 技术选型

采用 Expo SDK 54、React Native 0.81.5、TypeScript 与 Hermes。它延续 React 前端的组件、状态与类型体系，核心界面使用原生视图，在任务列表、聊天和设备配对这类交互上能提供良好的触控和滚动表现。Expo 负责相机、深链、安全存储和构建配置；共享包复用加密协议，桌面与手机不共享系统执行权限。

Tauri Mobile 虽能复用 Web UI，但本项目的移动界面与桌面布局不同，使用 React Native 更适合原生键盘、安全区域、相机与平台手势。Flutter 的体验也适合，但会引入 Dart；本次优先保留前端团队熟悉的 React / TypeScript。移动端不执行 Agent，也不依赖手机性能来完成模型推理。

## 交互与视觉

与桌面、官网共用 `@lumo/design-tokens` 中的白色、浅灰、深灰文字和少量紫色点缀。移动端采用对话优先的简洁结构，底部提供会话、管家、任务、设备四个入口。顶栏保持紧凑，左上角打开会话侧栏，右上角打开更多弹窗。消息正文 16px，图标和菜单保留至少 44px 的触控区域。

主屏始终是当前对话或新对话。未连接电脑时显示连接引导与「连接电脑」按钮，连接前不显示不可用的输入区。左侧全高侧栏提供新对话、搜索、全部／进行中／已归档筛选；复用桌面的 `projectGroups`，按项目分组，未关联项目的会话单独列出，并标记当前会话与置顶会话。连接管理、设置及当前会话管理集中在右上角更多弹窗中，连接管理继续支持扫码、多设备切换、重连及移除配对。

输入区固定在底部，Agent、项目、账号和群聊选项以单行可滚动的紧凑控件显示，避免多行选项挤占消息空间。页面使用窗口尺寸、安全区域和 Android / iOS 键盘避让，适配手机、平板和横屏。Android 在根布局和独立输入弹窗中按实际键盘重叠补齐底部空间，兼容 edge-to-edge 下窗口不缩小的设备；系统已缩小窗口时不会再次扣除键盘高度。抽屉及弹窗尊重减少动态效果设置，按钮按下时提供不改变布局的透明度反馈。

历史消息采用有界快照与加密分页。实时快照合并已加载历史，向上滚动到顶部或点击「加载更早的消息」可读取前文。向上阅读时暂停自动跟随，Web 分页前后保持阅读位置，原生使用可见内容位置维护；「回到最新消息」恢复跟随。完整工具输出、图片与文件变更仍按需读取，避免工具详情占满消息窗口。

从 `0.1.1` 起，输入区域保持透明，聚焦时不显示浏览器矩形边框或阴影。回形针按钮可选择文件或图片，每次最多 12 个、单文件 20 MB、合计 50 MB；文件经已批准的端到端加密连接分块传到电脑，存入电脑的附件目录并交给 Agent。支持仅发送附件、上传进度、移除待发附件和消息中的文件信息。中继服务器不保存文件；不要把手机端文件 URI 当作电脑上的文件路径。

输入区的「任务／群聊」按钮可以新建不同模式，也能在会话空闲时切换已有会话模式。群聊成员从电脑端已配置、且对应 Agent 可用的角色中选择。会话列表支持搜索与已归档筛选；卡片上的省略号或聊天页的会话菜单可重命名、置顶、归档、恢复或删除。删除会二次确认，正在执行的会话须先停止才能归档、删除或切换模式。以上新功能需要电脑端也升级到 `0.1.1`；旧电脑端连接会提示升级。

## 连接与存储

### Lumo 管家

底部「管家」和会话侧栏的固定入口会打开当前电脑的同一个管家会话。手机发起对话继续使用桌面管家的执行准备与分发规则；项目实施先安排到对应项目的任务及执行会话，管家负责跟进和汇总。打开手机管家不会切换电脑当前正在查看的会话。

管家的「已安排的工作」展示任务、独立会话、所属项目、负责人和进度，包含尚未启动会话的排队任务。点击工作可打开项目执行会话或对应任务详情，处理提问、授权和待审核交付。也可以从「管理任务」进入任务中心，停止、验收、提出修改要求、继续执行或归档。底部管家入口会持续显示执行、排队或待处理状态。

[![移动端管家的工作面板，列出执行状态、所属项目和管理任务入口](assets/user-guide/mobile-lumo.webp)](assets/user-guide/mobile-lumo.webp)

管家入口、底部导航及空会话使用同一套 Lumo 形象，按理解目标、执行、排队和等待授权显示轻量动作。完成时只短暂庆祝一次，失败或停止不会播放成功动作；切换电脑及会话不会带入上一轮的临时动效。动作使用 React Native 原生动画驱动，切入后台或开启「减少动态效果」后停止，状态文字继续保留。

「管家设置」可配置 Agent、账号、模型、思考深度、执行权限、派发确认、工作偏好及角色范围，与当前电脑共享。保存时检查配置修订号，电脑已更新的配置需要重新载入，避免覆盖。工作回执按电脑及管家会话隔离，离线保留上次状态并禁用远程操作，重连和切回前台后重新同步。此功能需要电脑端提供 `lumo` 能力；旧电脑端显示升级提示。

定向联调：先运行 `pnpm --filter @lumo/mobile run build`，再运行 `LUMO_LOCAL_RELAY=1 node --experimental-strip-types scripts/verify-mobile-features.mjs --lumo-only`。该检查使用生产移动 Web、真实桌面远程分发和加密本地中继，原生持久化及执行回执使用隔离适配器，不调用真实 Agent。

`--lumo-only` 同时检查实际动画帧及减少动态效果，`--task-states-only` 检查任务状态筛选、分页搜索、验收返工、停止确认和归档恢复。可用 `LUMO_MOBILE_ENGINE=webkit` 切换浏览器引擎；若宿主系统与默认 Playwright 的 WebKit 驱动不兼容，可用 `LUMO_QA_PLAYWRIGHT` 指定临时安装的兼容 Playwright 模块入口，无需替换仓库依赖。这些检查不替代实体手机验收。

### 配对

1. 电脑启动 Lumo，在「设置 → 设备与协作 → 移动端连接」打开「允许远程接入这台电脑」，再点击「生成手机二维码」。手机使用应用当前配置的连接服务。
2. 手机进入「设备 → 扫描电脑端二维码」，识别后自动发起连接并关闭相机。
3. 电脑确认首次连接。新配对设备默认可查看和处理待审批事项。配对邀请在 5 分钟内有效，已配对设备可在电脑启用远程接入期间随时连接。
4. 在电脑的「设备权限」选择「审批与 Lumo 审批窗口」，手机即可从设备页点「全屏查看审批窗口」。横竖屏都按原比例显示，支持放大和拖动。点按画面里的允许或拒绝按钮，由任务所在电脑执行对应审批。锁屏或 Lumo 主窗口不可见时，远程审批卡仍可在电脑在线时使用，窗口查看暂停。
5. 在手机上点「断开本次连接」会关闭当前设备的连接并保留配对，等你点「重新连接」后再接入。电脑上的远程接入开关会保留到手动关闭。电脑也可解除配对并撤销中继令牌。

原生端使用 Expo SecureStore 保存配对凭据，Web 使用浏览器本地存储。审批、授权范围、窗口画面和操作通过端到端加密通道传输。手机返回前台后可恢复连接，需要查看画面时可以再次打开全屏。进入系统睡眠、关机或退出桌面 Lumo 后，需等电脑恢复在线才能连接。已配对设备只有经电脑选择「完整设备协作」或继承原有协作权限时，才能读取会话或项目内容。

本机演示可使用 `127.0.0.1`；真机上的 localhost 指向手机自己，不能连接电脑。实际设备请使用可信的 HTTPS / WSS 域名，不能直接使用不安全的局域网 HTTP 地址。

## 运行与打包

```sh
pnpm run dev:mobile
pnpm --filter @lumo/mobile run start
pnpm --filter @lumo/mobile run ios
pnpm --filter @lumo/mobile run android
```

可以用 Expo Go 开发预览，通过应用内相机扫描电脑二维码；自定义 `lumo://` 系统深链需要自己的开发构建。iOS 原生编译需要完整 Xcode、模拟器或真机签名，Command Line Tools 不能提供 iOS 模拟器。免费 Apple ID 可通过 Xcode 在自己的设备上临时测试，正常公开分发仍需 Apple 开发者计划及签名。Android 需要 SDK / JDK 与模拟器或连接真机。

Web 扫码使用本地打包的 jsQR 解码相机视频帧，不从第三方 CDN 加载解码器。`pnpm --filter @lumo/mobile run build` 后运行 `node scripts/verify-mobile-scan.mjs`，可验证生产 Web 导出里的实际二维码解码、自动连接公网 WSS、等待电脑同意、相机释放，以及拒绝相机权限和取消。该检查用 canvas 流替代硬件相机，不代表实体手机扫码已验收。

`node scripts/verify-mobile-features.mjs` 使用移动端生产 Web 导出、真实桌面远程分发与会话状态代码、公网加密中继验证附件和会话操作：1.1 MB 文件分块后比对电脑侧副本 SHA-256，并操作群聊成员、模式、重命名、置顶、归档、搜索、恢复和删除。该检查为原生文件持久化与 Agent 执行提供隔离适配器，不会调用真实 Agent；桌面单元测试另行验证未授权请求、错误附件引用、分块边界和运行中会话保护。

Android 本机预览可从大仓根目录运行：

```sh
pnpm run mobile:android
```

该脚本先通过 Expo 配置生成 Android 工程，再构建 release APK。使用 JDK 17 和 Android SDK；优先读取 `JAVA_HOME`、`ANDROID_HOME`（也兼容 `ANDROID_SDK_ROOT`），本机验收环境的工具链可放在 `.tools/jdk17/Contents/Home`、`.tools/android-sdk`。SDK 版本由当前 Expo / React Native 模板决定，本版本使用基础 Android 36 平台、Build Tools 36.0.0、NDK 27.1.12297006 和 CMake 3.22.1；第三方安全区域模块还需要 Build Tools 35.0.0。初次构建还需下载 Gradle 与 Maven 依赖。

移动工作区显式声明与 SDK 54 匹配的 `expo-font ~14.0.12`，图标库使用 `@expo/vector-icons ~15.0.3`。不要只依赖图标库自动安装字体的 peer dependency；它可能解析到另一代 Expo 的原生模块，导致自动链接配置不兼容。使用仓库的 lockfile 执行 `pnpm install --frozen-lockfile`，升级 SDK 时同步更新这些原生依赖。

`withAndroidRepositories` 配置插件为动态链接的 Expo 模块补充限定到 `com.github.Dimezis` 的 JitPack 仓库，解决 `expo-blur` 的 BlurView 依赖解析；不要只编辑生成的 Gradle 文件。国内网络可用 `LUMO_GRADLE_MIRRORS=1 pnpm run mobile:android` 优先使用 Maven 镜像，排查下载问题时再加 `LUMO_GRADLE_VERBOSE=1`。

默认只构建 `arm64-v8a`，可用 `LUMO_ANDROID_ARCHITECTURES` 指定逗号分隔的其他 ABI。成功后脚本输出 APK 路径、大小及 SHA-256。产物位于 `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`，使用 Expo 模板的开发签名，只用于本机预览；商店发布需要单独配置自己的正式签名。生成的 `android/`、`ios/` 工程与工具链均不放入源码交付包，原生配置修改应放在 `app.json` 或 `apps/mobile/plugins/`。

Android 声明扫码相机、语音输入所需的麦克风与网络权限；麦克风运行时权限在主动开启语音输入时申请。禁用应用数据备份，不申请文件存储、悬浮窗、振动或生物识别权限。安全存储使用应用自己的 Android Keystore 密钥，不请求指纹认证。网络配置拒绝远程明文连接，仅允许 `localhost`、`127.0.0.1` 和 `::1` 且不包含子域，供模拟器使用 `adb reverse tcp:4545 tcp:4545` 进行本机联调。真实设备仍需要可访问的 HTTPS / WSS 服务。图标与桌面保持同一套 Lumo 形象，Android 使用独立的自适应前景图。

目前已完成 TypeScript、Web、三平台 JS / Hermes 导出，以及 Android ARM64 release APK 构建与 release lint。开发签名预览包已在 API 35 ARM64 模拟器中安装运行；6 项原生检查覆盖安装包哈希、深链配对、真实加密中继、问答必填 / 重试 / 取消、无项目新对话与发送 / 停止，以及横竖屏旋转和草稿保持。原生检查使用明确的合成桌面协议对端，不等同于真实桌面 Agent 或物理设备性能验证；实际桌面与移动 Web 的真实 Codex 联动另有证据。

交付的 `Lumo-Android-preview.apk` 为可安装的开发预览；`Lumo-mobile-export.zip` 仍只包含 JS / Hermes 与 Web 导出。详情见 [平台验收](platform-acceptance.md)。当前 iOS 交付采用移动 Web：在官网下载页选择 iOS，直接打开或扫码进入 `/mobile/`，可在 Safari 中添加到主屏幕。未生成 IPA 或运行 iOS 模拟器，物理设备扫码和性能仍需真机验收。

## 0.1.3 交互与验收

首页删去装饰标题、统计和快速开始卡片，搜索聚焦没有边框阴影。设备页不展示服务地址，未配对时仅扫码；已保存配对且断线时，重新连接与更换配对并排显示。新对话提供切换会话入口，Web 使用浏览器历史，Android 使用返回键导航。

新对话「选择项目 → 浏览电脑目录」通过已批准的加密连接读取电脑用户目录中的文件夹；不能越出用户主目录，隐藏系统目录，电脑校验后将所选项目加入工作区。手机不会获得任意系统文件访问权限。

`LUMO_LOCAL_RELAY=1 node scripts/verify-mobile-features.mjs` 可在隔离的真实中继验证自动恢复、浏览器导航、项目选择、附件和会话管理。`node scripts/verify-mobile-persistence.mjs` 运行真实 Android Connection 代码，通过原生安全存储边界适配器检验重启恢复、断线重试、切回前台和解除配对；这不替代实体 Android 设备验收。Android 0.1.3 在设备页自动/手动检查下载版本，下载安装仍由 Android 系统确认。

## 2026-11-14 移动端重构验证

`pnpm --filter @lumo/mobile run check` 检查移动端 TypeScript，`pnpm --filter @lumo/mobile run build` 导出生产 Web。

`LUMO_LOCAL_RELAY=1 node scripts/verify-mobile-features.mjs` 使用生产 Web、真实桌面远程分发代码和本地加密中继。除附件、群聊、工具输出、图片、任务队列、会话管理及隐私设置外，覆盖左侧项目分组侧栏、右上角更多弹窗、无连接主屏引导、103 条历史消息分页与实时快照合并、历史阅读位置、回到最新消息，以及 375×667、430×932、844×390、768×1024 的布局。截图保存在 `work/deploy/screenshots/mobile-*.png`。

这些为浏览器自动化与协议联调证据；本次未生成新的 Android APK 或 iOS 安装包，也不代表物理设备软键盘与安全区域已完成验收。

本次也完成 Android 与 iOS 的 Expo / Hermes JS 导出（`expo export --platform android --platform ios`），以及扫码、多设备改名／切换／移除、相机拒绝权限与取消的自动化检查。桌面 `remote-snapshot` 与 `remote-operations` 共 22 项测试通过。额外运行桌面全套测试时为 305 通过、1 失败；失败项是 `single-turn-preparation` 中既有预期数据的空行差异，不属于移动端重构验证通过的范围。

## 语音输入

发送按钮旁的麦克风将识别文字直接写入原输入框；新会话和 Agent 执行中的会话都可以输入。结束录音后可编辑，再正常发送；说完内容后停顿，单独说「确认发送」也可通过原发送与回执链路提交。手动修改正在识别的文字会静默取消本次识别，保留编辑，迟到结果不会覆盖它。切换设备、会话、输入模式或进入后台会取消待发送口令。

原生客户端使用与 Expo SDK 54 对应的 `expo-speech-recognition 3.1.3`。iOS 申请麦克风与语音识别权限，Android 使用系统识别服务；Web 依赖浏览器提供的 SpeechRecognition。录音不持久保存。增加该原生模块后需要重新生成并构建客户端，旧安装包不能仅通过替换 JS 获得原生语音能力。`withSpeechPermissions` 会迁移旧 Android 生成工程中残留的 `RECORD_AUDIO tools:node="remove"`，权限配置以 `app.json` 和插件为准。

`LUMO_LOCAL_RELAY=1 node --experimental-strip-types scripts/verify-mobile-features.mjs --voice-only` 使用生产移动 Web、Expo Web 适配器、共用语音控制器和真实加密中继；仅以合成事件替代系统识别服务，覆盖连续识别、编辑接管、正常发送、口令发送、切换会话取消、后台取消、权限失败与 320 / 393px 布局。识别分段与权限请求竞态另由桌面测试集中的 `mobile-speech.test.ts` 覆盖。这些结果不替代 iOS / Android 真机麦克风和系统服务验收。
