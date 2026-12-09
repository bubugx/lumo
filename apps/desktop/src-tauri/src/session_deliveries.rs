//! Conversation links to authoritative plugin records. Only metadata crosses
//! this boundary; document bodies, design trees and deployment output stay lazy.
use serde_json::{json, Value};
use std::path::Path;
use tauri::State;

pub(crate) fn read(root: &Path, data: &Value, session_id: &str) -> Result<Value, String> {
    let session = data["sessions"].as_array().into_iter().flatten()
        .find(|s| s["id"] == session_id && !s["archivedAt"].is_number())
        .ok_or("会话已移除或归档")?;
    let mut resources = Vec::new();
    let mut errors = Vec::new();
    for plugin in data["plugins"].as_array().into_iter().flatten().filter(|p| p["enabled"] == true) {
        let Some(pid) = plugin["id"].as_str() else { continue };
        let permissions = &plugin["manifest"]["permissions"];
        let has = |permission: &str| permissions.as_array().is_some_and(|p| p.contains(&json!(permission)));
        let found = if has("requirements.read") {
            crate::requirements::deliveries(root, pid, session_id, session["workspaceId"].as_str().unwrap_or(""))
        } else if has("design.read") {
            crate::design::deliveries(root, pid, session_id, session)
        } else if has("deploy.read") {
            crate::deployment::deliveries(root, pid, session_id)
        } else { continue };
        match found {
            Ok(items) => for mut item in items {
                item["key"] = json!(format!("{pid}:{}:{}", item["kind"].as_str().unwrap_or(""), item["id"].as_str().unwrap_or("")));
                item["pluginId"] = json!(pid);
                item["pluginName"] = plugin["manifest"]["name"].clone();
                item["canOpen"] = json!(plugin["manifest"]["contributes"]["resourceNavigation"] == true);
                resources.push(item);
            },
            Err(_) => errors.push(json!({"pluginId":pid,"message":"关联内容暂时读取失败，请重试"})),
        }
    }
    resources.sort_by_key(|r| std::cmp::Reverse(r["updatedAt"].as_i64().unwrap_or(0)));
    Ok(json!({"resources":resources,"errors":errors}))
}

