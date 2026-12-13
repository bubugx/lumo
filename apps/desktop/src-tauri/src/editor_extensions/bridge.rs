use super::*;
use axum::{
    extract::{DefaultBodyLimit, Path as HttpPath, State as HttpState},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};

fn authorized(editor: &Editor, token: &str, headers: &HeaderMap) -> bool {
    // This channel is for the Node extension host, never for a browser page.
    if token != editor.token || headers.contains_key("origin") || *editor.stop.borrow() {
        return false;
    }
    let mut rate = editor.rate.lock().unwrap();
    if rate.0.elapsed() >= Duration::from_secs(1) {
        *rate = (Instant::now(), 0);
    }
    rate.1 += 1;
    if rate.1 > 64 {
        editor.stop.send_replace(true);
        return false;
    }
    true
}

pub(super) async fn serve(editor: Arc<Editor>, listener: tokio::net::TcpListener) {
    let router = Router::new()
        .route("/{token}/next", get(next))
        .route("/{token}/reply", post(reply))
        .route("/{token}/state", post(report))
        .route("/{token}/reference", post(reference))
        .layer(DefaultBodyLimit::max(256 * 1024))
        .with_state(editor.clone());
    let mut stop = editor.stop.subscribe();
    let _ = axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            if !*stop.borrow() {
                let _ = stop.changed().await;
            }
        })
        .await;
}

async fn next(
    HttpState(editor): HttpState<Arc<Editor>>,
    HttpPath(token): HttpPath<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, StatusCode> {
    if !authorized(&editor, &token, &headers) {
        return Err(StatusCode::FORBIDDEN);
    }
    let mut receiver = editor
        .receiver
        .try_lock()
        .map_err(|_| StatusCode::CONFLICT)?;
    let mut stop = editor.stop.subscribe();
    tokio::select! {
        command = receiver.recv() => Ok(Json(command.unwrap_or(Value::Null))),
        _ = tokio::time::sleep(Duration::from_secs(20)) => Ok(Json(Value::Null)),
        _ = stop.changed() => Err(StatusCode::GONE),
    }
}

async fn reply(
    HttpState(editor): HttpState<Arc<Editor>>,
    HttpPath(token): HttpPath<String>,
    headers: HeaderMap,
    Json(value): Json<Value>,
) -> Result<Json<Value>, StatusCode> {
    if !authorized(&editor, &token, &headers) {
        return Err(StatusCode::FORBIDDEN);
    }
    let id = value["id"].as_u64().ok_or(StatusCode::BAD_REQUEST)?;
    if let Some(reply) = editor.pending.lock().unwrap().remove(&id) {
        let _ = reply.send(if let Some(error) = value["error"].as_str() {
            Err(error.to_string())
        } else {
            Ok(value["result"].clone())
        });
    }
    Ok(Json(json!({"ok":true})))
}

async fn report(
    HttpState(editor): HttpState<Arc<Editor>>,
    HttpPath(token): HttpPath<String>,
    headers: HeaderMap,
    Json(value): Json<Value>,
) -> Result<Json<Value>, StatusCode> {
    if !authorized(&editor, &token, &headers) {
        return Err(StatusCode::FORBIDDEN);
    }
    let pid = value["pid"]
        .as_u64()
        .filter(|pid| *pid > 0 && *pid <= u32::MAX as u64)
        .ok_or(StatusCode::BAD_REQUEST)?;
    let safe = |path: &str| relative_path(path).is_ok();
    let active = value["active"].as_str().filter(|path| safe(path));
    let dirty: Vec<_> = value["dirty"]
        .as_array()
        .into_iter()
        .flatten()
        .take(256)
        .filter_map(Value::as_str)
        .filter(|path| safe(path))
        .collect();
    let state = json!({"phase":"ready","pid":pid,"active":active,"dirty":dirty,"command":value["command"].as_u64(),"manager":value["manager"].as_bool().unwrap_or(false),"search":value["search"].as_bool().unwrap_or(false)});
    let mut status = editor.status.lock().unwrap();
    let recovered = status.last_seen.elapsed() > Duration::from_secs(20);
    status.last_seen = Instant::now();
    let changed = recovered || status.value != state;
    if changed {
        status.value = state.clone();
    }
    drop(status);
    editor.ready.send_replace(true);
    if changed {
        let mut event = state;
        event["id"] = json!(editor.id);
        let _ = editor.app.emit_to("main", "editor-extensions-state", event);
    }
    Ok(Json(json!({"ok":true})))
}

async fn reference(
    HttpState(editor): HttpState<Arc<Editor>>,
    HttpPath(token): HttpPath<String>,
    headers: HeaderMap,
    Json(value): Json<Value>,
) -> Result<Json<Value>, StatusCode> {
    if !authorized(&editor, &token, &headers) || !editor.attached.load(Ordering::Relaxed) {
        return Err(StatusCode::FORBIDDEN);
    }
    let path = value["path"]
        .as_str()
        .filter(|path| relative_path(path).is_ok())
        .ok_or(StatusCode::BAD_REQUEST)?;
    crate::storage::within(editor.root.to_str().ok_or(StatusCode::BAD_REQUEST)?, path)
        .map_err(|_| StatusCode::FORBIDDEN)?;
    let selection = value["selection"].as_str().unwrap_or("");
    if selection.len() > 64 * 1024 {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    editor
        .app
        .emit_to(
            "main",
            "editor-extensions-reference",
            json!({"id":editor.id,"path":path,"selection":selection}),
        )
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(json!({"ok":true})))
}

pub(super) async fn request(editor: &Editor, action: &str, args: Value) -> Result<Value, String> {
    if *editor.stop.borrow() {
        return Err("扩展编辑器已停止，请重新打开".into());
    }
    let id = editor.sequence.fetch_add(1, Ordering::Relaxed);
    let (sender, receiver) = tokio::sync::oneshot::channel();
    {
        let mut pending = editor.pending.lock().unwrap();
        if pending.len() >= 16 {
            return Err("扩展编辑器正在处理较多请求，请稍后重试".into());
        }
        pending.insert(id, sender);
    }
    let result = async {
        editor.sender.try_send(json!({"id":id,"action":action,"args":args})).map_err(|_| "扩展编辑器请求队列已满")?;
        let mut stop = editor.stop.subscribe();
        tokio::select! {
            result = tokio::time::timeout(Duration::from_secs(if action == "install" { 180 } else { 15 }), receiver) =>
                result.map_err(|_| "扩展未及时响应；可以重启扩展编辑器，文件预览仍可继续使用")?.map_err(|_| "扩展连接已关闭")?,
            _ = stop.changed() => Err("扩展编辑器已停止".into()),
        }
    }.await;
    editor.pending.lock().unwrap().remove(&id);
    let mut result = result?;
    if let Some(value) = result.as_object_mut() {
        value.insert("command".into(), json!(id));
    }
    Ok(result)
}

pub(super) fn relative_path(path: &str) -> Result<(), String> {
    if path.is_empty()
        || path.len() > 8192
        || path.contains('\0')
        || path.contains('\\')
        || path.contains(':')
        || Path::new(path).is_absolute()
        || Path::new(path)
            .components()
            .any(|part| !matches!(part, std::path::Component::Normal(_)))
    {
        Err("文件路径不在当前项目中".into())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bridge_rejects_parent_paths_and_browser_origins() {
        for path in [
            "../secret",
            "/secret",
            "C:/secret",
            "a/../../secret",
            "a\\secret",
            "",
            "a\0b",
        ] {
            assert!(relative_path(path).is_err(), "{path}");
        }
        assert!(relative_path("src/components/按钮.vue").is_ok());
    }
}
