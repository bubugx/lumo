//! Read-only product guidance, with availability from this connection's catalog.
use super::Module;
use serde_json::{json, Value};

pub(crate) fn reference_instructions(mentions: &[&str]) -> Option<String> {
    let reference: Value = serde_json::from_str(include_str!("../../resources/lumo-guide.json"))
        .expect("embedded Lumo reference");
    mentions
        .contains(&reference["id"].as_str()?)
        .then(|| reference["instructions"].as_str().unwrap().to_owned())
}

pub(crate) fn message_instructions(message: &Value) -> Option<String> {
    let mentions = message["mentionIds"]
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>();
    reference_instructions(&mentions)
}

pub(super) fn module() -> Module {
    Module {
        id: "lumo".into(),
        label: "Lumo 能力指南".into(),
        description: "了解 Lumo 客户端可以做什么、如何组合能力实现用户需求；查看当前连接的可用模块和使用条件 lumo capabilities guide help 能力 指南 使用 方案".into(),
        source: Value::Null,
        tools: vec![json!({
            "name": "lumo_guide",
            "description": "只读查询 Lumo 能力指南。按用户问题返回适用场景、操作步骤、当前可发现的工具与使用条件，帮助规划在 Lumo 内的实现方案。不会创建或执行任务，不读取会话、文件或密钥。",
            "inputSchema": {"type":"object","properties":{"question":{"type":"string","maxLength":2000}},"additionalProperties":false},
            "annotations": {"readOnlyHint":true,"destructiveHint":false}
        })],
        declared: vec![],
    }
}

pub(crate) fn routes(question: &str) -> Vec<&'static str> {
    let query = question.to_lowercase();
    [
        ("a2a", &["a2a","agent card","请求头"][..]),
        ("knowledge", &["查知识","检索知识","搜索知识","查找知识","search knowledge"]),
        ("resources", &["规则","skill 配置","mcp 配置","创建知识库","更新知识库","资源映射"]),
        ("roles", &["编辑角色","修改角色","创建角色","新建角色","新增角色","归档角色","角色配置"]),
        ("workflows", &["工作流","workflow"]),
        ("schedules", &["巡检","定时","周期检查","周期执行","每周执行","每小时","计划任务"]),
        ("plugins", &["启用需求","停用插件","安装插件","启用插件","更新插件","升级插件","插件商店"]),
        ("plugin:lumo.requirements", &["创建需求","审核需求","需求文档","需求空间"]),
        ("devices", &["电脑","跨设备","跨机器","跨端"]),
        ("task_inbox", &["任务默认","默认任务","默认模型","任务总结","权限","任务草稿","任务收件箱"]),
        ("projects", &["创建项目","新建项目","改名项目","修改项目","归档项目","删除项目","关联目录"]),
        ("sessions", &["会话历史","历史正文","查会话","查找会话","搜索会话","归档会话","历史正文"]),
        ("concierge", &["散落会话","整理会话","会话整理","归类会话","关联仓库","整理最近","续接团队"]),
        ("notifications", &["发通知","发送通知","飞书","企业微信","钉钉","telegram","slack","通知渠道","webhook"]),
        ("accounts", &["登录状态","可用模型","订阅额度","账号额度","使用额度"]),
        ("activity", &["正在运行","等待原因","阻塞工具","活动记录"]),
    ].into_iter().filter_map(|(module,words)|words.iter().any(|word|query.contains(word)).then_some(module)).collect()
}

pub(crate) fn routing_hint(question: &str) -> Option<String> {
    let modules = routes(question);
    (!modules.is_empty()).then(|| format!(
        "本轮可先用 tools_search 核对相关模块 {}，再按需加载准确工具。结合当前用户意图决定查询、修改或派发。",
        modules.join("、")
    ))
}

