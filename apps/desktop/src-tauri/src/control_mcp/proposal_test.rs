use super::{
    auth,
    commands::{projects, Control},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};

#[tauri::command]
pub async fn control_mcp_test_proposal(
    app: AppHandle,
    control: State<'_, Control>,
    project_id: String,
) -> Result<Value, String> {
    let (resource, local) = {
        let running = control.running.lock().await;
        let server = running
            .as_ref()
            .ok_or("请先在外部接口设置中开启 MCP 接口")?;
        (server.resource.clone(), server.local_address.clone())
    };
    let verifier = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let next = app.clone();
    let target = resource.clone();
    let initial_project = project_id.clone();
    let (client, code) = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        let hub = next.state::<crate::Hub>();
        let _lock = hub.save_lock.blocking_lock();
        let snapshot = crate::host_snapshot::load(&hub.file, &hub.host)?;
        let project = projects(&snapshot)
            .into_iter()
            .find(|p| p.id == initial_project)
            .ok_or("请选择可用的测试项目")?;
        let client = auth::register(
            &hub.host,
            "任务收件箱通道测试",
            vec!["http://127.0.0.1:39291/callback".into()],
        )
        .map_err(|e| e.error_description)?;
        let result = (|| {
            let started = auth::begin(
                &hub.host,
                &client.id,
                "http://127.0.0.1:39291/callback",
                &target,
                "lumo:propose",
                &challenge,
                "S256",
                "inbox-test",
            )
            .map_err(|e| e.error_description)?;
            auth::approve(&hub.host, &started.id, vec![project], "lumo:propose", "ask")
                .map_err(|e| e.error_description)?;
            match auth::poll(&hub.host, &started.id, &started.poll_secret)
                .map_err(|e| e.error_description)?
            {
                auth::Poll::Ready { code, .. } => Ok((client.id.clone(), code)),
                _ => Err("测试授权未完成".into()),
            }
        })();
        if result.is_err() {
            let _ = auth::revoke_client(&hub.host, &client.id);
        }
        result
    })
    .await
    .map_err(|e| e.to_string())??;
    let store = app.state::<crate::Hub>().host.clone();
    let client_id = client.clone();
    let result=async {
      let http=reqwest::Client::builder().no_proxy().timeout(std::time::Duration::from_secs(10)).build().map_err(|e|e.to_string())?;
      let origin=resource.trim_end_matches("/mcp");let authority=origin.split_once("://").ok_or("接口地址无效")?.1;
      let tokens:Value=http.post(format!("http://{local}/token")).header("host",authority).form(&[("grant_type","authorization_code"),("code",code.as_str()),("client_id",client.as_str()),("redirect_uri","http://127.0.0.1:39291/callback"),("resource",resource.as_str()),("code_verifier",verifier.as_str())]).send().await.map_err(|e|e.to_string())?.json().await.map_err(|e|e.to_string())?;
      let token=tokens["access_token"].as_str().ok_or("接口鉴权测试失败")?;
      let project=app.state::<crate::Hub>();let selected={let _lock=project.save_lock.lock().await;let snapshot=crate::host_snapshot::load(&project.file,&project.host)?;projects(&snapshot).into_iter().find(|p|p.id==project_id).ok_or("测试项目已移除")?.id};
      let request=json!({"jsonrpc":"2.0","id":"inbox-test","method":"tools/call","params":{"name":"lumo_propose_task","arguments":{"requestId":uuid::Uuid::new_v4().to_string(),"projectId":selected,"title":"外部 MCP 通道测试","instruction":"这是一条接入测试任务。确认收件箱接收和来源记录后，可直接清理。","stage":"clarify","clarificationNote":"仅验证任务接收链路。","evidence":"通过本机 HTTP MCP、PKCE 令牌鉴权与 lumo_propose_task 实际提交。"}}});
      let reply:Value=http.post(format!("http://{local}/mcp")).header("host",authority).header("accept","application/json").bearer_auth(token).json(&request).send().await.map_err(|e|e.to_string())?.json().await.map_err(|e|e.to_string())?;
      if !reply["error"].is_null() || reply["result"]["isError"]==true {return Err("MCP 工具测试未通过，请查看接口授权与项目配置".into());}
      let text=reply["result"]["content"][0]["text"].as_str().ok_or("接口未返回提案回执")?;
      let value:Value=serde_json::from_str(text).map_err(|_|"提案回执无效")?;
        let rest:Value=http.post(format!("http://{local}/v1/task-inbox/items")).header("host",authority).header("accept","application/json").bearer_auth(token).json(&request["params"]["arguments"]).send().await.map_err(|e|e.to_string())?.json().await.map_err(|e|e.to_string())?;
        if rest["id"]!=value["id"] || !rest["id"].is_string(){return Err("HTTP 提案接入或幂等测试失败".into());}
        Ok(json!({"id":value["id"],"steps":["PKCE 令牌鉴权通过","HTTP MCP 提交通过","HTTP 提案与幂等重投通过","待澄清测试任务已持久化"],"state":value["state"]}))
    }.await;
    let _ =
        tauri::async_runtime::spawn_blocking(move || auth::revoke_client(&store, &client_id)).await;
    result
}
