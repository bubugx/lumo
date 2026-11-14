# 0.1.19 包体优化实测

基线为已发布 0.1.18，优化后为包含新增会话记忆的 0.1.19。使用相同平台和分发格式比较，MB 按 1,000,000 字节。

| 项目 | 优化前 | 优化后 | 减少 |
|---|---:|---:|---:|
| desktop initial JS/CSS | 3.27 MB | 1.76 MB | 46.35% |
| web initial JS/CSS | 0.68 MB | 0.27 MB | 60.4% |
| mac-arm64 download | 22.01 MB | 15.56 MB | 29.3% |
| mac-arm64 native binary | 51.65 MB | 33.24 MB | 35.63% |
| mac-x64 download | 23.02 MB | 16.17 MB | 29.78% |
| mac-x64 native binary | 53.39 MB | 33.46 MB | 37.33% |
| windows-x64 download | 15.81 MB | 12.07 MB | 23.66% |
| windows-x64 native binary | 49.93 MB | 34.49 MB | 30.92% |

## 改动与取舍

设置、代码编辑器、终端和三维渲染改为功能级按需加载，首次使用保留加载反馈；三维 GLB 移除前端与原生双份资源，内置副本使用无损 gzip 压缩，去除运行时未用的 Blender 源文件。原生 release 使用 opt-level=s、thin LTO、单 codegen unit 和符号剥离。官网首页、文档、下载及控制台按路由加载。仅对公开 JS/CSS 等静态资源启用 gzip 传输；API 内容不启用。

按需加载主要降低首屏解析成本，不等同于删除功能或减少所有 JS 总量。3D 模型保持原始字节、材质和动作，不进行有损降质。优化配置会增加冷编译耗时，不适合据此承诺更快开发构建。管理台入口本身约 231 kB，暂不为追求拆分数量增加额外复杂度。移动端安装包本批沿用已发布版本，移动网页随系统重新构建部署。

## 验证

压缩模型解压逐字节一致测试、真实发布版 WebGL 渲染、实际原生 PTY/文件差异/HTML 样式与模块预览、36 项生产界面回归均通过。三个平台产物分别验证 SHA-256、updater 签名、签名版本与篡改拒绝。Windows 本批完成交叉编译和静态包校验，没有新增 Windows 实机 UI 验收。

完整输入与输出数据：work/deploy/bundle-before-memory-optimization.json、work/deploy/bundle-release-0.1.19.json、work/deploy/bundle-comparison-0.1.19.json。脚本 scripts/analyze-bundle.mjs 可用于后续持续检查；排除历史下载档案及构建缓存，避免把服务器保留的旧版本误算成当前单包。

## 公网传输核验

- /assets/index-Ec2kOnA0.js：原始 237090 字节，实际 gzip 传输 77335 字节，减少 67.38%；解压内容完全一致。
- /mascot/lumo.glb：原始 3323592 字节，实际 gzip 传输 1866362 字节，减少 43.85%；解压内容完全一致。

证据：work/deploy/release-0.1.19-compression.json。