pub(super) fn guide(modules: &[Module], question: &str) -> Value {
    let scenarios = json!([
        {"name":"整理会话与项目","keywords":"projects sessions organize history 散落 会话 整理 关联 项目 正文 搜索","modules":["projects","sessions","concierge"],"steps":["通过 sessions 的 session_search 查找跨项目历史和来源消息。","用 lumo_organize_work 查看目录匹配和主题候选，再用 lumo_organize_apply 应用，主题关联在原会话确认。","项目可通过 projects 查询、创建、修改关联目录、归档或删除。"]},
        {"name":"管理任务默认配置与草稿","keywords":"defaults summary task 默认 模型 权限 思考深度 草稿 总结","modules":["task_inbox"],"steps":["先读 task_inbox_defaults_get，再用对应 revision 保存默认配置。","task_inbox_summary 返回来源会话的任务草稿。审阅后再提交或执行。"]},
        {"name":"配置通知与查看运行状况","keywords":"通知 渠道 发送 health quota activity 账号 额度 阻塞 等待 运行","modules":["notifications","accounts","activity"],"steps":["查询通知渠道并确认目标，使用 notification_channel_test 或 notification_send，核对每个渠道的真实状态。","使用 account_health 按实际账号查询登录、模型或额度。","使用 activity_list 查看正在运行的工作、等待原因和状态进度。"]},
        {"name":"安装和管理插件","keywords":"plugin marketplace 插件 安装 更新 启用 停用 升级","modules":["plugins"],"steps":["plugin_list 核对已安装版本和启用状态，plugin_marketplace_list 查询商店版本及权限。","安装、升级和启用按实际清单确认。完成后用 plugin_list 和 tools_search 核对。"]},
        {"name":"设计界面与原型","keywords":"design 设计 界面 原型 画布 app ui","modules":["plugin:lumo.figma"],"steps":["在工具中启用 Design；已有设计从插件选取页面或节点并发送到当前会话。","Agent 搜索 design，加载 design_create 或 design_document；按引用和 revision 编辑真实节点。","调用 design_preview 检查实际渲染，修复溢出和遮挡后重新读取确认。"]},
        {"name":"开发网页并验收","keywords":"web website browser 网站 网页 前端 开发 测试 验收","modules":["terminal","browser"],"steps":["在项目中打开会话，明确页面、功能和验收条件。","Agent 用 terminal_start 启动持续开发服务，terminal_read 检查日志。","用 browser_open 在 Lumo 工具浏览器打开服务，结合 snapshot、交互操作和截图验收，不能只凭编译通过交付。"]},
        {"name":"需求到团队协作交付","keywords":"team requirement 项目 需求 团队 角色 协作 评审 分工","modules":["plugin:lumo.requirements","roles","devices"],"steps":["在需求空间整理目标和验收条件，选取需求文档加入会话；未启用该插件时可先在普通会话讨论。","通过 roles 按需查询、创建、编辑、归档或删除角色定义；用户通过 @team 或会话模式启用团队协作，创建角色不等于启动执行。","Agent 按需读取需求并分工；有独立跨电脑任务时先 device_list 核实可用电脑，再派发并等待结果。","由协调者检查实际产物和验收证据，在需求中记录进度与结论。"]},
        {"name":"可重复流程与定时检查","keywords":"workflow schedule automation 工作流 流程 自动化 定时 巡检 收件箱 待办","modules":["schedules","task_inbox","workflows"],"steps":["在工作流工具中编排步骤、角色、输入和验收条件；可用时通过 @需求整理把已完成会话整理为可复用工作流。","通过 workflows 按需管理真实工作流定义；通过 schedules 查询、创建、修改、启停或删除定时计划，保存后核对 revision 和下次执行时间。","让检查任务通过 task_inbox_propose 提交有依据的后续工作，进入收件箱等待用户确认；提交不等于执行。","需要创建计划时，搜索 schedules，先用 schedule_list 检查现有计划，再用 schedule_create 创建并核对返回的 ID 与下次执行时间。"]},
        {"name":"知识、规则和经验复用","keywords":"knowledge memory skill find-skills 知识 文档 资料 记忆 经验 规则 技能 网络 搜索 安装","modules":["resources","knowledge","memory","skills"],"steps":["内置 find-skills 复用 Vercel 开源技能；Agent 加载 skills 模块，联网搜索 skills.sh 社区索引、查看真实包内容，再安装到 Lumo 共享目录。","skills.sh 不可达时明确标记 GitHub 官方技能目录回退与搜索范围；本地已安装技能由资源目录发现。","Agent 搜索 resources，按需 list/get 查询并 create/update/delete/import 管理知识、规则、Skill、MCP 和映射；修改使用最新 revision，全局资源需显式选择 scope=global。","Agent 搜索并加载 knowledge 或 memory，按需检索来源与证据；引用具体片段，不把全部资料塞进每一轮。","Skill 是可读取的工作指南，MCP 是工具连接；只有实际配置且授权的资源可用。"]},
        {"name":"办公文件与本机应用","keywords":"office docx pptx xlsx word excel 文档 报告 演示 幻灯 表格 应用 电脑","modules":["office","computer"],"steps":["Agent 查询 office 工具参数，创建真实可编辑的文档、演示或工作簿，并检查预览和内容。","需要使用本机应用时先发现 computer 工具并读取实际界面，再在授权范围内操作；受系统权限和平台支持限制。","将实际生成的文件作为交付物，说明验证结果。"]},
        {"name":"连接远端 A2A Agent","keywords":"a2a agent card remote agent 远端 远程 请求头 令牌 接入","modules":["a2a"],"steps":["打开「设置 → Agents → A2A Agent」，导入 Agent Card 或填写服务地址。按服务要求保存 Bearer 令牌或展开自定义请求头，再检测连接。","Agent 在当前连接提供 a2a 模块时，可先用 a2a_list 或 a2a_get 查询，再按当前授权调用 a2a_create 或 a2a_update。更新使用最新 revision，查询只返回令牌状态和请求头名称。","在普通单人会话中用 @ 选择一个已配置的 A2A Agent，该调用由远端服务执行并使用服务端模型。"]},
        {"name":"用 Lumo 管家交办项目工作","keywords":"concierge lumo delegation 管家 交办 派发 已安排 待审核","modules":["concierge","task_inbox"],"steps":["在会话侧栏打开 Lumo 管家并说明项目、目标和验收条件。也可在普通项目单人会话选择 @lumo，沿用当前项目。","问答和状态查询由管家直接处理。需要独立上下文的项目只读问询可安排单独会话。项目实施与测试通过 concierge 派发到项目任务。","在「已安排的工作」打开执行记录、回答提问或处理授权。交付待审核时，在对应任务中验收或提出修改。"]},
        {"name":"手机连接电脑并跟进管家","keywords":"mobile phone pair smartphone 手机 移动 扫码 配对 设备 远程","modules":["devices"],"steps":["电脑打开「设置 → 设备与协作 → 手机扫码连接」，手机在「设备」扫码，再在电脑确认。","在手机底部「管家」交办工作，打开「已安排的工作」跟进任务，或进入原会话处理提问与审批。","远程操作需要执行电脑在线并运行 Lumo。项目文件留在所属电脑，可以从移动会话发送附件。"]},
        {"name":"清理任务执行空间","keywords":"task workspace cleanup release restore 任务 执行空间 工作区 清理 释放 恢复","modules":["task_inbox"],"steps":["搜索 task_inbox，先 list/get 核对任务 ID、工作区归属和最新 revision。","使用 task_inbox_workspace 的 release 登记清理；运行中的任务等执行和终端退出后保存成果再释放，不删除项目原目录或用户指定目录。","requested 仅表示请求已保存，通过 get 核对工作区最终状态和错误。需要时用 cancel 取消待执行请求，用 restore 恢复已经释放的工作区；任务与成果继续保留。"]},
        {"name":"扩展工具与项目工作区","keywords":"plugin mcp git deploy 插件 扩展 工具 部署 代码 分支","modules":[],"steps":["在工具或插件管理中启用已安装的插件，例如 Git 工作区、部署工具；在资源管理中配置 MCP。","插件声明 Agent 工具且当前会话满足资源条件后，可通过 tools_search 发现；仅有界面功能的插件需要用户在客户端操作。","Agent 根据当前工具返回的参数和权限执行，不能假定未返回的部署、Git 或客户端设置接口存在。"]}
    ]);
    let query = question.trim().to_lowercase();
    let mut terms: Vec<String> = query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|term| !term.is_empty())
        .map(String::from)
        .collect();
    let chars: Vec<char> = query.chars().collect();
    terms.extend(
        chars
            .windows(2)
            .filter(|pair| pair.iter().all(|c| !c.is_ascii() && c.is_alphanumeric()))
            .map(|pair| pair.iter().collect::<String>()),
    );
    let mut ranked: Vec<_> = scenarios
        .as_array()
        .unwrap()
        .iter()
        .map(|scenario| {
            let haystack = format!("{} {}", scenario["name"], scenario["keywords"]).to_lowercase();
            let score = terms
                .iter()
                .filter(|term| haystack.contains(term.as_str()))
                .count();
            let mut scenario = scenario.clone();
            scenario.as_object_mut().unwrap().remove("keywords");
            scenario["moduleAvailability"] = json!(scenario["modules"]
                .as_array()
                .unwrap()
                .iter()
                .map(|id| {
                    let module = modules.iter().find(|m| id.as_str() == Some(m.id.as_str()));
                    json!({"module":id,"status":match module {
                        Some(m) if !m.tools.is_empty() => "discoverable",
                        Some(_) => "needs_reference",
                        None => "not_in_current_connection"
                    }})
                })
                .collect::<Vec<_>>());
            (score, scenario)
        })
        .collect();
    ranked.sort_by(|a, b| b.0.cmp(&a.0));
    let has_matches = ranked.iter().any(|(score, _)| *score > 0);
    json!({
        "title":"Lumo 能力指南",
        "question":question,
        "purpose":"结合用户目标选择 Lumo 内的能力与步骤，给出可实施的方案和验收方式。",
        "consultationOnly":true,
        "availabilityNote":"以下是当前工具连接可发现的模块。可发现不代表每项操作已获授权；实际调用仍校验会话、引用、平台和系统权限。未出现不代表客户端完全不支持，可能尚未安装、启用或关联资源。",
        "suggestedModules": routes(question).into_iter().filter(|id|modules.iter().any(|module|module.id==*id)).collect::<Vec<_>>(),
        "availableModules": modules.iter().filter(|m|m.id!="lumo").map(|m|json!({
            "module":m.id,"name":m.label,"description":m.description,
            "availableTools":m.tools.iter().map(|t|t["name"].clone()).collect::<Vec<_>>(),
            "needsReference":m.declared.iter().filter(|t|!m.tools.iter().any(|a|a["name"]==t["name"]))
                .map(|t|t["name"].clone()).collect::<Vec<_>>()
        })).collect::<Vec<_>>(),
        "scenarios":ranked.into_iter().filter(|(score,_)| !has_matches || *score>0).map(|(_,scenario)|scenario).collect::<Vec<_>>(),
        "toolWorkflow":["tools_search 查询相关模块；空查询可分页查看当前目录。","tools_load 只加载本次所需工具，遵守模块 instructions。","只读操作用 tools_read，修改操作用 tools_call；使用返回的准确 module、tool 和 schema。","执行后读取真实结果并验证，工具不可用时说明原因与需要用户完成的配置。"],
        "clientSetup":["在「设置 → Agents → 本地 Agent」检测或安装 CLI 并登录，远端 A2A 在独立标签页配置。","通过 Lumo 入口或普通单人会话 @lumo 交办工作。独立入口可指明项目，项目内 @lumo 默认沿用当前项目。团队成员与任务执行会话直接完成当前工作。","团队、工作流、计划任务和插件功能受当前配置影响；需要用户在对应界面配置的步骤应明确列出。"],
        "answerFormat":["先说明推荐方案及其与用户目标的关系。","列出所用能力、当前可用情况、前置条件和具体步骤。","区分用户界面操作与 Agent 可调用工具，并给出结果验证方式。","咨询时先给方案；只有用户要求实施时才执行写入或派发，不编造完成状态。"]
    })
}

