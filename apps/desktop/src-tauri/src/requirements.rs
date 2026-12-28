//! Transactional requirement documents shared by the plugin UI and agent tools.
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::path::Path;
#[path = "requirements_groups.rs"]
mod groups;
#[path = "requirements_markdown.rs"]
mod markdown;

pub const READ_ACTIONS: &[&str] = &["list", "get", "bound", "targets", "groups"];
pub fn permission(action: &str) -> &'static str {
    if READ_ACTIONS.contains(&action) { "requirements.read" } else { "requirements.write" }
}
fn err(e: impl std::fmt::Display) -> String { e.to_string() }
fn now() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as i64 }
fn text<'a>(v: &'a Value, key: &str, max: usize) -> Result<&'a str,String> {
    v[key].as_str().filter(|s| !s.trim().is_empty() && s.chars().count() <= max).ok_or_else(||format!("{key} 不能为空或超过 {max} 字"))
}
pub(crate) fn database(root:&Path,plugin:&str)->Result<Connection,String>{
    crate::client_storage::valid_plugin(plugin)?;
    let mut db=crate::client_storage::open(root)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS requirement_groups(plugin TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(plugin,name));").map_err(err)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS requirement_documents(plugin TEXT NOT NULL,id TEXT NOT NULL,doc TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(plugin,id)); CREATE TABLE IF NOT EXISTS requirement_bindings(plugin TEXT NOT NULL,session TEXT NOT NULL,requirement TEXT NOT NULL,PRIMARY KEY(plugin,session)); CREATE TABLE IF NOT EXISTS requirement_commands(plugin TEXT NOT NULL,owner TEXT,id TEXT,hash TEXT,result TEXT,PRIMARY KEY(plugin,owner,id));").map_err(err)?;
    crate::client_storage::migrate(root,&mut db,&format!("requirements-v1:{plugin}"),&root.join("plugins").join(plugin).join("data/requirements.sqlite"),&[("requirements","requirement_documents"),("bindings","requirement_bindings"),("commands","requirement_commands")],Some(plugin))?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS requirement_links(plugin TEXT NOT NULL,requirement TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('session','project')),target TEXT NOT NULL,PRIMARY KEY(plugin,requirement,kind,target)); CREATE INDEX IF NOT EXISTS requirement_links_target ON requirement_links(plugin,kind,target);").map_err(err)?;
    let namespace=format!("requirement-links-v1:{plugin}");
    const MIGRATED: &str = "SELECT EXISTS(SELECT 1 FROM client_migrations WHERE namespace=?1)";
    if db.query_row(MIGRATED, [&namespace], |row| row.get::<_, bool>(0)).map_err(err)? {
        return Ok(db);
    }
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(err)?;
    if !tx.query_row(MIGRATED, [&namespace], |row| row.get::<_, bool>(0)).map_err(err)? {
        let rows=tx.execute("INSERT OR IGNORE INTO requirement_links SELECT plugin,requirement,'session',session FROM requirement_bindings WHERE plugin=?1 AND session<>''",[plugin]).map_err(err)?;
        tx.execute("INSERT INTO client_migrations VALUES(?1,'requirement_bindings','',?2,?3)",params![namespace,rows as i64,now()]).map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(db)
}

