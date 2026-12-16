# 交互反馈修复验收（2026-12-16）

本轮包含五项反馈，沿用 ponytail 实现与 ponytail-review 审查规则。所有验收使用隔离数据；没有执行真实 Agent 安装、卸载或付费模型调用。

| 反馈 | 修复 | 验证 |
| --- | --- | --- |
| 任务底部“接入与测试”不明显 | 固定 footer 与可滚动导航分离；整宽 44px 按钮，增加图标、箭头、边框、顶部隔线和主题状态 | 长导航滚动时按钮位置不变；侧栏收起/展开正常；浅色与深色截图 |
| 归档搜索框出现两层输入样式 | 复用公共 SearchInput，删除旧容器与内部输入的重复样式 | 聚焦与非聚焦时仅一层边框；内部透明；浅色/深色搜索与恢复原会话均通过 |
| Agent 安装管理先底部后居中 | 公共 modal 使用 fixed inset + auto margin + fit-content 居中；拖动定位显式清除右/下边界和自动 margin | 实际 WKWebView 连续打开三次；每轮从约 164px 的加载高度变为 724px 内容高度，中心始终为 y=425，最大偏差小于 0.001px；全局搜索和弹窗拖动回归通过 |
| 工具网页拖动时被压缩/拉伸 | macOS 保持原生网页实时显示、更新真实视口；复用现有原生鼠标穿透层接收拖动，停止使用拖动冻结截图；关闭网页时移除原生包装层 | 拖动盾层存在期间，原生网页实际视口变为 760 / 420 / 680px；布局为 3 / 1 / 3 列；测试元素一直为 100px、字号一直为 16px；没有截图覆盖层和重新导航 |
| 手机附件/@/命令挤压输入框 | 三个快捷按钮放到模式选择器之后，宽 32px、高 44px，按 3px 固定间距紧凑排列；设置按钮靠右；输入框独占下一行，右侧保留发送按钮；项目/角色信息另行展示 | 320px / 390px 上按钮横排、模式名称完整、输入行宽度充足、无横向溢出；收紧间距后重新验证引用、命令、排队、重连和重启均通过 |

验证结果：桌面前端 105 个测试文件、700 个用例通过；Desktop/Mobile 类型检查、相关 ESLint、格式、原生契约、架构和差异检查通过。完整原生交互脚本、桌面多电脑界面脚本、生产移动页面脚本、全局搜索脚本和编辑工具脚本通过。原生构建成功。

复现：

- `LUMO_QA_OUTPUT=work/qa/sidebar-search-modal-resize/native node --experimental-strip-types scripts/verify-interaction-native.mjs`
- `node --experimental-strip-types scripts/verify-computer-workspace.mjs`
- `pnpm --filter @lumo/mobile build` 后运行 `node --experimental-strip-types scripts/verify-task-center.mjs`
- `node --experimental-strip-types scripts/verify-global-search.mjs`
- `node --experimental-strip-types scripts/verify-editor-tools-ui.mjs`

证据：`work/qa/sidebar-search-modal-resize/result.json` 为本轮汇总；`native/result.json` 包含逐帧数据和网页实际尺寸。局部截图为 `task-footer-detail.png`、`archive-search-detail.png`、`mobile-composer-detail.png`。

限制：原生网页实时重排验证了 macOS；Windows/Linux 保留原有回退路径，未执行原生验证。移动端验证使用生产网页，没有在物理手机安装签名包。本次没有发布正式客户端。
