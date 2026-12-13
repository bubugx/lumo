# 真实客户端复制、通知和浏览器验收清单

这是一份实际执行清单，初始状态为**尚未验收**。只有普通 Lumo App、真实 CLI Agent、真实宿主 IPC 和原生 WebView 的观测才能写为通过。此前受控 IPC 的组件测试和独立 WKWebView 脚本测试不能替代这些结果。

## 正常 App 与本地网站

由主验收者启动隔离数据目录的普通客户端。保持正式 `main.tsx`、App、store 和 invoke 路径；不要覆盖入口、不注册假的 CLI peer、不替换 IPC。验收站点仅是普通 HTTP 页面。

```sh
node scripts/serve-native-browser-acceptance.mjs
```

该命令只启动两个 loopback HTTP 服务，并生成下列文件，不启动 GUI、不访问 App：

- `work/deploy/native-browser-acceptance/server.json`：实际站点 URL、进程号。
- `agent-task.txt`：可直接发送给真实 Agent 的完整任务。
- `site-observations.json`：网站收到的表单、输入、选择、键盘、滚动和 frame 事件；属于独立结果回执。
- `overlay-plugin/`：可经普通插件安装界面安装的验收插件，权限为空，只有原生工具面板、对比色区域、实时计数与未保存草稿。

先验证客户端标识、隔离目录、进程号及 Git 版本，避免误用旧 App。实际网站 URL 从 `server.json` 读取，不硬编码上一次随机端口。

## 11 个浏览器工具与 4 入口

将 `agent-task.txt` 原样发送到普通会话，Agent 自己调用宿主提供的 `tools_search/load/read/call`。全程只改变本机虚拟网站数据。不要用 curl、外部 Playwright 或页面 JavaScript 替代客户端 browser 工具。

| 检查 | 应观察到的实际证据 | 状态 |
| --- | --- | --- |
| 4 个入口发现与加载 | 会话工具记录有 search/load/read/call；完整 11 个 browser schema 分两批加载 | 待执行 |
| open 重定向 | /start →302→307→客户端自动跳转→ /acceptance，首次打开不点刷新 | 待执行 |
| snapshot | 可见标签、值、选中状态、选项、ARIA、contenteditable、shadow 与同源 frame；密码/file 无 value；跨域 frame 明确不可访问 | 待执行 |
| fill | 实际表单、React 受控输入、contenteditable、shadow 与 frame 成功修改，网站独立事件回执匹配 | 待执行 |
| press | Tab 移动焦点、Enter 只提交一次、ArrowDown/Escape 更新菜单；keyCode/which 正确且 synthetic 约束明确 | 待执行 |
| hover | 事件驱动菜单出现，明确未验证 CSS :hover 或 trusted 输入 | 待执行 |
| select | 单选 test，多选 alpha/gamma 与网站回执一致 | 待执行 |
| scroll | 内部容器 x>0、y>0，不能只看顶层窗口位置 | 待执行 |
| wait | 700ms 后页面真实出现结果；读取类走 tools_read | 待执行 |
| navigate | 点击 _blank 留当前任务独立标签；back、forward、reload 均有实际 URL 与正文 | 待执行 |
| screenshot | 工具返回真实原生 PNG，页面与状态可见；macOS 才预期成功 | 待执行 |
| 边界 | readonly/disabled fill 被拒绝且原值保留；预期错误单独记录 | 待执行 |

任务终态并保存后，可用只读审计脚本交叉检查普通客户端持久化 trace 与 HTTP 网站独立事件：

```sh
node scripts/audit-native-browser-acceptance.mjs \
  --state-root /absolute/isolated/app/root \
  --session ACTUAL_SESSION_ID
```

脚本读取实际 `workspace.json` 及经过 SHA-256 校验的完整 transcript payload，只汇总工具名、状态和网站结果，不输出工具正文或凭据。默认只审计最后一条用户消息所属轮次，也可用 `--user-message 实际消息ID` 指定；网站事件同样按该轮时间截断，避免重跑时将前轮的成功回执混入。工具加载不算实际执行，Codex 失败状态和 MCP `isError` 均视为失败，仍在运行的回复不能通过。它不操作 App，不伪造任何工具调用。报告为 `native-tool-result.json`。写盘尚未完成时报告会缺数据，应等正常保存后重新读取。

