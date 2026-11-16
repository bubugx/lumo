# 本地文件预览与完全访问验收

目标版本：客户端 0.1.37。发布状态以实际构建与公网验收结果为准。

## 行为

- 桌面查看器使用独立只读接口打开用户点击的本地文件，支持绝对路径跨工作区、没有工作区的查看。
- 文本、Markdown、二进制产物预览和系统文件夹定位均遵循查看语义；HTML 在原项目内使用项目根目录，项目外使用所打开 HTML 的目录加载网页资源。
- 保存操作读取宿主持久化的当前会话权限。`auto`/`ask` 保留工作区或会话目录边界，`full` 可保存外部文件，也可在未绑定项目时保存。
- 外部文件在受限模式下显示“只读”，禁用保存；原生层再次校验权限和真实路径，包括符号链接目标。调用参数不能伪造当前会话的工作区范围。
- 原生 Office 产物工具同样遵循当前执行权限：完全访问可按绝对路径创建外部文档，其他模式保留目录边界。
- 没有项目时使用已有会话目录；目录列表刷新错误不再覆盖已成功打开的文件预览。
- 只读预览接口仅允许客户端主 WebView 调用，插件和远端传输的原工作区接口保持原授权范围。

## 验证

- `pnpm check`：通过。
- `pnpm test`：通过，桌面 408 项、AgentPlay viewer 362 项，工作区其余测试无失败。
- Rust 路径授权 1 项、文件预览 4 项、HTML 预览 3 项：全部通过，覆盖越界只读、受限写入拒绝、完全访问、无项目、伪造 cwd、符号链接（含悬空链接）及原二进制接口边界。
- Rust Office 包生成回归测试 1 项通过。
- `scripts/verify-file-access-native.mjs`：真实 macOS WebKit 验收通过。使用隔离测试状态及测试文件，实际调用原生接口完成外部 Markdown/媒体读取、受限保存拒绝、完全访问保存、无项目保存，以及外部 HTML CSS、模块、fetch、storage 执行。
- `scripts/verify-workbench-ui.mjs`：文件查看器布局、代码编辑与显式保存、Markdown/PDF/DOCX/PPTX/HTML 预览、权限选择器等检查通过。

截图与结构化结果：`work/file-access-20261116/native/`。

## 发布

- 0.1.37 macOS ARM、macOS Intel、Windows x64 构建完成，三平台源码摘要一致（`42547fafc23fcbadb09766a1a563c1522afdd249d752ccbbd8975d0dcc4f7c00`）。
- 三平台更新包字节、摘要、签名、版本签名及篡改拒绝检查通过；两个 macOS 应用 `codesign --verify --deep --strict` 通过。
- 完整产物清单：`work/file-access-20261116/release/release-result.json`。本次尚未上传服务器或发布 0.1.37 更新。
- 官网、管理台和移动 Web 构建通过，服务器候选部署文件已生成（`work/file-access-20261116/release/server-candidate.tar.gz`）。
- 旧 SSH master 保留进程但远程命令超时，直接登录被服务器拒绝；已请求用户重新认证，等待恢复后发布。
- 本地仍有团队与 Agent 任务执行，覆盖安装不得中断这些任务。