#[cfg(test)]
mod tests {
    use super::super::{
        tests::{call, payload},
        Gateway,
    };
    use super::*;

    #[tokio::test]
    async fn guide_is_discoverable_loadable_and_readable_without_other_sources() {
        let mut gateway = Gateway::default();
        let found = payload(&call(&mut gateway, "tools_search", json!({"query":"lumo"})).await);
        assert_eq!(found["modules"][0]["module"], "lumo");
        let denied = call(
            &mut gateway,
            "tools_read",
            json!({"module":"lumo","tool":"lumo_guide","arguments":{}}),
        )
        .await;
        assert_eq!(denied["result"]["isError"], true);
        let loaded = payload(&call(&mut gateway, "tools_load", json!({"module":"lumo"})).await);
        assert_eq!(loaded["tools"][0]["annotations"]["readOnlyHint"], true);
        let guide = payload(&call(&mut gateway, "tools_read", json!({"module":"lumo","tool":"lumo_guide","arguments":{"question":"如何开发网页并验收？"}})).await);
        assert_eq!(guide["consultationOnly"], true);
        assert_eq!(guide["availableModules"], json!([]));
        assert_eq!(guide["scenarios"][0]["name"], "开发网页并验收");
        assert_eq!(
            guide["scenarios"][0]["moduleAvailability"][0]["status"],
            "not_in_current_connection"
        );
        let invalid = call(
            &mut gateway,
            "tools_read",
            json!({"module":"lumo","tool":"lumo_guide","arguments":{"execute":true}}),
        )
        .await;
        assert_eq!(invalid["result"]["isError"], true);
    }

