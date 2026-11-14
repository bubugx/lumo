# Lumo 客户端编译体积分析

更新的 2026-11-14 客户端、官网和六个插件体积实测见 [架构与体积审查](architecture-review-2026-11-14.md)。本文保留为 2026-11-01 的历史构建记录。

测量日期：2026-11-01。本次问题反馈功能完成后的生产构建，`node scripts/desktop.mjs build --bundles app`。只分析当前 macOS Apple Silicon（arm64）产物，没有以此推断 Windows、Intel macOS、Android 或 iOS 大小。

## 实际交付体积

| 产物 | 字节 | 大小 |
| --- | ---: | ---: |
| `Lumo-macOS.zip` 下载包 | 16,404,432 | 15.64 MiB |
| 解压后的 `Lumo.app` 文件逻辑总量 | 38,258,302 | 36.49 MiB |
| 前端 dist 原始资源总量（已经嵌入二进制） | 6,907,042 | 6.59 MiB |
| 可选的本地 Embedding 模型缓存（另行下载） | 487,724,985 | 465.13 MiB |

MiB 按 1,048,576 字节计算。上述应用大小是文件逻辑字节和，`du` 会因为文件系统分配块和元数据略有差异。ZIP 是实际交付压缩包，不能与应用体积相加。当前本次没有重新生成 DMG，也不是 macOS universal 包。

## 应用文件组成

| 文件 | 字节 | 大小 | 占应用比例 |
| --- | ---: | ---: | ---: |
| `Contents/MacOS/lumo` | 36,530,960 | 34.84 MiB | 95.49% |
| `Contents/Resources/_up_/assets/lumo.blend` | 1,094,924 | 1.04 MiB | 2.86% |
| `Contents/Resources/icon.icns` | 631,363 | 0.60 MiB | 1.65% |
| `Contents/Info.plist` | 1,055 | 0.00 MiB | 0.00% |

主要体积集中在 Rust 可执行文件。它包含 Tauri 业务代码、Candle/Tokenizers 本地推理、SQLite、PDF/HTML/XML 文档解析、网络/TLS、PTY，以及压缩嵌入的前端资源。`otool -L` 显示 WebKit、AppKit 等来自系统 Framework，没有在应用中携带一份 Chromium。不能仅依据文件大小准确断言某一个 Rust crate 占多少字节；本次没有做逐 crate 的链接符号归因。

`size -m` 可见 `__TEXT` 约 25.58 MiB、`__LINKEDIT` 约 8 MiB。它报告的 4 GiB `__PAGEZERO` 是虚拟地址保留区，不是安装包内容，也不代表实际占用 4 GiB 内存。

## 前端与形象资产

| 文件 | 原始字节 | 大小 | 单文件 gzip 字节（用于比较） |
| --- | ---: | ---: | ---: |
| `mascot/lumo.glb` | 3,323,592 | 3.17 MiB | 1,860,940 |
| `assets/index-B0haUEjV.js` | 2,755,689 | 2.63 MiB | 822,677 |
| `mascot/lumo.png` | 728,812 | 0.70 MiB | 726,658 |
| `assets/index-DFR6dcl6.css` | 98,450 | 0.09 MiB | 20,438 |
| `index.html` | 499 | 0.00 MiB | 374 |

Tauri 将前端资源压缩嵌入原生可执行文件。前端 dist 的大小不能再加到 `Lumo.app` 上，否则重复计算。单文件 gzip 仅用于比较传输和资源可压缩程度，Tauri 实际使用自己的嵌入压缩管线，ZIP 压缩也不是该列数字的简单相加。

当前 Vite 主要只有一个 JS chunk，约 2.75 MB，gzip 约 829 KB。首屏会加载宠物 Three.js、编辑器与终端等代码，存在初始化解析成本。Rollup 的 module renderedLength 分析如下，**这些是 chunk 最终压缩前的模块输出长度，用于定位依赖，不能当作最终 minified JS 或安装包的精确占比**：

| 模块 | 压缩前 renderedLength 字节 |
| --- | ---: |
| `three` | 1,562,135 |
| `react-dom` | 539,677 |
| `@codemirror/view` | 488,729 |
| `Lumo application` | 487,631 |
| `@xterm/xterm` | 292,035 |
| `prosemirror-view` | 250,743 |
| `yaml` | 244,536 |
| `@tiptap/core` | 203,761 |
| `@codemirror/state` | 146,977 |
| `prosemirror-model` | 124,906 |
| `@tauri-apps/api` | 116,800 |
| `micromark-core-commonmark` | 109,026 |

Three.js 最值得做动态加载；CodeMirror、Tiptap/ProseMirror、xterm 也适合按编辑器或工具面板需要加载。只拆 chunk 通常改善启动加载和解析，不能保证整体安装包同步变小。主窗口和宠物窗口拆分入口、移除未使用依赖，才可能同时改善总大小。

形象 GLB 约 3.17 MiB、PNG 回退图约 0.70 MiB。可进一步评估纹理分辨率、meshopt/Draco 与回退图压缩，但需要逐项核对表情和动画质量，不能为减小体积破坏现有交互。

## 已做的无损副本实验

在工作目录复制可执行文件后执行 `strip -x -S`，未修改交付应用：

| 内容 | 字节 | 大小 |
| --- | ---: | ---: |
| 原始二进制 | 36,530,960 | 34.84 MiB |
| 移除本地符号/调试符号后的副本 | 29,584,280 | 28.21 MiB |
| 副本减少 | 6,946,680 | 6.62 MiB |

这相当于原二进制约 19.0%。压缩后的 ZIP 节省不能直接等同于该值。副本只用于尺寸实验，没有签名和功能验收，不作为安装包交付。正式实施时应在 release 构建阶段设置合适的 strip 策略，再执行原生回归和签名，不要直接改用户安装的应用。

## 建议按收益推进

1. **发布构建移除符号。** 已实测副本有约 6.6 MiB 空间；可进一步评估 `strip = "symbols"`、thin LTO 与编译优化级别，但 LTO/其他优化的收益尚未测量。要保留独立符号产物用于崩溃分析。
2. **生产包移除 Blender 编辑源文件。** `tauri.conf.json` 目前把 `lumo.blend` 放入 bundle，运行时模型来自 GLB，无运行时加载 `.blend` 的引用。该文件约 1.04 MiB，应继续保留在源码/设计交付物中，是否从生产资源移除可以单独实施。
3. **按需加载前端重依赖。** 优先 Three.js、编辑器和终端，改善首屏性能；对总包减小只给实测数据，不把拆包当作压缩。
4. **逐项优化形象和应用图标。** icns 约 0.60 MiB，包含多个系统尺寸，优化时需要保留 Retina 显示质量。
5. **Embedding 继续与安装包分离。** 模型缓存约 465 MiB，是首次使用语义检索后的额外本地存储。本次检查默认 `~/.lumo` 实例尚未下载该模型，当前会回退全文检索；在知识库页面点击「准备模型」完成下载后才实际启用语义检索。当前尚未实现量化推理；更换为更小/量化模型需重新验证 Candle 兼容性、中文检索质量和已有索引版本，不能直接换文件。

本次仅分析和在副本上测量；交付的应用保留当前构建策略和既有运行资源。
