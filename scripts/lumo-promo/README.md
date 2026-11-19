# Lumo 宣传片制作源

V2 输出位于 `exports/lumo-promo-v2/`，原版成片保留在 `exports/lumo-promo/`。`motion-source.html` 内嵌图片与绘图代码，并与 `soundtrack.m4a` 配套，可在浏览器中预览或拖动时间轴。`index.html` 为成片播放器。

V2 为 12 个段落、89 秒。旁白固定为上一版实际平均语速的 1.6 倍；音乐、字幕和分镜重新编排。包含 Agent / Skills / MCP 统一管理、会话记忆与经验学习、需求与 Design、六类插件、外部 MCP 控制、多端协作与通知渠道。

## 修改

- `scenes.json`：分镜时长、旁白、字幕文字。总片长为 89 秒。
- `canvas.js`：确定性 Canvas 动画、真实截图演示、字体与版式。
- `prepare.py`：旁白合成、字幕对齐、原创配乐与混音。
- `../build-lumo-promo.mjs`：截图、逐帧渲染、H.264/AAC MP4 导出。

## 重新生成

需要 Node.js、可运行的 Chrome、项目已有的 `playwright` 与 `qrcode`，以及 FFmpeg。Python 依赖为 `numpy`、`Pillow` 和 `edge-tts`。首次生成旁白需要联网；已生成的分镜 MP3 与词边界缓存在输出的 `work/` 目录。

```sh
python3 -m venv /tmp/lumo-promo-venv
/tmp/lumo-promo-venv/bin/pip install numpy Pillow edge-tts
LUMO_FFMPEG=/absolute/path/to/ffmpeg /tmp/lumo-promo-venv/bin/python scripts/lumo-promo/prepare.py
LUMO_FFMPEG=/absolute/path/to/ffmpeg node scripts/build-lumo-promo.mjs
```

只检查静帧和动画源时，最后一行加上 `stills` 参数。

旁白文本修改后，生成器会依据 `work/` 中的 `*-voice.txt` 检查缓存。由于本版语速固定，文字超出分镜时长会停止并提示调整，不会自动改变语速。

输出使用 Rec.709 色彩、H.264 视频、AAC 双声道音频和 `faststart`。字幕直接绘入画面，独立 SRT 文件供重新剪辑时使用。

## 本地播放

运行 `python3 scripts/lumo-promo/serve.py 16397`，在浏览器访问 `http://127.0.0.1:16397/`。服务器支持字节范围，视频可以拖动进度条。也可以直接用系统播放器打开 MP4 文件。
