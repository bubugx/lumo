# 执行分析的 JavaScript 架构

分析逻辑运行于客户端内置 WebView 的 Web Worker，界面运行于原有隔离 iframe。插件不再启动本机 HTTP 服务，不下载语言运行环境，不依赖外部解释器。

## 模块边界

- `engine/parsers.mjs` 与 `databases.mjs`：将工具历史记录转换为协议无关元数据；数据库行的结构解析与 Cursor 根清单解码也在 JavaScript 中完成。
- `engine/builder.mjs`：合并 Lumo 精确轨迹和旧会话补录，生成 `agentplay/v1`；处理缓存 token、累计用量、并发 Agent、文件路径脱敏、错误与重试。
- `engine/facts.mjs` 与 `rules.mjs`：计算统计、健康分项与带证据的建议；不将缺失的费用和额度伪装成零。
- `engine/fixes.mjs`：生成预览、维护独立修复区块、先备份后写入、乐观并发校验及保留用户编辑的撤销。
- `engine/service.mjs`：会话来源、缓存、筛选、分页、统计与修复接口。Lumo 目录决定自身会话身份，原生轨迹只补充仍存在的会话。
- `browser/`：Worker 消息与宿主授权接口桥接。页面内的虚拟数据接口替代本机 HTTP 接口，沙箱禁止外部联网。
- `viewer/`：原有回放与分析界面，使用隔离页面专用的内存查询状态适配器，不修改父页面地址。

宿主 `plugin_execution.rs` 只提供受限文件与数据库行读取，以及项目配置的授权读写；不包含分析规则。执行进程、凭证与任意系统命令接口不向该插件开放。SQLite 仍使用客户端已有的原生数据库库读取，解析与分析不需要额外运行环境。

## 数据准确性

Lumo 会话名称与 ID 来自客户端目录，工具原生会话不会自动混入。精确日志替代同一运行的补录，补录明确标记时间近似。累计 token 采用单调计数差值；上下文占用单独统计；Claude 新输入与缓存桶、Gemini 重写消息、Kiro credits 分别处理。未上报的请求数、费用、剩余额度保持未知。

已显式选择的外部历史可提供图片与钩子错误详情；原始详情只驻留 Worker 内存，不写入导出的执行图或插件持久存储。Lumo 脱敏轨迹没有记录的正文与图片不会被猜测或还原。

## 修复保护

项目必须先授权。预览不创建目录或文件。应用前核对文件哈希，备份持久化成功后才写入；中断后可根据前后哈希恢复日志状态。每条建议有独立区块，撤销只处理对应区块，保留区块之外的用户编辑。授权规则和结束检查钩子需要审批；钩子只接受已识别的项目检查命令，不接受任意脚本。自动调优仅操作已授权且启用的项目；重新运行时，对至少 15 个后续会话的健康度下降进行检查，符合条件时撤销自动修复。

## 验收

JavaScript 测试覆盖协议解析、计数、脱敏、修复冲突与撤销；原有查看器测试覆盖回放与分析。浏览器测试使用禁止联网的隔离页面；原生验收挂载真实 `PluginHost`，通过 JavaScript 协议测试对端生成全部 16 个 Agent 的轨迹，验证实际 macOS WebKit 的 Worker 与宿主桥接。发布包还需执行文件清单检查，拒绝旧运行环境和解释器文件。

### 2026-11-03 最终安装包验收

- 分析引擎 19 项通过；包含历史规划记录的工具、用量、错误与隐私回归。
- 查看器 26 个文件、361 项测试通过。
- 全工作区 `npm run check` 通过。
- Chrome 隔离页面的会话导航、隐私切换、JSON / gzip 导入导出、主题、统计、健康分析和自动调优页面验收通过，未发起外部网络请求。
- 实际 npm 压缩包通过精确文件清单、JavaScript 语法、资源大小、清单一致性和构建内容一致性检查。
- 解压该包后，通过 `LUMO_AGENTPLAY_PACKAGE` 安装到真实 macOS 客户端进行 WebKit 验收，16 种 Agent 协议轨迹通过。协议对端为 JavaScript 测试进程，不代表逐家调用真实付费模型。

复验命令：

```sh
npm pack -w @lumo-app/agentplay --pack-destination work/agentplay-js-final-package
node scripts/verify-agentplay-package.mjs
LUMO_AGENTPLAY_PACKAGE="$PWD/work/agentplay-js-final-package/extracted/package" node scripts/verify-agentplay-native.mjs
node scripts/verify-agentplay-javascript.mjs
```

最终包位于 `work/agentplay-js-final-package/`，摘要见其中的 `result.json`。
此前的 `work/lumo-app-agentplay-0.1.1.tgz` 和旧客户端构建不能作为此次 JavaScript 迁移的发布产物。发布前必须使用最终包、重新构建客户端，并再次验证 npm 公开下载的字节与本地已测包一致。
