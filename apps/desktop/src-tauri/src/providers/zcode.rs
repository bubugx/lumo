use super::*;
pub(super) struct Zcode;
impl ProviderAdapter for Zcode {
    fn wire_message(&self, value: &mut Value) {
        if let Some(object) = value.as_object_mut() {
            object.remove("jsonrpc");
        }
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            account_limits: false,
            custom_models: true,
            live_steering: false,
            native_goals: false,
            context_fork: false,
        }
    }
    fn configure(&self, cmd: &mut Command, _req: &RunRequest) -> Result<(), String> {
        cmd.env("ZCODE_APP_SERVER_AUTH_MODE", "standalone");
        Ok(())
    }
    fn configure_model(
        &self,
        cmd: &mut Command,
        _req: &RunRequest,
        profile: &Profile,
        secret: &str,
    ) -> Result<(), String> {
        cmd.env("OPENAI_API_KEY", &secret)
            .env("OPENAI_BASE_URL", &profile.base_url)
            .env("ANTHROPIC_API_KEY", &secret)
            .env("ANTHROPIC_AUTH_TOKEN", &secret)
            .env(
                "ANTHROPIC_BASE_URL",
                profile.base_url.trim_end_matches("/v1"),
            )
            .env("OPENAI_MODEL", &profile.model)
            .env("ANTHROPIC_MODEL", &profile.model);
        Ok(())
    }
    fn execute(&self, p: Arc<Process>) -> ProviderFuture {
        Box::pin(async move {
            let r = &p.request;
            let prompt = format!("{}\n\n{}", r.instructions, r.prompt);
            super::zcode_protocol::execute(p.clone(), prompt).await?;
            Ok(())
        })
    }

    fn incoming(&self, p: Arc<Process>, v: Value) -> EventFuture {
        Box::pin(async move { p.zcode_event(v).await })
    }
}
