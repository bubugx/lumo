pub(crate) const AGREEMENT_REQUIRED: &str = "DevEco Code 需要确认产品协议。请在运行 Agent 的电脑上打开「设置 → Agents → DevEco Code → 使用设置」，阅读并确认产品协议后重试。";

pub(crate) fn is_agreement_rejection(text: &str) -> bool {
    matches!(text.trim(),
        "Review the product agreements in DevEco Code or run `deveco auth consent` on the server before continuing."
        | "The DevEco Code service agreements changed. Review and accept them before retrying your request.")
}
