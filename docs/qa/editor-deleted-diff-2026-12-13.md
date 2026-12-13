# 已删除文件的扩展编辑器差异查看

截图中的 `apps/desktop/src-tauri/src/browser-mirror.js` 在工作区中已删除，Git 中仍有旧内容。扩展桥接的 `open` 操作原来总是先 `openTextDocument` 并显示真实文件，再执行 `vscode.diff`；真实路径不存在时，这个前置步骤会产生 `cannot open vscode-remote…` 提示。

修复将差异打开分支移到普通文件打开之前。明确传入前后快照时，直接使用现有只读内容提供器创建比较，不读取工作区文件；普通 Git 差异在没有未保存文档时先检查路径，仅将 `FileNotFound` 转为内容为空的比较侧。其他文件系统错误仍按原有方式返回。工作文件存在或有未保存草稿时，继续使用实际文档，保留草稿和编辑能力。

验证：

- TypeScript（含原生脚本）检查、修改范围 ESLint、格式检查通过。
- 真实 macOS ARM64 Tauri / WKWebView / Code OSS 原生构建及专项验收通过。
- 不存在的 `.js` 文件：历史内容与空内容比较，两侧使用 `lumo-comparison`，不再打开已删除路径。
- 不存在的文件：明确提供前后快照和空快照均能打开，内容逐项比对通过。
- 已有文件：比较时保留真实文档的未保存草稿；返回普通编辑器后仍可撤销。
- 上述不存在文件场景检查通知文本无 `cannot open vscode-remote` / `无法解析不存在的文件`，并确认工作台 `timeOrigin` 未变。

命令：

```sh
LUMO_EDITOR_QA_CACHED_INSTALL=1 LUMO_EDITOR_QA_UI_ONLY=1 LUMO_EDITOR_QA_PROGRESSIVE=1 LUMO_EDITOR_QA_DIFF_ONLY=1 node scripts/verify-editor-extensions-native.mjs
pnpm --filter @lumo/desktop check
pnpm exec eslint apps/desktop/src-tauri/src/editor_extensions/extension.ts
```

结果保存于 `work/editor-deleted-diff-qa/result.json`，日志为 `work/deploy/editor-deleted-{native,check,lint,format-check}.log`。测试使用私有合成配置，没有改动用户的已删除文件。

本次未进行 Windows/Linux 原生界面验收。桥接脚本嵌入客户端，需要重新编译并重启 Desktop 才会更新到运行中的扩展宿主；已安装的第三方扩展无需重装。
