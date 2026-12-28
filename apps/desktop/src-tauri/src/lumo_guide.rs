use serde_json::Value;

pub(crate) fn reference_instructions(mentions: &[&str]) -> Option<String> {
    let reference: Value = serde_json::from_str(include_str!("../resources/lumo-guide.json"))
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

pub(crate) fn routes(question: &str) -> Vec<&'static str> {
    let query = question.to_lowercase();
    [
        ("a2a", &["a2a", "agent card", "请求头"][..]),
        (
            "knowledge",
            &[
                "查知识",
                "检索知识",
                "搜索知识",
                "查找知识",
                "search knowledge",
            ],
        ),
        (
            "resources",
            &[
                "规则",
                "skill 配置",
                "mcp 配置",
                "创建知识库",
                "更新知识库",
                "资源映射",
            ],
        ),
        (
            "roles",
            &[
                "编辑角色",
                "修改角色",
                "创建角色",
                "新建角色",
                "新增角色",
                "归档角色",
                "角色配置",
            ],
        ),
        ("workflows", &["工作流", "workflow"]),
        (
            "schedules",
            &[
                "巡检",
                "定时",
                "周期检查",
                "周期执行",
                "每周执行",
                "每小时",
                "计划任务",
            ],
        ),
        (
            "plugins",
            &[
                "启用需求",
                "停用插件",
                "安装插件",
                "启用插件",
                "更新插件",
                "升级插件",
                "插件商店",
            ],
        ),
        (
            "plugin:lumo.requirements",
            &["创建需求", "审核需求", "需求文档", "需求空间"],
        ),
        ("devices", &["电脑", "跨设备", "跨机器", "跨端"]),
        (
            "task_inbox",
            &[
                "任务默认",
                "默认任务",
                "默认模型",
                "任务总结",
                "权限",
                "任务草稿",
                "任务收件箱",
            ],
        ),
        (
            "projects",
            &[
                "创建项目",
                "新建项目",
                "改名项目",
                "修改项目",
                "归档项目",
                "删除项目",
                "关联目录",
            ],
        ),
        (
            "sessions",
            &[
                "会话历史",
                "历史正文",
                "查会话",
                "查找会话",
                "搜索会话",
                "归档会话",
                "历史正文",
            ],
        ),
        (
            "concierge",
            &[
                "散落会话",
                "整理会话",
                "会话整理",
                "归类会话",
                "关联仓库",
                "整理最近",
                "续接团队",
            ],
        ),
        (
            "notifications",
            &[
                "发通知",
                "发送通知",
                "飞书",
                "企业微信",
                "钉钉",
                "telegram",
                "slack",
                "通知渠道",
                "webhook",
            ],
        ),
        (
            "accounts",
            &["登录状态", "可用模型", "订阅额度", "账号额度", "使用额度"],
        ),
        (
            "activity",
            &["正在运行", "等待原因", "阻塞工具", "活动记录"],
        ),
    ]
    .into_iter()
    .filter_map(|(module, words)| {
        words
            .iter()
            .any(|word| query.contains(word))
            .then_some(module)
    })
    .collect()
}

pub(crate) fn routing_hint(question: &str) -> Option<String> {
    let modules = routes(question);
    (!modules.is_empty()).then(|| format!(
        "本轮可先用 tools_search 核对相关模块 {}，再按需加载准确工具。结合当前用户意图决定查询、修改或派发。",
        modules.join("、")
    ))
}
