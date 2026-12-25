# README 产品截图来源

用于根目录中文、英文 README。两张图片均来自实际运行的原生客户端，未生成或重绘 UI；保留完整窗口比例，仅缩放、转换格式。

| 文件 | 来源与内容 | 尺寸 |
| --- | --- | --- |
| `workbench.png` | 2026-12-16 使用当前工作区代码构建的 `Lumo Readme Preview.app`。实际 `App`、会话、文件查看器及原生文件读取；独立演示目录中的发布检查会话和 Markdown 交付说明。 | 1440 × 940 |
| `collaboration.png` | 原生协作验收的 `docs/assets/collaboration-20261215/console-handoffs-dark.png` 等比例缩小，展示角色执行、共享交接和成果来源。 | 1440 × 940 |

首图使用独立应用标识 `studio.lumo.qa.readme-1797376628680`。会话内容和文件均为截图准备的演示资料，未调用模型执行任务，不包含个人历史、配对信息或密钥。通过原生界面打开文件预览并收起文件列表后截取，未修改生产组件。

`lumo-lockup-light.png` 与 `lumo-lockup-dark.png` 使用仓库的 Lumo 桌面图标和横排标题，分别适配 GitHub 的浅色与深色主题。`sponsors-en.png` 与 `sponsors-zh-CN.png` 是链接到官网赞助页的中英文图片，使用 [Yuzu 官网标志](https://yuzuapi.com/assets/logo.svg)。

根目录 README 的图片地址指向已发布的 Git 提交，避免 GitHub 分支级原图链接偶发加载失败。更新图片后，从包含新图的提交复制原图地址，并同步更新中英文 README。

本地准备与捕获记录位于 `work/readme-refresh-20261216/`，包含 `prepare-native.mjs`、`prepare-native.log`、`capture-source.json` 与 `validation.json`；该目录不随仓库提交。

SHA-256：

```text
workbench.png     bde10e9811740331108b394aa6332586106fe8468aeb299f1a95e219956ad3b2
collaboration.png d9b616f1e13bf48095d628760d728f2f604b378128f88e901833009b64ac144f
```