fn load(db:&Connection,plugin:&str,id:&str)->Result<Value,String>{
    let s:Option<String>=db.query_row("SELECT doc FROM requirement_documents WHERE plugin=?1 AND id=?2",params![plugin,id],|r|r.get(0)).optional().map_err(err)?;
    let mut doc:Value=serde_json::from_str(&s.ok_or("需求不存在或已被移除")?).map_err(err)?;
    if doc.get("documentFormat").is_none() {
        if let Some(source) = markdown::legacy_source(&doc["document"]) {
            if let Ok(document) = markdown::document(&source) {
                if let Ok(plain_text) = document_text(&document) {
                    doc["document"] = document;
                    doc["plainText"] = json!(plain_text);
                    doc["documentFormat"] = json!("tiptap");
                    reanchor(&mut doc);
                }
            }
        }
    }
    doc["associations"]=associations(db,plugin,id)?;
    doc["workflow"]=crate::requirements_workflow::workflow(&doc);
    doc["mentions"]=mentions(&doc);
    Ok(doc)
}
fn mentions(doc:&Value)->Value{
 fn walk(node:&Value,out:&mut Vec<Value>,offset:&mut usize,context:&str){
 let mut paragraph=String::new();if ["paragraph","heading","codeBlock"].iter().any(|v|node["type"]==*v){let _=flatten(node,&mut paragraph,0);}let context=if paragraph.is_empty(){context}else{paragraph.as_str()};
 if node["type"]=="roleMention" {let label=node["attrs"]["label"].as_str().unwrap_or("角色");out.push(json!({"roleId":node["attrs"]["id"],"label":label,"source":"document","from":*offset,"context":context}));*offset+=1+label.encode_utf16().count();return;}
 if node["type"]=="text"{*offset+=node["text"].as_str().unwrap_or("").encode_utf16().count();}
 if node["type"]=="hardBreak"{*offset+=1;}
 for n in node["content"].as_array().into_iter().flatten(){walk(n,out,offset,context);}
 if ["paragraph","heading","codeBlock"].iter().any(|v|node["type"]==*v){*offset+=1;}
 }
 let mut out=Vec::new();walk(&doc["document"],&mut out,&mut 0,"");
 let re=regex::Regex::new(r"@\[([^\]]+)\]\(role:([^)]+)\)").unwrap();
 for c in doc["comments"].as_array().into_iter().flatten(){for m in re.captures_iter(c["body"].as_str().unwrap_or("")){out.push(json!({"roleId":&m[2],"label":&m[1],"source":"comment","commentId":c["id"],"anchor":c["anchor"],"context":c["body"]}));}}
 json!(out)
}
/// Expose only target labels, never conversation content or filesystem paths.
fn snapshot(root:&Path)->Value {
    crate::plugin_authorization::read(&root.join("workspace.json")).unwrap_or(json!({}))
}
fn targets(data:&Value)->Value {
    json!({"sessions":data["sessions"].as_array().into_iter().flatten().filter(|s|!s["archivedAt"].is_number()).map(|s|json!({"id":s["id"],"name":s["name"],"workspaceId":s["workspaceId"]})).collect::<Vec<_>>(),"projects":data["workspaces"].as_array().into_iter().flatten().filter(|p|p["hidden"]!=true).map(|p|json!({"id":p["id"],"name":p["name"]})).collect::<Vec<_>>()})
}
fn associations(db:&Connection,plugin:&str,id:&str)->Result<Value,String>{
    let mut stmt=db.prepare("SELECT kind,target FROM requirement_links WHERE plugin=?1 AND requirement=?2 ORDER BY kind,target").map_err(err)?;
    let rows=stmt.query_map(params![plugin,id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).map_err(err)?;
    let(mut sessions,mut projects)=(Vec::new(),Vec::new());
    for row in rows {let(kind,target)=row.map_err(err)?;if kind=="session"{sessions.push(target)}else{projects.push(target)}}
    Ok(json!({"sessionIds":sessions,"projectIds":projects}))
}
fn replace_links(db:&Connection,root:&Path,plugin:&str,id:&str,args:&Value,current:&str)->Result<(),String>{
    let previous=associations(db,plugin,id)?;
    let catalog=targets(&snapshot(root));
    for(key,kind,group)in [("sessionIds","session","sessions"),("projectIds","project","projects")] {
        let values=args[key].as_array().ok_or_else(||format!("{key} 必须是列表"))?;
        if values.len()>200{return Err("每类关联最多 200 项，请拆分需求".into());}
        let mut ids=std::collections::BTreeSet::new();
        for v in values {let target=v.as_str().filter(|v|!v.is_empty()&&v.chars().count()<=200).ok_or("关联目标 ID 无效")?;
            let exists=catalog[group].as_array().unwrap().iter().any(|t|t["id"]==target);
            let retained=previous[key].as_array().unwrap().contains(v);
            if !exists&&!retained{return Err("所选会话或项目已移除或归档，请刷新关联列表".into());}ids.insert(target.to_string());
        }
        if kind=="session" {
            for old in previous[key].as_array().unwrap(){if !ids.contains(old.as_str().unwrap_or("")){db.execute("DELETE FROM requirement_bindings WHERE plugin=?1 AND requirement=?2 AND session=?3",params![plugin,id,old.as_str()]).map_err(err)?;}}
        }
        db.execute("DELETE FROM requirement_links WHERE plugin=?1 AND requirement=?2 AND kind=?3",params![plugin,id,kind]).map_err(err)?;
        for target in ids {db.execute("INSERT INTO requirement_links VALUES(?1,?2,?3,?4)",params![plugin,id,kind,target]).map_err(err)?;
            if kind=="session" {if target==current {db.execute("INSERT INTO requirement_bindings VALUES(?1,?2,?3) ON CONFLICT(plugin,session) DO UPDATE SET requirement=excluded.requirement",params![plugin,target,id]).map_err(err)?;}else{db.execute("INSERT OR IGNORE INTO requirement_bindings VALUES(?1,?2,?3)",params![plugin,target,id]).map_err(err)?;}}
        }
    }Ok(())
}
fn flatten(node:&Value,out:&mut String,depth:usize)->Result<(),String>{
    if depth>32 {return Err("文档嵌套过深".into());}
    let kind=node["type"].as_str().ok_or("文档节点缺少 type")?;
    if !["doc","paragraph","heading","text","bulletList","orderedList","listItem","blockquote","codeBlock","hardBreak","horizontalRule","strike","bold","italic","media","image","roleMention","table","tableRow","tableCell","tableHeader","taskList","taskItem","callout","columns","column","toggleBlock"].contains(&kind){return Err(format!("暂不支持文档节点 {kind}"));}
    if kind=="text" {out.push_str(node["text"].as_str().ok_or("文本节点无效")?);}
    if kind=="roleMention" {out.push('@');out.push_str(node["attrs"]["label"].as_str().unwrap_or("角色"));}
    if kind=="media" && (node["attrs"]["src"].as_str().is_some_and(|s|!s.starts_with("https://")&&!s.starts_with("http://")) || node["attrs"]["assetId"].as_str().is_some_and(|s|s.len()!=64||!s.bytes().all(|b|b.is_ascii_hexdigit()))) {return Err("媒体引用无效".into());}
    if kind=="hardBreak" {out.push('\n');}
    if let Some(content)=node["content"].as_array(){for child in content {flatten(child,out,depth+1)?;}}
    if ["paragraph","heading","codeBlock"].contains(&kind){out.push('\n');}
    Ok(())
}
pub fn document_text(doc:&Value)->Result<String,String>{
    if doc["type"]!="doc"||!doc["content"].is_array()||doc.to_string().len()>800_000 {return Err("请提供不超过 800 KB 的 Tiptap JSON 文档".into());}
    let mut s=String::new();flatten(doc,&mut s,0)?;if s.encode_utf16().count()>100_000 {return Err("正文最多 100000 字符".into());}Ok(s)
}
fn plain_document(s:&str)->Value { json!({"type":"doc","content":s.split('\n').map(|line|if line.is_empty(){json!({"type":"paragraph"})}else{json!({"type":"paragraph","content":[{"type":"text","text":line}]})}).collect::<Vec<_>>()}) }
fn content(args:&Value)->Result<Value,String>{
    let document = if args["document"].is_object() {
        args["document"].clone()
    } else if let Some(source) = args["markdown"].as_str() {
        markdown::document(source)?
    } else {
        let source = args["text"].as_str().unwrap_or("");
        if markdown::looks_like_markdown(source) {
            markdown::document(source)?
        } else {
            plain_document(source)
        }
    };
    document_text(&document)?;
    Ok(document)
}
fn utf16_slice(s:&str,from:usize,to:usize)->Result<String,String>{let u=s.encode_utf16().collect::<Vec<_>>();if from>to||to>u.len(){return Err("评论选区已过期，请重新选择文字".into());}String::from_utf16(&u[from..to]).map_err(|_|"选区不能截断字符".into())}
fn anchor(doc:&Value,a:&Value)->Result<Value,String>{
    let s=doc["plainText"].as_str().unwrap_or("");let from=a["from"].as_u64().ok_or("选区缺少 from")? as usize;let to=a["to"].as_u64().ok_or("选区缺少 to")? as usize;
    let quote=utf16_slice(s,from,to)?;if quote.trim().is_empty()||quote!=a["quote"].as_str().unwrap_or(""){return Err("选中文字已变更，请重新选择后评论".into());}
    let u=s.encode_utf16().collect::<Vec<_>>();let prefix=String::from_utf16_lossy(&u[from.saturating_sub(24)..from]);let suffix=String::from_utf16_lossy(&u[to..(to+24).min(u.len())]);
    Ok(json!({"from":from,"to":to,"quote":quote,"prefix":prefix,"suffix":suffix,"documentRevision":doc["documentRevision"],"detached":false}))
}
fn reanchor(doc:&mut Value){
    let s=doc["plainText"].as_str().unwrap_or("").to_string();let rev=doc["documentRevision"].clone();
    for c in doc["comments"].as_array_mut().into_iter().flatten(){if !c["anchor"].is_object(){continue;}let a=&mut c["anchor"];let q=a["quote"].as_str().unwrap_or("");
        let matches=s.match_indices(q).filter(|(_,m)|!m.is_empty()).map(|(i,_)|i).collect::<Vec<_>>();
        let exact=matches.iter().copied().filter(|&i|s[..i].ends_with(a["prefix"].as_str().unwrap_or(""))&&s[i+q.len()..].starts_with(a["suffix"].as_str().unwrap_or(""))).collect::<Vec<_>>();
        let found=if matches.len()==1{matches.first().copied()}else if exact.len()==1{exact.first().copied()}else{None};
        if let Some(i)=found{let from=s[..i].encode_utf16().count();let len=q.encode_utf16().count();a["from"]=json!(from);a["to"]=json!(from+len);a["documentRevision"]=rev.clone();a["detached"]=json!(false);}else{a["detached"]=json!(true);}
    }
}
fn event(doc:&mut Value,kind:&str,body:&str,actor:&Value,session:&str,details:Value){
    doc["activity"].as_array_mut().unwrap().push(json!({"id":uuid::Uuid::new_v4().to_string(),"kind":kind,"body":body,"actor":actor,"sessionId":session,"at":now(),"details":details}));
}
fn summary(doc:&Value)->Value{json!({"id":doc["id"],"number":doc["number"],"title":doc["title"],"status":doc["status"],"priority":doc["priority"],"revision":doc["revision"],"updatedAt":doc["updatedAt"],"archived":doc["archived"],"commentCount":doc["comments"].as_array().map_or(0,|x|x.len()),"createdAt":doc["createdAt"],"tags":doc["tags"],"assigneeIds":doc["assigneeIds"],"plannedStart":doc["plannedStart"],"plannedEnd":doc["plannedEnd"],"workflow":crate::requirements_workflow::workflow(doc),"actualStart":doc["activity"].as_array().and_then(|a|a.iter().find(|a|a["kind"]=="status"&&a["details"]["to"]!="draft")).map(|a|a["at"].clone()),"actualEnd":if crate::requirements_workflow::workflow(doc)["states"].as_array().into_iter().flatten().any(|s|s["id"]==doc["status"]&&(s["terminal"].as_bool().unwrap_or(s["id"]=="done"))){doc["updatedAt"].clone()}else{Value::Null},"associations":doc["associations"],"excerpt":doc["plainText"].as_str().unwrap_or("").chars().take(130).collect::<String>()})}

pub(crate) fn deliveries(root:&Path,plugin:&str,session:&str,project:&str)->Result<Vec<Value>,String>{
    let db=database(root,plugin)?;
    let mut q=db.prepare("SELECT d.id,json_extract(d.doc,'$.number'),json_extract(d.doc,'$.title'),json_extract(d.doc,'$.status'),json_extract(d.doc,'$.revision'),json_extract(d.doc,'$.documentRevision'),d.updated,json_extract(d.doc,'$.createdAt'),EXISTS(SELECT 1 FROM requirement_links s WHERE s.plugin=d.plugin AND s.requirement=d.id AND s.kind='session' AND s.target=?2),EXISTS(SELECT 1 FROM requirement_bindings b WHERE b.plugin=d.plugin AND b.requirement=d.id AND b.session=?2),json_extract(d.doc,'$.activity[0].actor.role') FROM requirement_documents d WHERE d.plugin=?1 AND COALESCE(json_extract(d.doc,'$.archived'),0)=0 AND EXISTS(SELECT 1 FROM requirement_links l WHERE l.plugin=d.plugin AND l.requirement=d.id AND ((l.kind='session' AND l.target=?2) OR (l.kind='project' AND l.target=?3 AND ?3<>''))) ORDER BY d.updated DESC LIMIT 100").map_err(err)?;
    let rows=q.query_map(params![plugin,session,project],|r|Ok(json!({"kind":"requirement","id":r.get::<_,String>(0)?,"number":r.get::<_,Option<String>>(1)?,"title":r.get::<_,String>(2)?,"status":r.get::<_,String>(3)?,"revision":r.get::<_,i64>(4)?,"documentRevision":r.get::<_,i64>(5)?,"updatedAt":r.get::<_,i64>(6)?,"createdAt":r.get::<_,Option<i64>>(7)?,"association":if r.get::<_,bool>(8)?{"session"}else{"project"},"primary":r.get::<_,bool>(9)?,"createdByRoleId":r.get::<_,Option<String>>(10)?}))).map_err(err)?;
    rows.collect::<Result<Vec<_>,_>>().map_err(err)
}

pub fn execute(root:&Path,plugin:&str,action:&str,args:&Value,session:&str,actor:Value)->Result<Value,String>{
    let mut db=database(root,plugin)?;
    if action=="groups" {return groups::list(&db,plugin);}
    if action=="targets" {return Ok(targets(&snapshot(root)));}
    if action=="bound" {
        let data=snapshot(root);let workspace=data["sessions"].as_array().and_then(|ss|ss.iter().find(|s|s["id"]==session)).and_then(|s|s["workspaceId"].as_str()).unwrap_or("");
        let selected:Option<String>=db.query_row("SELECT requirement FROM requirement_bindings WHERE plugin=?1 AND session=?2",params![plugin,session],|r|r.get(0)).optional().map_err(err)?;
        let mut stmt=db.prepare("SELECT DISTINCT d.id,d.doc FROM requirement_documents d JOIN requirement_links l ON l.plugin=d.plugin AND l.requirement=d.id WHERE d.plugin=?1 AND ((l.kind='session' AND l.target=?2 AND ?2<>'') OR (l.kind='project' AND l.target=?3 AND ?3<>'')) ORDER BY d.updated DESC,d.id").map_err(err)?;
        let rows=stmt.query_map(params![plugin,session,workspace],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).map_err(err)?;
        let mut docs=Vec::new();for row in rows{let(id,raw)=row.map_err(err)?;let d:Value=serde_json::from_str(&raw).map_err(err)?;if d["archived"]!=true{docs.push((id,summary(&d)));}}
        let id=selected.filter(|id|docs.iter().any(|(i,_)|i==id)).or_else(||docs.first().map(|(id,_)|id.clone()));
        return Ok(json!({"requirement":id.map(|id|load(&db,plugin,&id)).transpose()?,"requirements":docs.into_iter().map(|(_,d)|d).collect::<Vec<_>>()}));
    }
    if action=="get" {return load(&db,plugin,text(args,"id",100)?);}
    if action=="list" {
        let mut stmt=db.prepare("SELECT doc FROM requirement_documents WHERE plugin=?1 ORDER BY updated DESC,id").map_err(err)?;
        let rows=stmt.query_map([plugin],|r|r.get::<_,String>(0)).map_err(err)?;
        let q=args["query"].as_str().unwrap_or("").to_lowercase();let status=args["status"].as_str().unwrap_or("");let archived=args["archived"].as_bool().unwrap_or(false);
        let mut facets=std::collections::BTreeMap::new();let mut all=Vec::new();for row in rows{let mut d:Value=serde_json::from_str(&row.map_err(err)?).map_err(err)?;d["associations"]=associations(&db,plugin,d["id"].as_str().unwrap_or(""))?;if d["archived"]==archived{for st in crate::requirements_workflow::workflow(&d)["states"].as_array().into_iter().flatten(){facets.insert(st["id"].as_str().unwrap_or("").to_string(),st["label"].clone());}}if d["archived"]==archived&&(status.is_empty()||d["status"]==status)&&(q.is_empty()||format!("{} {} {}",d["title"],d["plainText"],d["number"]).to_lowercase().contains(&q)){all.push(summary(&d));}}
        let total=all.len();let offset=args["offset"].as_u64().unwrap_or(0)as usize;let limit=(args["limit"].as_u64().unwrap_or(100)as usize).clamp(1,200);return Ok(json!({"items":all.into_iter().skip(offset).take(limit).collect::<Vec<_>>(),"total":total,"states":facets.into_iter().map(|(id,label)|json!({"id":id,"label":label})).collect::<Vec<_>>()}));
    }
    let command=text(args,"commandId",160)?;let owner=if session.is_empty(){"ui"}else{session};
    let hash=crate::host_store::fingerprint(&json!({"action":action,"args":args,"actor":actor}));
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(err)?;
    let prior:Option<(String,String)>=tx.query_row("SELECT hash,result FROM requirement_commands WHERE plugin=?1 AND owner=?2 AND id=?3",params![plugin,owner,command],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(err)?;
    if let Some((h,r))=prior {if h!=hash{return Err("commandId 已用于不同操作，请使用新的 ID".into());}return serde_json::from_str(&r).map_err(err);}
    if action=="group" {
        let result=groups::change(&tx,plugin,args,session,&actor)?;
        tx.execute("INSERT INTO requirement_commands VALUES(?1,?2,?3,?4,?5)",params![plugin,owner,command,hash,result.to_string()]).map_err(err)?;
        tx.commit().map_err(err)?;
        return Ok(result);
    }
    let mut doc=if action=="create"{
        let title=text(args,"title",160)?.trim();let document=content(args)?;let plaintext=document_text(&document)?;let number:i64=tx.query_row("SELECT COUNT(*)+1 FROM requirement_documents WHERE plugin=?1",[plugin],|r|r.get(0)).map_err(err)?;
        json!({"id":uuid::Uuid::new_v4().to_string(),"number":format!("REQ-{number:04}"),"title":title,"document":document,"documentFormat":"tiptap","plainText":plaintext,"status":"draft","priority":args["priority"].as_str().unwrap_or("normal"),"revision":1,"documentRevision":1,"createdAt":now(),"updatedAt":now(),"archived":false,"comments":[],"activity":[]})
    }else{load(&tx,plugin,text(args,"id",100)?)?};
    if action!="create"{
        let expected=args["expectedRevision"].as_i64().ok_or("请先读取需求，再传 expectedRevision 防止覆盖他人修改")?;
        if doc["revision"].as_i64()!=Some(expected){return Err(format!("需求已更新（当前 v{}）。请刷新并合并修改，未覆盖已有内容。",doc["revision"]));}
        if doc["archived"]==true && action!="archive"{return Err("需求已归档，请先恢复后修改".into());}
    }
    match action {
        "create"=>{crate::requirements_workflow::edit(&mut doc,args)?;event(&mut doc,"created","创建需求",&actor,session,Value::Null);}
        "edit"=>{
            crate::requirements_workflow::edit(&mut doc,args)?;
            if args["title"].is_string(){doc["title"]=json!(text(args,"title",160)?.trim());}
            if args["document"].is_object() || args["markdown"].is_string() || args["text"].is_string() {
                let document = content(args)?;
                doc["plainText"] = json!(document_text(&document)?);
                doc["document"] = document;
                doc["documentFormat"] = json!("tiptap");
                doc["documentRevision"] = json!(doc["documentRevision"].as_i64().unwrap_or(1) + 1);
                reanchor(&mut doc);
            }
            if let Some(p)=args["priority"].as_str(){if !["low","normal","high","urgent"].contains(&p){return Err("优先级无效".into());}doc["priority"]=json!(p);}
            event(&mut doc,"edited","更新需求文档",&actor,session,Value::Null);
        }
        "comment"=>{
            let body=text(args,"body",10000)?;let kind=args["kind"].as_str().unwrap_or("discussion");
            if !["discussion","development","testing","review","delivery"].contains(&kind){return Err("活动类型无效".into());}
            let parent=args["parentId"].as_str();if parent.is_some_and(|p|!doc["comments"].as_array().unwrap().iter().any(|c|c["id"]==p&&c["parentId"].is_null())){return Err("回复的评论不存在或不是主讨论".into());}
            let a=if args["anchor"].is_object(){if args["documentRevision"]!=doc["documentRevision"]{return Err("正文版本已变更，请刷新后重新划词评论".into());}anchor(&doc,&args["anchor"])?}else{Value::Null};
            let c=json!({"id":uuid::Uuid::new_v4().to_string(),"body":body,"kind":kind,"anchor":a,"parentId":parent,"resolved":false,"actor":actor,"sessionId":session,"runId":args["runId"],"artifact":args["artifact"],"at":now()});
            doc["comments"].as_array_mut().unwrap().push(c.clone());event(&mut doc,"commented",body,&actor,session,json!({"commentId":c["id"],"kind":kind,"runId":args["runId"],"artifact":args["artifact"]}));
        }
        "resolve"=>{let id=text(args,"commentId",100)?;let c=doc["comments"].as_array_mut().unwrap().iter_mut().find(|c|c["id"]==id&&c["parentId"].is_null()).ok_or("评论不存在")?;c["resolved"]=json!(args["resolved"].as_bool().ok_or("请指定 resolved")?);event(&mut doc,"resolved","更新讨论处理状态",&actor,session,json!({"commentId":id,"resolved":args["resolved"]}));}
        "status"=>{
            let status=text(args,"status",40)?;let old=doc["status"].as_str().unwrap_or("draft").to_string();
            let workflow=crate::requirements_workflow::workflow(&doc);
            let allowed=workflow["transitions"].as_array().unwrap().iter().filter(|e|e["from"]==old).filter_map(|e|e["to"].as_str()).collect::<Vec<_>>();
            if !allowed.contains(&status){return Err(format!("不能从 {old} 流转至 {status}，可选：{}",allowed.join(", ")));}
            let note=text(args,"note",10000)?;doc["status"]=json!(status);event(&mut doc,"status",note,&actor,session,json!({"from":old,"to":status}));
        }
        "bind"=>{
            let id=doc["id"].as_str().unwrap();
            if args["selectOnly"]==true {
                if session.is_empty(){return Err("请先选择会话".into());}
                let data=snapshot(root);let project=data["sessions"].as_array().and_then(|ss|ss.iter().find(|s|s["id"]==session)).and_then(|s|s["workspaceId"].as_str()).unwrap_or("");
                let linked=tx.query_row("SELECT EXISTS(SELECT 1 FROM requirement_links WHERE plugin=?1 AND requirement=?2 AND ((kind='session' AND target=?3) OR (kind='project' AND target=?4 AND ?4<>'')))",params![plugin,id,session,project],|r|r.get::<_,bool>(0)).map_err(err)?;
                if !linked{return Err("需求未关联此会话或所属项目".into());}
                tx.execute("INSERT INTO requirement_bindings VALUES(?1,?2,?3) ON CONFLICT(plugin,session) DO UPDATE SET requirement=excluded.requirement",params![plugin,session,id]).map_err(err)?;
                event(&mut doc,"bound","设置会话默认需求",&actor,session,Value::Null);
            }else if args.get("sessionIds").is_some()||args.get("projectIds").is_some(){
                replace_links(&tx,root,plugin,id,args,session)?;
                let links=associations(&tx,plugin,id)?;
                event(&mut doc,"bound","调整关联会话与项目",&actor,session,json!({"associations":links}));
            }else{
                if session.is_empty(){return Err("请先选择要关联的会话".into());}
                if args["unbind"]==true{
                    tx.execute("DELETE FROM requirement_bindings WHERE plugin=?1 AND session=?2 AND requirement=?3",params![plugin,session,id]).map_err(err)?;
                    tx.execute("DELETE FROM requirement_links WHERE plugin=?1 AND requirement=?2 AND kind='session' AND target=?3",params![plugin,id,session]).map_err(err)?;
                }else{
                    tx.execute("INSERT OR IGNORE INTO requirement_links VALUES(?1,?2,'session',?3)",params![plugin,id,session]).map_err(err)?;
                    tx.execute("INSERT INTO requirement_bindings VALUES(?1,?2,?3) ON CONFLICT(plugin,session) DO UPDATE SET requirement=excluded.requirement",params![plugin,session,id]).map_err(err)?;
                }
                event(&mut doc,"bound",if args["unbind"]==true{"解除会话关联"}else{"关联当前会话"},&actor,session,Value::Null);
            }
        }
        "archive"=>{doc["archived"]=json!(args["archived"].as_bool().ok_or("请指定 archived")?);event(&mut doc,"archived",if args["archived"]==true{"归档需求"}else{"恢复需求"},&actor,session,Value::Null);}
        _=>return Err("不支持的需求操作".into())
    }
    if !["low","normal","high","urgent"].contains(&doc["priority"].as_str().unwrap_or("")){return Err("优先级无效".into());}
    if action!="create"{doc["revision"]=json!(doc["revision"].as_i64().unwrap()+1);}
    doc["updatedAt"]=json!(now());
    if doc["comments"].as_array().unwrap().len()>5000||doc["activity"].as_array().unwrap().len()>10000||doc.to_string().len()>8*1024*1024{return Err("单条需求已达到存储上限，请拆分需求".into());}
    let id=doc["id"].as_str().unwrap().to_string();
    if action=="create" {
        if args.get("sessionIds").is_some()||args.get("projectIds").is_some(){replace_links(&tx,root,plugin,&id,args,session)?;}else if !session.is_empty(){
            tx.execute("INSERT OR IGNORE INTO requirement_links VALUES(?1,?2,'session',?3)",params![plugin,id,session]).map_err(err)?;
            tx.execute("INSERT INTO requirement_bindings VALUES(?1,?2,?3) ON CONFLICT(plugin,session) DO UPDATE SET requirement=excluded.requirement",params![plugin,session,id]).map_err(err)?;
        }
    }
    doc.as_object_mut().unwrap().remove("associations");
    doc["mentions"]=mentions(&doc);
    tx.execute("INSERT INTO requirement_documents VALUES(?1,?2,?3,?4) ON CONFLICT(plugin,id) DO UPDATE SET doc=excluded.doc,updated=excluded.updated",params![plugin,id,doc.to_string(),now()]).map_err(err)?;
    doc["associations"]=associations(&tx,plugin,&id)?;
    tx.execute("INSERT INTO requirement_commands VALUES(?1,?2,?3,?4,?5)",params![plugin,owner,command,hash,doc.to_string()]).map_err(err)?;
    tx.commit().map_err(err)?;Ok(doc)
}

#[cfg(test)]
mod tests{
 use super::*;
 fn setup()->std::path::PathBuf{let p=std::env::temp_dir().join(format!("lumo-requirements-{}",uuid::Uuid::new_v4()));std::fs::create_dir_all(&p).unwrap();p}
 fn run(p:&Path,a:&str,args:Value)->Result<Value,String>{execute(p,"lumo.requirements",a,&args,"session-a",json!({"name":"产品经理","source":"agent"}))}
 #[test]
 fn agent_markdown_write_and_legacy_read_use_rich_document_nodes() {
   let root = setup();
   let source = "# 需求基线\n\n正文 **关键内容**。\n\n## 范围\n\n- [x] 完成第一项\n- [ ] 检查第二项\n\n| 项目 | 结果 |\n| --- | --- |\n| 验收 | 通过 |\n\n```js\nconst value = 42;\n```";
   let create = json!({"title":"需求基线","text":source,"commandId":"create"});
   let doc = run(&root, "create", create.clone()).unwrap();
   let nodes = doc["document"]["content"].as_array().unwrap();
   assert_eq!(nodes.iter().map(|node| node["type"].as_str().unwrap()).collect::<Vec<_>>(),
       ["heading", "paragraph", "heading", "taskList", "table", "codeBlock"]);
   assert_eq!(nodes[1]["content"][1]["marks"][0]["type"], "bold");
   assert_eq!(nodes[3]["content"][0]["attrs"]["checked"], true);
   assert_eq!(nodes[4]["content"][0]["content"][0]["type"], "tableHeader");
   assert_eq!(nodes[5]["attrs"]["language"], "js");
   assert_eq!(run(&root, "create", create).unwrap(), doc);
   let id = &doc["id"];
   let mut legacy = doc.clone();
   legacy.as_object_mut().unwrap().remove("documentFormat");
   legacy["document"] = plain_document(source);
   legacy["plainText"] = json!(document_text(&legacy["document"]).unwrap());
   let at = source.find("检查第二项").unwrap();
   let from = source[..at].encode_utf16().count();
   let quote = json!({"from":from,"to":from+5,"quote":"检查第二项","documentRevision":1});
   legacy["comments"] = json!([{"id":"legacy-comment","anchor":quote}]);
   let db = database(&root, "lumo.requirements").unwrap();
   db.execute("UPDATE requirement_documents SET doc=? WHERE id=?", params![legacy.to_string(), id.as_str()]).unwrap();
   let restored = run(&root, "get", json!({"id":id})).unwrap();
   assert_eq!(restored["document"], doc["document"]);
   assert_eq!(restored["revision"], 1);
   let anchor = &restored["comments"][0]["anchor"];
   assert_eq!(anchor["detached"], false);
   let plain = restored["plainText"].as_str().unwrap();
   assert_eq!(utf16_slice(plain, anchor["from"].as_u64().unwrap() as usize, anchor["to"].as_u64().unwrap() as usize).unwrap(), "检查第二项");
   let edited = run(&root, "edit", json!({"id":id,"expectedRevision":1,"commandId":"edit","markdown":"**修订** [参考](https://example.test)"})).unwrap();
   assert_eq!(edited["documentRevision"], 2);
   assert_eq!(edited["document"]["content"][0]["content"][0]["marks"][0]["type"], "bold");
   drop(db);
   std::fs::remove_dir_all(root).unwrap();
 }
 #[test]fn custom_workflow_roles_schedule_and_invalid_edit_rollback(){let p=setup();let mut flow=crate::requirements_workflow::default_workflow();flow["states"].as_array_mut().unwrap().push(json!({"id":"review","label":"需求评审"}));flow["transitions"].as_array_mut().unwrap().extend([json!({"from":"draft","to":"review"}),json!({"from":"review","to":"draft"})]);let d=run(&p,"create",json!({"title":"丰富文档","commandId":"create","document":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"请"},{"type":"roleMention","attrs":{"id":"product","label":"产品经理"}}]},{"type":"columns","content":[{"type":"column","content":[{"type":"paragraph","content":[{"type":"text","text":"左栏"}]}]},{"type":"column","content":[{"type":"paragraph"}]}]}]},"tags":["看板","看板"],"assigneeIds":["product"],"plannedStart":100,"plannedEnd":200,"workflow":flow})).unwrap();assert_eq!(d["tags"],json!(["看板"]));assert_eq!(d["mentions"][0]["roleId"],"product");let id=&d["id"];assert!(run(&p,"edit",json!({"id":id,"commandId":"bad","expectedRevision":1,"plannedEnd":50})).is_err());assert_eq!(run(&p,"get",json!({"id":id})).unwrap()["revision"],1);let c=run(&p,"comment",json!({"id":id,"commandId":"comment","expectedRevision":1,"body":"请 @[测试工程师](role:qa) 复核","kind":"review"})).unwrap();assert_eq!(c["mentions"][1]["roleId"],"qa");let r=run(&p,"status",json!({"id":id,"commandId":"review","expectedRevision":2,"status":"review","note":"资料齐全"})).unwrap();assert_eq!(r["status"],"review");assert!(run(&p,"status",json!({"id":id,"commandId":"skip","expectedRevision":3,"status":"done","note":"跳过"})).is_err());assert_eq!(run(&p,"status",json!({"id":id,"commandId":"back","expectedRevision":3,"status":"draft","note":"补充场景"})).unwrap()["status"],"draft");std::fs::remove_dir_all(p).unwrap();}
 #[test]fn lifecycle_comments_binding_and_durable_idempotency(){let p=setup();let d=run(&p,"create",json!({"title":"测试需求","text":"第一段\n😀必须支持登录","commandId":"create"})).unwrap();assert_eq!(d,run(&p,"create",json!({"title":"测试需求","text":"第一段\n😀必须支持登录","commandId":"create"})).unwrap());assert!(run(&p,"create",json!({"title":"不同","commandId":"create"})).is_err());let id=&d["id"];assert_eq!(run(&p,"bound",json!({})).unwrap()["requirement"]["id"],*id);let c=run(&p,"comment",json!({"id":id,"commandId":"comment","expectedRevision":1,"documentRevision":1,"body":"增加验收条件","anchor":{"from":6,"to":12,"quote":"必须支持登录"},"kind":"review"})).unwrap();assert_eq!(c["comments"][0]["anchor"]["quote"],"必须支持登录");assert!(run(&p,"edit",json!({"id":id,"commandId":"stale","expectedRevision":1,"text":"覆盖"})).is_err());let e=run(&p,"edit",json!({"id":id,"commandId":"edit","expectedRevision":2,"text":"新增\n第一段\n😀必须支持登录"})).unwrap();assert_eq!(e["comments"][0]["anchor"]["from"],9);let mut rev=3;for (i,status) in ["ready","developing","testing","done"].iter().enumerate(){let s=run(&p,"status",json!({"id":id,"commandId":format!("status-{i}"),"expectedRevision":rev,"status":status,"note":"实际验证通过"})).unwrap();rev+=1;assert_eq!(s["status"],*status);}assert_eq!(run(&p,"list",json!({"query":"登录"})).unwrap()["total"],1);assert!(run(&p,"status",json!({"id":id,"expectedRevision":rev,"commandId":"skip","status":"draft","note":"跳跃"})).is_err());std::fs::remove_dir_all(p).unwrap();}
 #[test]fn missing_or_ambiguous_quotes_detach_without_wrong_anchor(){let p=setup();let d=run(&p,"create",json!({"title":"评论测试","text":"一句话","commandId":"c"})).unwrap();let c=run(&p,"comment",json!({"id":d["id"],"commandId":"a","expectedRevision":1,"documentRevision":1,"body":"讨论","anchor":{"from":0,"to":3,"quote":"一句话"}})).unwrap();let e=run(&p,"edit",json!({"id":d["id"],"commandId":"e","expectedRevision":2,"text":"完全不同"})).unwrap();assert_eq!(e["comments"][0]["anchor"]["detached"],true);assert_eq!(e["comments"][0]["anchor"]["quote"],c["comments"][0]["anchor"]["quote"]);std::fs::remove_dir_all(p).unwrap();}
 #[test]fn isolation_and_archive_restore(){let p=setup();let d=run(&p,"create",json!({"title":"归档","commandId":"c"})).unwrap();assert!(execute(&p,"other.plugin","get",&json!({"id":d["id"]}),"",Value::Null).is_err());let a=run(&p,"archive",json!({"id":d["id"],"commandId":"a","expectedRevision":1,"archived":true})).unwrap();assert_eq!(run(&p,"list",json!({})).unwrap()["total"],0);assert!(run(&p,"edit",json!({"id":d["id"],"commandId":"e","expectedRevision":2,"title":"错误"})).is_err());assert_eq!(a["archived"],true);let r=run(&p,"archive",json!({"id":d["id"],"commandId":"r","expectedRevision":2,"archived":false})).unwrap();assert_eq!(r["archived"],false);std::fs::remove_dir_all(p).unwrap();}
 #[test]
 fn multiple_sessions_projects_and_atomic_reassignment() {
   let p=setup();
   std::fs::write(p.join("workspace.json"),json!({"sessions":[{"id":"session-a","name":"产品讨论","workspaceId":"p"},{"id":"b","name":"开发实现","workspaceId":"p"},{"id":"c","name":"项目会话","workspaceId":"p"},{"id":"gone","archivedAt":1}],"workspaces":[{"id":"p","name":"看板项目"}]}).to_string()).unwrap();
   let d=run(&p,"create",json!({"title":"管理台需求","commandId":"c","sessionIds":["session-a","b"],"projectIds":["p"]})).unwrap();
   assert_eq!(d["associations"]["sessionIds"],json!(["b","session-a"]));
   assert_eq!(execute(&p,"lumo.requirements","bound",&json!({}),"b",Value::Null).unwrap()["requirement"]["id"],d["id"]);
   assert_eq!(execute(&p,"lumo.requirements","bound",&json!({}),"c",Value::Null).unwrap()["requirement"]["id"],d["id"]);
   let other=run(&p,"create",json!({"title":"第二个需求","commandId":"other"})).unwrap();
   assert_eq!(run(&p,"bound",json!({})).unwrap()["requirements"].as_array().unwrap().len(),2);
   let args=json!({"id":d["id"],"commandId":"links","expectedRevision":1,"sessionIds":["session-a","b"],"projectIds":[]});
   let changed=execute(&p,"lumo.requirements","bind",&args,"b",Value::Null).unwrap();
   assert_eq!(execute(&p,"lumo.requirements","bind",&args,"b",Value::Null).unwrap(),changed);
   assert_eq!(run(&p,"bound",json!({})).unwrap()["requirement"]["id"],other["id"],"editing B must preserve A's selected requirement");
   assert!(run(&p,"bind",json!({"id":d["id"],"expectedRevision":2,"commandId":"bad","sessionIds":["b","unknown"],"projectIds":[]})).is_err());
   assert!(run(&p,"bind",json!({"id":d["id"],"expectedRevision":2,"commandId":"gone","sessionIds":["gone"],"projectIds":[]})).is_err());
   assert_eq!(run(&p,"get",json!({"id":d["id"]})).unwrap()["revision"],2);
   let removed=run(&p,"bind",json!({"id":d["id"],"expectedRevision":2,"commandId":"remove","sessionIds":[],"projectIds":[]})).unwrap();
   assert_eq!(removed["associations"],json!({"sessionIds":[],"projectIds":[]}));
   assert!(execute(&p,"lumo.requirements","bound",&json!({}),"b",Value::Null).unwrap()["requirement"].is_null());
   assert!(execute(&p,"lumo.requirements","bound",&json!({}),"c",Value::Null).unwrap()["requirement"].is_null());
   let targets=run(&p,"targets",json!({})).unwrap();assert_eq!(targets["sessions"].as_array().unwrap().len(),3);assert!(targets.to_string().find("messages").is_none());
   std::fs::remove_dir_all(p).unwrap();
 }
 #[test]
 fn legacy_links_migrate_once_and_creation_can_be_unassociated() {
   let p=setup();let d=run(&p,"create",json!({"title":"旧关联","commandId":"legacy"})).unwrap();
   {let db=database(&p,"lumo.requirements").unwrap();db.execute("DELETE FROM requirement_links",[]).unwrap();db.execute("DELETE FROM client_migrations WHERE namespace='requirement-links-v1:lumo.requirements'",[]).unwrap();}
   assert_eq!(run(&p,"get",json!({"id":d["id"]})).unwrap()["associations"]["sessionIds"],json!(["session-a"]));
   run(&p,"bind",json!({"id":d["id"],"expectedRevision":1,"commandId":"clear","sessionIds":[],"projectIds":[]})).unwrap();
   assert_eq!(run(&p,"get",json!({"id":d["id"]})).unwrap()["associations"]["sessionIds"],json!([]));
   let free=run(&p,"create",json!({"title":"独立需求","commandId":"free","sessionIds":[],"projectIds":[]})).unwrap();
   assert_eq!(free["associations"]["sessionIds"],json!([]));assert!(run(&p,"bound",json!({})).unwrap()["requirement"].is_null());
   std::fs::remove_dir_all(p).unwrap();
 }
 #[test]
 fn project_default_selection_preserves_inherited_links() {
   let p=setup();std::fs::write(p.join("workspace.json"),json!({"sessions":[{"id":"session-a","workspaceId":"p"},{"id":"b","workspaceId":"q"}],"workspaces":[{"id":"p","name":"项目"},{"id":"q","name":"其他"}]}).to_string()).unwrap();
   let d=run(&p,"create",json!({"title":"项目需求","commandId":"project","sessionIds":[],"projectIds":["p"]})).unwrap();
   let selected=run(&p,"bind",json!({"id":d["id"],"expectedRevision":1,"commandId":"select","selectOnly":true})).unwrap();
   assert_eq!(selected["associations"],json!({"sessionIds":[],"projectIds":["p"]}));
   assert!(execute(&p,"lumo.requirements","bind",&json!({"id":d["id"],"expectedRevision":2,"commandId":"foreign","selectOnly":true}),"b",Value::Null).is_err());
   let archived=run(&p,"archive",json!({"id":d["id"],"expectedRevision":2,"commandId":"archive","archived":true})).unwrap();assert_eq!(archived["revision"],3);
   assert!(run(&p,"bound",json!({})).unwrap()["requirement"].is_null());std::fs::remove_dir_all(p).unwrap();
 }
 #[cfg(feature = "desktop")]
 #[test]
 #[ignore = "interactive plugin QA; requires LUMO_REQUIREMENTS_QA_ROOT"]
 fn fixture_rpc() {
   use std::io::{BufRead,Write};
   let root=std::env::var("LUMO_REQUIREMENTS_QA_ROOT").expect("QA directory required");
   std::fs::create_dir_all(&root).unwrap();
   let runtime=tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
   println!("REQUIREMENTS_QA_READY");std::io::stdout().flush().unwrap();
   for line in std::io::stdin().lock().lines() {
     let r:Value=serde_json::from_str(&line.unwrap()).unwrap();
     let action=r["action"].as_str().unwrap();
     let result=if action=="rpc" {
       Ok(runtime.block_on(crate::plugin_tools::rpc(Path::new(&root),r["sessionId"].as_str().unwrap_or("a"),&r["args"])).unwrap_or(Value::Null))
     }else if action=="qa.key" {
       crate::storage::set_key(Path::new(&root),r["args"]["id"].as_str().unwrap(),r["args"]["key"].as_str().unwrap()).map(|_|json!({"ok":true}))
     }else if action.starts_with("editor.") {
       let data=snapshot(Path::new(&root));
       match action {"editor.context"=>Ok(crate::document_editor::context(&data,r["sessionId"].as_str().unwrap_or("a"))),"editor.assist"=>runtime.block_on(crate::document_editor::assist(Path::new(&root),&data,&r["args"])),"editor.asset"=>if r["args"]["action"]=="import" {runtime.block_on(crate::document_editor::import_asset(Path::new(&root),r["pluginId"].as_str().unwrap_or("lumo.requirements"),&r["args"]))}else{crate::document_editor::asset(Path::new(&root),r["pluginId"].as_str().unwrap_or("lumo.requirements"),&r["args"])},_=>Err("unknown editor action".into())}
     }else if action=="snapshot" {
       std::fs::write(Path::new(&root).join("workspace.json"),r["args"].to_string()).map(|_|json!({"ok":true})).map_err(err)
     }else if action=="backup" {
       let source=Path::new(r["args"]["source"].as_str().unwrap());
       let destination=Path::new(r["args"]["destination"].as_str().unwrap());
       std::fs::create_dir_all(destination.parent().unwrap()).unwrap();
       Connection::open_with_flags(source,rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err).and_then(|db|db.backup("main",destination,rusqlite::backup::NO_PROGRESS).map_err(err)).map(|_|json!({"ok":true}))
     }else if action=="initialize" {
       crate::client_storage::initialize(Path::new(&root)).map(|_|json!({"ok":true}))
     }else if action=="database" || action=="storage" {
       let args=&r["args"];
       crate::client_storage::records(Path::new(&root),r["pluginId"].as_str().unwrap_or("lumo.requirements"),if action=="storage"{if args["write"]==true{"set"}else{"get"}}else{args["action"].as_str().unwrap_or("get")},args)
     }else{
       execute(Path::new(&root),"lumo.requirements",action,&r["args"],r["sessionId"].as_str().unwrap_or("a"),json!({"source":r["source"].as_str().unwrap_or("user"),"name":"验收用户"}))
     };
     let response=match result{Ok(v)=>json!({"id":r["id"],"result":v}),Err(e)=>json!({"id":r["id"],"error":e})};
     println!("REQUIREMENTS_QA {response}");std::io::stdout().flush().unwrap();
   }
 }

}
