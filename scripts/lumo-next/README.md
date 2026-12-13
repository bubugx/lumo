# Lumo · 能力进阶篇

50 秒、1920 × 1080、30 fps、H.264 / AAC。作为上一支 Lumo 品牌宣传片 V2 的能力补充，沿用原片的深紫蓝网格、轨道光点、吉祥物、品牌收尾、中文 Yunxi 男声与电子配乐生成方式，旁白保持 V2 的固定语速。

## 内容与素材

- `scenes.json`：9 个镜头的时长、旁白和字幕。
- `motion.js`：本片镜头。`build.mjs` 复用 `../lumo-promo/canvas.js` 的绘图助手、转场和播放控制，以及 `../build-lumo-promo.mjs` 的渲染与编码方式。
- `capture.mjs`：复用当前生产 `FileWorkbench` 组件和已有隔离验收夹具，以演示数据操作编辑与保存，不修改业务源码和真实项目文件。
- `prepare.py`：复用原片的语音、词边界字幕、配乐和混音逻辑。新音频与缓存全部写入 `exports/lumo-next/`。
- `serve.py`：提供本地预览与视频进度拖动。

工作流、收件箱、手机与扩展的素材取自本地已有真实组件或原生扩展验收截图，来源记录在输出目录 `asset-sources.json`。扩展镜头只裁切所选 Vue 扩展详情，避免出现验收专用扩展列表和诊断提示。源图片保持原文件。接入汇聚、对话引用、审查返工等动画在画面注明“示意”；任务数据为演示内容。视频不声称收件箱自动实施所有来件，也不声称兼容所有 VS Code 扩展。

## 重新生成

需要现有工作区的 Node.js、Playwright、qrcode 与可用 Chrome。Python 依赖为 `numpy`、`Pillow`、`edge-tts`，视频编码需要 FFmpeg；`imageio-ffmpeg` 可提供独立二进制。

```sh
node scripts/lumo-next/capture.mjs
# 保留或按 asset-sources.json 重新准备 exports/lumo-next/assets/ 中的截图
LUMO_FFMPEG=/absolute/path/to/ffmpeg python3 scripts/lumo-next/prepare.py
LUMO_FFMPEG=/absolute/path/to/ffmpeg node scripts/lumo-next/build.mjs
node scripts/lumo-next/package.mjs
python3 scripts/lumo-next/serve.py 16403
LUMO_FFMPEG=/absolute/path/to/ffmpeg node scripts/lumo-next/verify.mjs
```

`node scripts/lumo-next/build.mjs stills` 只导出静帧和动画源。`exports/lumo-next/motion-source.html` 内嵌素材与动画，配合 `soundtrack.m4a` 可独立拖动查看。`index.html` 是成片播放器。

只做本轮视频所需的素材和脚本；原宣传片与产品实现保留。输出中的 `validation.json` 记录视频解码、音频、片长、尺寸和播放器检查。