#[tauri::command]
pub async fn session_deliveries(view: tauri::Webview, state: State<'_, crate::Hub>, session_id: String) -> Result<Value, String> {
    if view.label() != "main" { return Err("只有主工作台能读取会话成果".into()); }
    let file = state.file.clone();
    tokio::task::spawn_blocking(move || {
        let root = file.parent().ok_or("应用目录不存在")?;
        let data = crate::plugin_authorization::read(&file)?;
        read(root, &data, &session_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn real_plugin_records_are_session_scoped_current_and_metadata_only() {
        let root=std::env::temp_dir().join(format!("lumo-deliveries-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let mut data=json!({"sessions":[{"id":"chat","workspaceId":"project"},{"id":"other"}],"workspaces":[{"id":"project","name":"项目"}],"plugins":[{"id":"lumo.requirements","enabled":true,"manifest":{"name":"需求空间","permissions":["requirements.read"]}},{"id":"lumo.figma","enabled":true,"manifest":{"name":"Design","permissions":["design.read"]}},{"id":"lumo.deploy","enabled":true,"manifest":{"name":"部署空间","permissions":["deploy.read"]}}]});
        std::fs::write(root.join("workspace.json"),data.to_string()).unwrap();
        let create=|session,title,command|crate::requirements::execute(&root,"lumo.requirements","create",&json!({"title":title,"text":"PRIVATE_BODY","commandId":command}),session,Value::Null).unwrap();
        let doc=create("chat","当前需求","first");
        create("chat","第二需求","second");create("other","PRIVATE_OTHER_TITLE","third");
        crate::requirements::execute(&root,"lumo.requirements","edit",&json!({"id":doc["id"],"expectedRevision":1,"commandId":"edit","text":"PRIVATE_NEW_BODY"}),"chat",Value::Null).unwrap();
        let design=crate::design::create_for_agent(&root,"lumo.figma","chat","design","当前设计").unwrap();
        crate::design::create_for_agent(&root,"lumo.figma","other","private","PRIVATE_OTHER_DESIGN").unwrap();
        let found=read(&root,&data,"chat").unwrap();
        assert_eq!(found["resources"].as_array().unwrap().len(),3);
        assert!(found["errors"].as_array().unwrap().is_empty());
        assert!(!found.to_string().contains("PRIVATE"));
        let item=found["resources"].as_array().unwrap().iter().find(|r|r["id"]==doc["id"]).unwrap();
        assert_eq!(item["documentRevision"],2);assert_eq!(item["association"],"session");
        assert!(found["resources"].as_array().unwrap().iter().any(|r|r["id"]==design["projectId"]));
        data["plugins"][0]["enabled"]=json!(false);
        assert_eq!(read(&root,&data,"chat").unwrap()["resources"].as_array().unwrap().len(),1);
        data["sessions"][0]["archivedAt"]=json!(1);assert!(read(&root,&data,"chat").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn requirement_metadata_reads_while_the_host_writer_is_open() {
        let root = std::env::temp_dir().join(format!("lumo-deliveries-{}", uuid::Uuid::new_v4()));
        let host = crate::host_store::HostStore::open(&root.join("host-runtime")).unwrap();
        let plugin = "lumo.requirements";
        let data = json!({
            "sessions":[{"id":"chat"}],
            "plugins":[{"id":plugin,"enabled":true,"manifest":{"permissions":["requirements.read"]}}]
        });
        crate::requirements::execute(&root, plugin, "create", &json!({
            "title":"当前需求", "text":"fixture", "commandId":"create"
        }), "chat", Value::Null).unwrap();

        let writer = host.connection().unwrap();
        writer.execute_batch("BEGIN IMMEDIATE").unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let path = root.clone();
        let reader = std::thread::spawn(move || tx.send(read(&path, &data, "chat")).unwrap());
        let result = rx.recv_timeout(std::time::Duration::from_secs(2));
        writer.execute_batch("ROLLBACK").unwrap();
        reader.join().unwrap();
        let result = result.expect("delivery metadata must not wait for the writer").unwrap();
        assert_eq!(result["resources"][0]["title"], "当前需求");
        assert_eq!(result["errors"], json!([]));
        drop(writer);
        drop(host);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    #[ignore = "interactive QA bridge; requires LUMO_DELIVERIES_QA_ROOT"]
    fn fixture_rpc() {
        use std::io::{BufRead,Write};
        let root=std::path::PathBuf::from(std::env::var("LUMO_DELIVERIES_QA_ROOT").unwrap());
        std::fs::create_dir_all(&root).unwrap();
        println!("DELIVERIES_QA_READY");std::io::stdout().flush().unwrap();
        for line in std::io::stdin().lock().lines(){
            let r:Value=serde_json::from_str(&line.unwrap()).unwrap();
            let session=r["sessionId"].as_str().unwrap_or("a");let args=&r["args"];
            let result:Result<Value,String>=match r["action"].as_str().unwrap(){
                "snapshot"=>std::fs::write(root.join("workspace.json"),args.to_string()).map(|_|Value::Null).map_err(|e|e.to_string()),
                "read"=>read(&root,&crate::plugin_authorization::read(&root.join("workspace.json")).unwrap(),session),
                "requirements"=>crate::requirements::execute(&root,"lumo.requirements",r["method"].as_str().unwrap(),args,session,json!({"source":"agent","role":"product"})),
                "design"=>crate::design::dispatch(&root,"lumo.figma",r["method"].as_str().unwrap(),args),
                "deploy"=>crate::deployment::execute(&root,"lumo.deploy",r["method"].as_str().unwrap(),args,session,false),
                "editor"=>Ok(crate::document_editor::context(&crate::plugin_authorization::read(&root.join("workspace.json")).unwrap(),session)),
                "seed"=>{
                    crate::deployment::deliveries(&root,"lumo.deploy",session).unwrap();
                    let db=crate::client_storage::open(&root).unwrap();
                    db.execute("INSERT INTO deployment_jobs(plugin,id,session,command,hash,server,environment,action,request,status,output,created,finished,exit_code) VALUES('lumo.deploy','qa-job',?1,'qa-command','hash','qa-server','qa-env','inspect','{}','succeeded','QA_DEPLOY_LOG',?2,?2,0)",rusqlite::params![session,crate::deployment::now()]).map(|_|json!({"id":"qa-job"})).map_err(|e|e.to_string())
                },
                _=>Err("Unknown fixture action".into())
            };
            let response=match result{Ok(v)=>json!({"id":r["id"],"result":v}),Err(e)=>json!({"id":r["id"],"error":e})};
            println!("DELIVERIES_QA {response}");std::io::stdout().flush().unwrap();
        }
    }
}
