# Figma 设计稿插件与任务浮层验收

本批实现：`@lumo-app/figma@0.1.0`（中文名「设计稿」），配套客户端源码版本 `0.1.14`。插件是独立 JavaScript 包，仅声明右侧工具入口，不注册左侧导航，不依赖 Python。当前完成本地构建与验收，尚未发布此 npm 包或部署本批服务变更。

## 功能与交付

- Figma 账号连接、断开并清除令牌；支持现代 design、旧 file/proto 和指定节点链接。
- 读取页面、顶层画框和完整选中节点；图层列表支持展开、分批显示和子图层选择，节点定位不受摘要数量上限影响。
- 展示 PNG、尺寸、自动布局、颜色、字体、设计文案和 CSS 参考；支持导出 SVG。
- 点击「添加到会话」会追加设计说明及完整 JSON、可选 PNG 附件；保留原草稿，不自动发送。共享样式和组件信息使用节点接口实际返回的结构，变量绑定保留在原始节点中。
- 自动同步可选，可见时每两分钟检查版本，未变更时不重复读取子树和截图；隐藏面板停止同步，429 遵守等待时间。
- 原生只读桥接检查插件启用与 figma.read 权限；仅访问 Figma API/图片来源，禁止重定向，不把 API 令牌发给图片地址。
- 令牌按插件存储于本机受权限保护的凭据文件（0700/0600），不是系统钥匙串；状态接口不返回令牌，通用插件存储与会话附件不含令牌。
- 目标与任务队列浮层固定在输入框上方；目标可查看完整内容、耗时、暂停/继续/结束，队列可收起、点击编辑、删除及立即发送为引导。开始编辑时同步锁定队列项，避免任务完成时提前派发，保存时保留附件。

交付路径：

- 插件源码与可直接导入目录：`plugins/figma/`
- npm 安装包：`work/lumo-app-figma-0.1.0.tgz`
- 本地 macOS ARM64 验收客户端：`apps/desktop/src-tauri/target/debug/bundle/macos/Lumo.app`
- 插件使用说明：`plugins/figma/README.md`
- 共享 API 说明：`docs/plugin-api.md`

本地客户端使用调试构建与本地签名，版本 0.1.14；已恢复为正常应用入口，没有保留测试夹具页面。该产物不是公开更新源中的正式发行版，未替换线上 0.1.13。

## 验收结果

| 检查 | 结果与证据 |
| --- | --- |
| 全仓检查 | `npm run check` 通过，`work/figma-all-checks.log` |
| 桌面单元测试 | 18 个文件、113 项通过，`work/figma-desktop-tests.log` |
| 服务与市场回归 | 24 项通过、1 项需要 Redis 的集群测试默认跳过；新增 Figma 官方 npm 发布校验测试通过，`work/figma-all-tests.log` |
| 其他工作区测试 | web-shared 1、AgentPlay 19、知识空间 2 项通过，`work/figma-all-tests.log` |
| Figma 设计处理 | 4 项通过，链接、完整 JSON、样式、摘要与大树节点定位，`work/figma-plugin-tests.log` |
| 原生库回归 | 83 项通过、6 项外部 CLI/模型/线上部署/终端启动测试默认忽略，`work/figma-all-native-tests.log` |
| Figma 原生 HTTP | 已包含在原生库测试；本地真实 HTTP 服务验证认证头、节点参数、权限错误脱敏、429、大小限制、禁止重定向、图片来源限制 |
| 浏览器完整交互 | 13 项通过，真实生产 App 与 PluginHost 沙箱，`work/figma-plugin-browser.json` |
| macOS 原生插件 | 7 项通过，真实 tar 包安装、权限拒绝、WebKit 沙箱、持久化及附件落盘，`work/figma-plugin-native.json` |
| 既有会话交互 | 15 项通过，`work/figma-conversation-regression.log` |
| 真实原生会话回归 | WebKit 输入/输入法、实时引导、FIFO、ACP 中断恢复、工具导航、真实 Git 差异、目标引导通过，`work/figma-conversation-native-regression.log` 与 `work/conversation-fixes-native.json` |
| 插件打包 | 7 个白名单文件，清单与 npm 元数据一致，无运行依赖，`work/figma-package-verification.json` |
| 客户端构建 | 正常入口的本地 `.app` 构建通过，codesign 结构校验通过，`work/figma-desktop-native-build.log` |

浏览器截图：`work/deploy/screenshots/figma-1440-light.png`、`figma-1100-dark.png`、`task-tray-figma.png`。已检查亮暗主题、窄工具区域和任务浮层布局。

## 真实设计稿访问边界

用户提供的验收链接：

https://www.figma.com/design/LumoFixtureDesignFile01/Todo-List-App-Clean-Modern-Free--Community-?t=2wo61W26339X8rb6-0

公开页面可访问，但官方 REST API 未带令牌时实际返回 403 Invalid token。用户没有提供访问令牌，验收没有冒用浏览器登录，也没有宣称读取到该设计稿的真实内容。

浏览器端设计内容和原生 WebKit 中的设计响应使用固定夹具。原生安装、权限、存储、附件导入是真实执行；HTTP 客户端另通过本地真实服务验证。完整 JSON/PNG 在磁盘逐字节校验，原生图片缩略图生成成功。没有把夹具的数据结果当作线上数据读取证据。

使用者需要在插件内本地填写拥有 `current_user:read`、`file_content:read` 且有目标文件查看权限的个人令牌，然后打开上述链接。连接过程仅用于读取设计；插件不编辑 Figma 文件，不跟随编辑器的实时鼠标选区。不要把令牌发到聊天中。
