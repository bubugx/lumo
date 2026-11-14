# 文档编辑器与需求空间 0.1.31 验收

## 实现范围

- 需求管理使用一个表头和统一列表；无项目、分组的需求位于顶层，项目及自建分组可展开。
- 增加明确的新建分组、成员选择、重命名和删除入口。空分组持久保存在宿主 SQLite 中；更新使用版本冲突检测和原子事务，删除分组保留文档。
- 需求打开默认预览；手动进入编辑才恢复暂存草稿，保留版本冲突保护。
- 流程配置改为节点、连线画布，提供默认开发流程、节点属性、增删、连线增删、拖动、缩放和布局保存。
- 块工具去掉加号，统一标题、正文和块手柄对齐，修复移入手柄后消失的问题并验证实际拖动排序。
- 简化选区 AI 弹窗，移除阴影，按钮靠右、文本框使用 8px 圆角。输入框在第一帧即关闭平台原生外观和外轮廓，使用客户端主题焦点样式。弹窗初始聚焦容器，避免自动聚焦文本框后又立即因生成禁用而闪现焦点边框，仍可使用 Tab 切入文本框。
- 润色、续写、文档对话共用宿主模型网关的 SSE 流式输出；增量通过 Tauri IPC Channel 转发到有权限的插件，支持停止、过期请求隔离和关闭清理。
- 正文短时页脚靠底，角色弹出菜单左对齐，共享组件修正确认框按钮颜色。

## 验证证据

- `work/deploy/release-0.1.31-check.log`：工作区类型、构建检查通过。
- `work/deploy/release-0.1.31-test.log`：pnpm 工作区测试通过。
- `work/deploy/editor-refinements-final-qa.log`：共享编辑器 15 项浏览器交互流程通过，包括真实知识空间消费者。
- `work/deploy/requirements-management-final-qa.log`：需求空间 25 项浏览器流程通过；新流程图包含真实鼠标拖动、缩放、连线删除及保存重开。
- `work/deploy/editor-focus-qa/result.json`：Chrome 明暗主题共 355 次插入、逐帧和焦点采样；重复打开润色和续写，覆盖流式生成、禁用切换、可编辑状态及键盘 Tab 切换，原生 appearance 均为 none，outline 均为 none，圆角始终 8px；另断言所有自动生成阶段均未聚焦文本框，避免先聚焦后禁用的视觉闪烁。
- `work/deploy/requirements-group-transaction-tests.log`：原生分组原子更新、空组、重命名、冲突、删除隔离测试通过。
- `work/deploy/editor-stream-native-verified.log`：真实 HTTP SSE，UTF-8 分片、提前 finish 和中断回调测试通过。

原生 UI 验收脚本使用生产相同的脚本、样式 nonce 和宿主 CSS。`work/deploy/requirements-native/result.json` 已通过实际 Tauri/WebKit、IPC Channel、可取消请求和可见润色/续写验收，59 次采样覆盖第一帧、生成中和生成完成后的输入框样式；键盘焦点与输入交互由 Chrome 明暗主题回归覆盖。受控模型端用于验证网关及增量行为，不代表全部外部供应商均已测试。

## 发布兼容性

客户端版本为 0.1.31。需求空间和知识空间新包最低客户端版本为 0.1.31，避免新分组和增量接口被旧宿主安装。发布与本地安装进度独立记录于 `work/deploy/release-0.1.31-status.json`，未通过 npm 验证或公网验收时不标记发布完成。