    #[tokio::test]
    async fn guide_rechecks_current_catalog_and_never_serializes_source_credentials() {
        let mut gateway = Gateway {
            sources: vec![
                json!({"args":["--browser-mcp","http://127.0.0.1:1/private"],"env":{"LUMO_BROWSER_CAPABILITY":"secret-token"}}),
            ],
            ..Default::default()
        };
        call(&mut gateway, "tools_load", json!({"module":"lumo"})).await;
        let request = json!({"module":"lumo","tool":"lumo_guide","arguments":{}});
        let first = payload(&call(&mut gateway, "tools_read", request.clone()).await);
        let browser = first["availableModules"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["module"] == "browser")
            .unwrap();
        assert!(browser["availableTools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t == "browser_open"));
        assert!(!first.to_string().contains("secret-token"));
        assert!(!first.to_string().contains("127.0.0.1"));
        gateway.sources.clear();
        let refreshed = payload(&call(&mut gateway, "tools_read", request).await);
        assert_eq!(refreshed["availableModules"], json!([]));
    }

    #[test]
    fn declared_plugin_tools_are_shown_as_needing_references() {
        let modules = vec![Module {
            id: "plugin:lumo.figma".into(),
            label: "Design".into(),
            description: "Design".into(),
            source: Value::Null,
            tools: vec![],
            declared: vec![json!({"name":"lumo_figma_design_document"})],
        }];
        let result = guide(&modules, "设计原型");
        assert_eq!(
            result["availableModules"][0]["needsReference"][0],
            "lumo_figma_design_document"
        );
        assert_eq!(
            result["scenarios"][0]["moduleAvailability"][0]["status"],
            "needs_reference"
        );
    }
}
