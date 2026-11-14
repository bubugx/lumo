# 依赖管理

项目统一使用 **pnpm 10.33.0**，版本固定在根目录 `package.json` 的 `packageManager` 中。需要 Node.js 22.13+。JavaScript 工作区共用根目录 `pnpm-lock.yaml`；桌面原生 Rust 依赖继续由 Cargo 和 `Cargo.lock` 管理。

## 准备与安装

Node.js 自带 Corepack 时，在项目根目录运行：

```sh
corepack enable
corepack prepare pnpm@10.33.0 --activate
pnpm --version
pnpm install --frozen-lockfile
```

如果当前 Node.js 发行版没有 Corepack，可以先用 `npm install --global pnpm@10.33.0` 安装包管理器，再运行上面的 pnpm 安装命令。后续项目依赖安装、更新、打包均使用 pnpm。

`pnpm-workspace.yaml` 收录 `apps/*`、`packages/*`、`plugins/*` 和 AgentPlay 的 `plugins/agentplay/viewer`。内部包使用 `workspace:*`，防止误从公开仓库安装同名包。不要在子目录生成其他锁文件。

开发环境采用 `nodeLinker: hoisted`，兼容 Expo / React Native 原生自动链接及已有原生构建脚本。构建脚本允许列表只包含 `esbuild`、`sharp` 和 `unrs-resolver`；新增需要安装脚本的依赖时，先确认用途，再调整工作区配置。

## 常用命令

```sh
# 启动真实桌面应用；仅预览桌面前端可用 pnpm run dev
pnpm run desktop
pnpm run dev:all

# 全工作区检查、测试、生产资源构建
pnpm run check
pnpm test
pnpm run build

# 单个工作区
pnpm --filter @lumo/desktop run check
pnpm --filter @lumo/mobile run build
pnpm --filter @lumo/server run test

# 为指定工作区添加、移除、更新依赖
pnpm --filter @lumo/desktop add <包名>
pnpm --filter @lumo/desktop add -D <开发依赖包名>
pnpm --filter @lumo/desktop remove <包名>
pnpm --filter @lumo/desktop update <包名>

# 给根目录工具脚本添加开发依赖
pnpm add -Dw <包名>

# 本地包之间的依赖
pnpm --filter @lumo/desktop add '@lumo/protocol@workspace:*'

# 执行已安装工具；运行脚本参数直接跟在脚本名后
pnpm --filter @lumo/desktop exec tauri --version
pnpm run release --help
```

有意修改依赖版本后执行 `pnpm install` 更新根锁文件，并一起保留相关 `package.json` 和 `pnpm-lock.yaml`。日常恢复环境及 CI 使用 `pnpm install --frozen-lockfile`，依赖声明与锁文件不一致时会直接失败。

## 服务部署与插件分发

服务端 Docker 镜像使用同一版本 pnpm、同一根锁文件，以 `--prod --frozen-lockfile --ignore-scripts` 安装。容器单独指定 `--config.node-linker=isolated`，使 `--filter @lumo/server...` 只安装服务及其共享协议包所需的依赖，避免把桌面和移动端依赖装进服务镜像。

插件仍发布到 npm 公共仓库，客户端继续从 npm 下载。pnpm 是本项目的依赖和发布工具，npm 是插件托管渠道：

```sh
pnpm run plugin:pack
pnpm run plugin:publish
# 其他插件可使用：
pnpm --filter @lumo-app/figma pack --pack-destination work
```

插件包只包含构建产物和清单，不包含工作区链接或 `node_modules`。AgentPlay 的许可证收集从实际安装的运行依赖图读取，不依赖已移除的 npm 锁文件。
