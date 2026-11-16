# 桌面交互性能优化验收（2026-11-16）

## 范围与发现

本轮针对创建/切换会话、团队角色编辑弹窗滚动、后台持续输出时的内容操作进行优化。保留工作区原有并行功能改动，不提交或重置他人的修改。

1. App、SessionDialogs、Roles 与 RoleForm 存在过宽的 Zustand 订阅。无关宿主游标/会话变更会触发外壳、侧栏、角色目录和表单重渲染。角色目录还受父组件重渲染影响。
2. 切换会话会扫描资源。同根目录的并发读取未去重；相同扫描结果也替换资源数组，触发渲染和保存。扫描合并还使用 await 前的状态，可能覆盖扫描期间的资源变更。
3. SessionList 每次父级更新重建所有行；项目查找逐行线性扫描。右键菜单根节点以页面/会话 scope 为 key，切换时重新挂载。
4. CompanionScene 持续运行 requestAnimationFrame，即使工作台已隐藏；每帧查找模型节点、遍历材质并分配临时向量。

## 实现

- App 使用浅比较和所需字段订阅；关闭的 SessionDialogs 不再订阅完整会话集合；Roles/RoleForm 仅订阅角色、Agent 和必需操作，角色目录使用 memo 隔离父级更新。
- 会话列表及每行 memo，选择/添加项目回调保持稳定；项目查找使用 Map。右键菜单改为受控开关，在 scope 变更时关闭，保留已挂载根节点。
- createResourceScanner 合并同根目录进行中的读取，不缓存已完成读取；失败后可以重试。扫描结果从当前状态合并，保留用户开关和其他工作区的结果。内容无变化时保留对象/数组引用，不触发更新或资源保存。
- CompanionScene 根据 IntersectionObserver 与页面可见性启停渲染循环；重新可见时恢复。缓存动画节点、jade 材质和临时向量，移除每帧模型遍历。

## 对照结果

生产构建测试夹具中，对照恢复旧的全局订阅方式与优化后的订阅方式，每次分别投递 20 次状态变更；测试计数仅在夹具构建中注入，不进入正式代码。

| 场景 | 原订阅方式 | 优化后 |
| --- | ---: | ---: |
| 无关宿主游标更新：App 渲染 | 20 | 0 |
| 无关宿主游标更新：SessionList 渲染 | 20 | 0 |
| 无关会话更新：Roles 渲染 | 20 | 0 |
| 无关会话更新：RoleForm 渲染 | 20 | 0 |

100 个合成会话的浏览器切换双帧测量中位数，前后均约 33.3 ms。该数据包含固定两次 requestAnimationFrame 的等待，不能据此宣称切换延迟下降某个百分比；可确认的收益是减少无效渲染及隐藏动画负载。

隔离 Tauri WKWebView 窗口：100 个会话切换、新建会话、角色编辑保存与弹窗滚动均通过。350 ms 观察窗口内，Lumo 形象可见时绘制 21 帧，页面隐藏时 0 帧；返回工作台后恢复绘制。使用生产 React/Store 及真实 WebGL，原生业务服务使用确定性夹具，不代表真实模型调用或网络端到端性能验收。

## 验证结果

- 桌面 Vitest：63 个测试文件、408 项通过，包含新增资源扫描并发去重、失败重试、引用保留、用户开关与跨工作区合并测试。
- 综合生产 UI 回归：36 项通过，pageerror 为空；含 180 条长历史滚动、双任务每 20 ms 输出时切换与编辑、任务队列、重试、跨页弹窗关闭、文件及终端切换。
- TypeScript、原生接口契约、全项目检查与架构检查通过。
- 桌面生产构建通过；隔离原生客户端构建和运行通过。
- 隔离原生测试进程已退出，临时实例数据目录已清理，未读取真实会话内容作为夹具。

为运行既有综合回归，修正了过期测试步骤：文件名按钮现在先打开项目菜单；队列编辑现在回到输入框；规则应用方式现在使用 Radix Select。没有为满足旧测试恢复旧产品交互。

## 证据与重跑

- work/interaction-performance/before.json、after.json：状态订阅对照及双帧时延。
- work/interaction-performance/native/result.json：真实 WKWebView 交互与动画启停。
- work/conversation-fixes-browser.json：36 项综合交互回归。
- LUMO_INTERACTION_PERF=after node scripts/verify-conversation-fixes.mjs
- node scripts/verify-client-performance-native.mjs（先运行上一条构建夹具）
- node scripts/verify-conversation-fixes.mjs
- pnpm --filter @lumo/desktop test
- pnpm check

本轮验收使用隔离客户端窗口，不替换正在使用的正式客户端，不修改用户的会话或文档数据。