## 复制按钮

上面的真实 Agent 任务会输出两个代码块和完整回复起止标记。保持右侧原生工具面板打开，经正常 UI 点击：

1. 点击每一个代码块的“复制代码”，用系统剪贴板读取内容，精确比较代码与末尾换行；不能将“按钮出现”当成复制成功。
2. 点击“复制回复”，系统剪贴板应含 `NATIVE_COPY_REPLY_START` 与 `NATIVE_COPY_REPLY_END`，两个代码块及完整段落，且没有 `<lumo-title>` 等协议元数据。
3. 停止或失败的真实回复若已有文字，应存在整条回复复制按钮并能复制已产出的文字。另记录失败/停止的实际状态，不通过修改消息 fixture 来制造状态。
4. 按钮成功反馈、提示关闭和键盘焦点应可见。保存实际客户端窗口截图与剪贴板比较结果。

读取系统剪贴板属于只读观测，可用本机 `pbpaste`。不要先将预期值写入剪贴板再称为通过。

## 原生 WebView 是否盖住提示

在普通插件管理 UI 安装 `overlay-plugin/` 并启用，随后在真实右侧工具栏打开它。记录插件中的实例字符串、实时计数和当前未保存草稿。调整面板宽度，使屏幕顶部居中的复制提示与右侧原生内容发生实际矩形重叠；没有重叠的截图不能证明遮挡修复。

用左侧会话里的真实“复制代码”或“复制回复”触发通知。它会走现有 store → MessageNotice → `@lumo/ui` 流程。立即截取整个原生 App 窗口（包含子 WebView，不能只截主页面 DOM）。确认白色通知完整盖在高对比紫红色插件区域前方，文字和关闭按钮都未被插件覆盖。

可在普通主 WebView 的开发者检查器执行 `scripts/observe-native-acceptance-ui.js` 中的只读函数，记录通知与插件矩形、原生进程诊断、真实保留截图像素尺寸。该函数不触发通知、不点击、不注入模拟 IPC。通知存在时应有插件真实快照，关闭后快照释放，原插件实例、草稿与滚动状态保留，实时计数继续。

只有 DOM `elementFromPoint` 或 CSS z-index 不能证明原生层级。提供了对原生合成窗口截图的像素检查：

```sh
node scripts/assert-native-toast-pixels.mjs \
  --image /absolute/actual-window.png \
  --toast x,y,width,height \
  --control x,y,width,height \
  --scale 2
```

`toast` 为实际主 DOM 通知矩形，`control` 为同一插件上未被通知覆盖的小块紫红色矩形。截图应是相同完整窗口，坐标包含一致的窗口偏移；`scale` 按实际 screenshot/CSS 比例填写。脚本验证 control 区确实出现插件颜色，而通知内部没有插件紫红色覆盖。若截图没有预期 control 颜色，判为证据不足，不能通过。文字可读性仍须看真实截图。

再用普通代码托管插件重复一次，与用户原截图中的真实工具内容对照。最后关闭通知，确认原插件仍是同一实例，原未保存草稿仍在，不出现重新加载空白。

## 结果记录要求

每个通过项至少关联实际会话 ID、调用回执或独立网站结果、必要的原生窗口截图。预期拒绝与实际失败分开记录。未完成的项保持“待执行”或写出实际阻塞，不能把脚本语法检查或受控组件测试当成完成。

本清单最初准备时尚未操作真实 App。后续主验收者已通过普通 App 验证代码与回复复制，并用真实 Git 原生 WebView 验证通知重叠；证据见 [真实验收记录](live-acceptance-2026-12-11.md)。未安装可选 overlay 插件，没有把该插件的额外实例与草稿检查算为通过。

真实浏览器任务首次执行失败：当前 Codex MCP elicitation 未被 provider 识别，`browser_open` 被拒绝；同时发现子 Agent 轮次覆盖主任务的路由问题。已修复并重建正常客户端，针对性及完整回归通过；由于 CUA 原生窗口连接连续超时（访达也同样超时），新构建上的真实浏览器重跑尚未完成。表中的 11 工具检查保持待执行，不能使用此前独立浏览器脚本结果替代。实际失败审计保存在 `work/qa/20261211-live-acceptance/browser-tool-audit-before-rerun.json`，仍为 `passed: false`。
