# 像素办公室 0.2.0

打开 Lumo 的角色模式会话，在左侧选择「像素办公室」，也可以从右侧打开「像素团队」。普通单人会话没有协作数据，点击「查看演示」可独立体验。

![像素办公室演示](./preview.png)

## 交互

- 房间铺满面板，自动安排 4 到 9 个工位，人数更多时使用右下角翻页。
- 悬停预览任务，点击角色或工位查看任务、阶段和等待原因。使用左右方向键切换任务，按 Esc 或点击空地关闭详情。关闭时可用左右方向键切换房间。
- 工位上的标记表示角色状态。运行中的角色打字，空闲、完成或等待中的角色会起身走动。位置和动作是装饰动画，完成数来自会话。
- 点击小猫、切换白天和日落，或暂停动画。暂停时仍会接收任务更新。

## 安装和数据

这是可本地导入的社区示例，使用独立 ID `ydyangdan.pixel-office`。在仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm --filter lumo-plugin-pixel-office build
```

在桌面端选择「工具配置 → 插件 → 导入插件」，选择 `examples/pixel-office/dist`，核对权限并启用。

运行 `pnpm --filter lumo-plugin-pixel-office test` 检查任务归类。安装 Playwright Chromium 后，可运行 `pnpm --filter lumo-plugin-pixel-office test:ui` 检查交互和布局。使用本机 Chrome 时将环境变量 `CHROME_CHANNEL` 设为 `chrome`。

唯一权限为 session.read。插件使用 collaboration.snapshot，响应 collaboration.changed、context.changed 和 surface.changed。只展示当前角色会话。若一个角色有多个任务，默认展示执行中的任务，其次为失败、受阻或待处理的任务。已被替代的任务不计入总数。

不读写项目文件，不调用模型，不存储消息，不发送网络请求。示例数据仅用于演示。
