use super::*;
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};
struct Fixture {
    root: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("lumo-deploy-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let manifest: Value = serde_json::from_str(include_str!(
            "../../../../../plugins/deploy/lumo.plugin.json"
        ))
        .unwrap();
        std::fs::write(
            root.join("workspace.json"),
            json!({
                "version": 1,
                "plugins": [{
                    "id": "lumo.deploy",
                    "enabled": true,
                    "serverBackendEnabled": true,
                    "manifest": manifest
                }],
                "workspaces": [{"id": "project", "path": root}],
                "sessions": [
                    {"id": "a", "workspaceId": "project", "directory": root, "messages": []},
                    {"id": "b", "directory": root, "messages": []}
                ],
                "agents": [],
                "profiles": [],
                "roles": [],
                "resources": []
            })
            .to_string(),
        )
        .unwrap();
        Self { root }
    }
    fn exec(&self, action: &str, args: Value, session: &str, agent: bool) -> Result<Value, String> {
        execute(&self.root, "lumo.deploy", action, &args, session, agent)
    }
    fn server(&self, name: &str) -> Value {
        self.exec("server_save",json!({"name":name,"host":"127.0.0.1","port":22379,"username":"bubu","os":"posix","auth":"password","password":"fixture-password","fingerprint":format!("SHA256:{}","A".repeat(43))}),"",false).unwrap()
    }
    fn env(&self, s: &Value) -> Value {
        self.exec("environment_save",json!({"name":"生产集群","kind":"cluster","stage":"production","members":[{"serverId":s["id"],"role":"control-plane"}]}),"",false).unwrap()
    }
    fn wait(&self, id: &str) -> Value {
        let start = Instant::now();
        loop {
            let j = self.exec("job", json!({"id":id}), "a", true).unwrap();
            if !["queued", "running", "cancelling"]
                .iter()
                .any(|s| j["status"] == *s)
            {
                return j;
            }
            assert!(
                start.elapsed() < Duration::from_secs(30),
                "job did not finish"
            );
            std::thread::sleep(Duration::from_millis(60));
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
#[test]
fn global_configs_are_private_and_session_bindings_are_isolated() {
    let f = Fixture::new();
    let server = f.server("节点一");
    let env = f.env(&server);
    let catalog = f.exec("catalog", json!({}), "b", true).unwrap();
    assert_eq!(catalog["servers"][0]["id"], server["id"]);
    assert!(!catalog.to_string().contains("fixture-password"));
    assert!(catalog["servers"][0]["password"].is_null());
    assert!(f
        .exec("bind", json!({"environmentId":env["id"]}), "a", true)
        .is_err());
    f.exec("bind", json!({"environmentId":env["id"]}), "a", false)
        .unwrap();
    assert_eq!(
        f.exec("context", json!({}), "a", true).unwrap()["environment"]["id"],
        env["id"]
    );
    assert!(f.exec("context", json!({}), "b", true).unwrap()["environment"].is_null());
    assert!(f
        .exec(
            "exec",
            json!({"serverId":server["id"],"commandId":"unauthorized","script":"echo forbidden"}),
            "b",
            true
        )
        .is_err());
    assert!(f
        .exec("server_delete", json!({"id":server["id"]}), "", false)
        .is_err());
    let reopened = execute(&f.root, "lumo.deploy", "catalog", &json!({}), "", false).unwrap();
    assert_eq!(reopened, catalog);
    let mut updated = server.clone();
    updated["name"] = json!("重命名");
    f.exec("server_save", updated, "", false).unwrap();
    assert!(crate::credentials::read(
        &f.root,
        &store::credential_id("lumo.deploy", server["id"].as_str().unwrap())
    )
    .unwrap()
    .unwrap()
    .contains("fixture-password"));
    f.exec("environment_delete", json!({"id":env["id"]}), "", false)
        .unwrap();
    assert!(f.exec("context", json!({}), "a", true).unwrap()["environment"].is_null());
    f.exec("server_delete", json!({"id":server["id"]}), "", false)
        .unwrap();
    assert!(crate::credentials::read(
        &f.root,
        &store::credential_id("lumo.deploy", server["id"].as_str().unwrap())
    )
    .unwrap()
    .is_none());
}
#[test]
fn cluster_cannot_add_unselected_servers_or_duplicate_nodes() {
    let f = Fixture::new();
    let a = f.server("一");
    let b = f.server("二");
    let env = f.env(&a);
    f.exec("bind", json!({"environmentId":env["id"]}), "a", false)
        .unwrap();
    assert!(f
        .exec(
            "cluster",
            json!({"members":[{"serverId":b["id"],"role":"worker"}]}),
            "a",
            true
        )
        .is_err());
    assert!(f.exec("cluster",json!({"members":[{"serverId":a["id"],"role":"worker"},{"serverId":a["id"],"role":"control-plane"}]}),"a",true).is_err());
    let saved = f
        .exec(
            "cluster",
            json!({"members":[{"serverId":a["id"],"role":"control-plane"}]}),
            "a",
            true,
        )
        .unwrap();
    assert_eq!(saved["kind"], "cluster");
    assert!(f
        .exec("bind", json!({"environmentId":env["id"]}), "missing", false)
        .is_err());
}
#[test]
fn restart_marks_pending_work_interrupted_without_replay() {
    let f = Fixture::new();
    let db = store::database(&f.root, "lumo.deploy").unwrap();
    db.execute("INSERT INTO deployment_jobs(plugin,id,session,status,created) VALUES('lumo.deploy','pending','a','running',1)",[]).unwrap();
    recover(&f.root).unwrap();
    let status: String = db
        .query_row(
            "SELECT status FROM deployment_jobs WHERE id='pending'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(status, "interrupted");
}
#[test]
fn manifest_and_platform_commands_use_host_bound_tools() {
    let f = Fixture::new();
    #[cfg(feature = "desktop")]
    {
        let data = crate::plugin_tools::snapshot(&f.root).unwrap();
        crate::plugin_tools::validate(&data["plugins"][0]["manifest"]).unwrap();
        let tools = crate::plugin_tools::tools(&data, "a");
        assert_eq!(
            tools
                .iter()
                .filter(|t| t["name"].as_str().unwrap_or("").starts_with("lumo_deploy_"))
                .count(),
            10
        );
    }
    assert!(transport::service_script(
        &json!({"os":"posix"}),
        &json!({"manager":"systemd","operation":"restart","name":"nginx; rm /"})
    )
    .is_err());
    assert!(transport::service_script(
        &json!({"os":"windows"}),
        &json!({"manager":"windows","operation":"restart","name":"W3SVC"})
    )
    .unwrap()
    .contains("Restart-Service"));
    assert!(
        transport::command(&json!({"os":"windows"}), "Write-Output 'ok'", "job")
            .starts_with("powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ")
    );
    assert!(
        transport::command(&json!({"os":"posix"}), "printf \"'quoted'\"", "job").contains("setsid")
    );
    assert!(f.exec("transfer",json!({"serverId":"missing","commandId":"bad","direction":"download","remotePath":"/file","filename":"../escape"}),"a",true).is_err());
}
#[test]
#[ignore = "requires isolated local OpenSSH fixture; see plugins/deploy/tests/README.md"]
fn real_ssh_execution_transfers_cancellation_and_host_pinning() {
    let f = Fixture::new();
    let private =
        std::fs::read_to_string(std::env::var("LUMO_DEPLOY_TEST_KEY").expect("fixture key"))
            .unwrap();
    let port = std::env::var("LUMO_DEPLOY_TEST_PORT")
        .unwrap_or("22379".into())
        .parse::<u16>()
        .unwrap();
    let username = std::env::var("USER").unwrap();
    let fingerprint = f
        .exec(
            "fingerprint",
            json!({"host":"127.0.0.1","port":port}),
            "",
            false,
        )
        .unwrap()["fingerprint"]
        .clone();
    let server=f.exec("server_save",json!({"name":"本地隔离 SSH","host":"127.0.0.1","port":port,"username":username,"os":"posix","auth":"key","privateKey":private,"fingerprint":fingerprint}),"",false).unwrap();
    let sid = server["id"].clone();
    let env = f.env(&server);
    f.exec("bind", json!({"environmentId":env["id"]}), "a", false)
        .unwrap();
    let inspected=f.exec("inspect",json!({"serverId":sid,"commandId":"inspect"}),"a",true).unwrap();
    let inspected=f.wait(inspected["id"].as_str().unwrap());assert_eq!(inspected["status"],"succeeded","{inspected}");assert!(inspected["output"].as_str().unwrap().contains("=== SYSTEM ==="));
    let request = json!({"serverId":sid,"commandId":"echo","script":"printf 'lumo-ssh-ok'; printf 'stderr-ok' >&2"});
    let first = f.exec("exec", request.clone(), "a", true).unwrap();
    let jobid = first["id"].as_str().unwrap();
    let done = f.wait(jobid);
    assert_eq!(done["status"], "succeeded", "{done}");
    assert!(done["output"].as_str().unwrap().contains("lumo-ssh-ok"));
    assert!(done["output"].as_str().unwrap().contains("stderr-ok"));
    assert_eq!(
        f.exec("exec", request, "a", true).unwrap()["id"],
        first["id"]
    );
    assert!(f
        .exec(
            "exec",
            json!({"serverId":sid,"commandId":"echo","script":"false"}),
            "a",
            true
        )
        .is_err());
    assert!(f.exec("job", json!({"id":jobid}), "b", true).is_err());
    let failed = f
        .exec(
            "exec",
            json!({"serverId":sid,"commandId":"nonzero","script":"echo failed >&2; exit 7"}),
            "a",
            true,
        )
        .unwrap();
    let done = f.wait(failed["id"].as_str().unwrap());
    assert_eq!(done["status"], "failed");
    assert_eq!(done["exitCode"], 7);
    let binary = vec![0u8, 1, 2, 3, 255];
    std::fs::write(f.root.join("release.bin"), &binary).unwrap();
    let remote = f.root.join("remote.bin").to_string_lossy().to_string();
    let upload=f.exec("transfer",json!({"serverId":sid,"commandId":"upload","direction":"upload","localPath":"release.bin","remotePath":remote}),"a",true).unwrap();
    let done = f.wait(upload["id"].as_str().unwrap());
    assert_eq!(done["status"], "succeeded", "{done}");
    assert_eq!(std::fs::read(&remote).unwrap(), binary);
    let download=f.exec("transfer",json!({"serverId":sid,"commandId":"download","direction":"download","filename":"download.bin","remotePath":remote}),"a",true).unwrap();
    let done = f.wait(download["id"].as_str().unwrap());
    assert_eq!(done["status"], "succeeded", "{done}");
    assert_eq!(
        std::fs::read(f.root.join(format!(
            ".lumo/sessions/a/artifacts/{}/download.bin",
            download["id"].as_str().unwrap()
        )))
        .unwrap(),
        binary
    );
    let slow=f.exec("exec",json!({"serverId":sid,"commandId":"cancel","script":"echo started; sleep 20; echo should-not-finish"}),"a",true).unwrap();
    std::thread::sleep(Duration::from_millis(500));
    f.exec("cancel", json!({"id":slow["id"]}), "a", true)
        .unwrap();
    let done = f.wait(slow["id"].as_str().unwrap());
    assert_eq!(done["status"], "cancelled", "{done}");
    assert!(!done["output"]
        .as_str()
        .unwrap()
        .contains("should-not-finish"));
    let timeout = f
        .exec(
            "exec",
            json!({"serverId":sid,"commandId":"timeout","script":"sleep 20","timeoutSeconds":5}),
            "a",
            true,
        )
        .unwrap();
    assert_eq!(
        f.wait(timeout["id"].as_str().unwrap())["status"],
        "timed_out"
    );
    let output=f.exec("exec",json!({"serverId":sid,"commandId":"large-output","script":"head -c 600000 /dev/zero | tr '\\0' x"}),"a",true).unwrap();
    let output=f.wait(output["id"].as_str().unwrap());assert_eq!(output["status"],"succeeded");assert!(output["output"].as_str().unwrap().contains("512 KiB"));
    let slow=f.exec("exec",json!({"serverId":sid,"commandId":"revoke","script":"echo running; sleep 20"}),"a",true).unwrap();
    std::thread::sleep(Duration::from_millis(250));f.exec("bind",json!({"environmentId":""}),"a",false).unwrap();
    let stopped=f.wait(slow["id"].as_str().unwrap());assert_eq!(stopped["status"],"failed");assert!(stopped["detail"].as_str().unwrap().contains("授权已撤销"));
    f.exec("bind",json!({"environmentId":env["id"]}),"a",false).unwrap();
    let mut changed = server;
    changed["fingerprint"] = json!(format!("SHA256:{}", "A".repeat(43)));
    f.exec("server_save", changed, "", false).unwrap();
    let bad = f
        .exec(
            "inspect",
            json!({"serverId":sid,"commandId":"pin"}),
            "a",
            true,
        )
        .unwrap();
    let done = f.wait(bad["id"].as_str().unwrap());
    assert_eq!(done["status"], "failed");
    assert!(done["detail"].as_str().unwrap().contains("指纹"));
}

#[cfg(feature = "desktop")]
#[tokio::test]
async fn mcp_transport_exposes_deploy_tools_and_rechecks_session_and_permission(){
 let f=Fixture::new();let server=f.server("MCP 节点");let env=f.env(&server);
 let call=|name:&str,args:Value|json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}});
 let listed=crate::plugin_tools::rpc(&f.root,"a",&json!({"jsonrpc":"2.0","id":0,"method":"tools/list"})).await.unwrap();
 assert!(listed["result"]["tools"].as_array().unwrap().iter().any(|t|t["name"]=="lumo_deploy_deploy_exec"));
 let denied=crate::plugin_tools::rpc(&f.root,"b",&call("lumo_deploy_deploy_exec",json!({"serverId":server["id"],"commandId":"deny","script":"echo no"}))).await.unwrap();assert_eq!(denied["result"]["isError"],true);
 f.exec("bind",json!({"environmentId":env["id"]}),"a",false).unwrap();
 let result=crate::plugin_tools::rpc(&f.root,"a",&call("lumo_deploy_deploy_context",json!({}))).await.unwrap();assert!(result["result"]["isError"].is_null());let context:Value=serde_json::from_str(result["result"]["content"][0]["text"].as_str().unwrap()).unwrap();assert_eq!(context["environment"]["id"],env["id"]);
 let file=f.root.join("workspace.json");let mut state:Value=serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();state["plugins"][0]["enabled"]=json!(false);std::fs::write(&file,state.to_string()).unwrap();let denied=crate::plugin_tools::rpc(&f.root,"a",&call("lumo_deploy_deploy_context",json!({}))).await.unwrap();assert_eq!(denied["result"]["isError"],true);
}
