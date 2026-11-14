//! Custom requirement groups share the client's transactional database.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn list(db: &Connection, plugin: &str) -> Result<Value, String> {
    let mut groups: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    let mut stmt = db.prepare("SELECT name FROM requirement_groups WHERE plugin=?1").map_err(err)?;
    for row in stmt.query_map([plugin], |r| r.get::<_, String>(0)).map_err(err)? { groups.entry(row.map_err(err)?).or_default(); }
    let mut stmt = db.prepare("SELECT doc FROM requirement_documents WHERE plugin=?1 ORDER BY id").map_err(err)?;
    for row in stmt.query_map([plugin], |r| r.get::<_, String>(0)).map_err(err)? {
        let doc: Value = serde_json::from_str(&row.map_err(err)?).map_err(err)?;
        for tag in doc["tags"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            groups.entry(tag.into()).or_default().push(json!({"id":doc["id"],"revision":doc["revision"],"archived":doc["archived"]}));
        }
    }
    Ok(json!({"groups":groups.into_iter().map(|(name,members)|json!({"version":crate::host_store::fingerprint(&json!([name,members])),"name":name,"documentIds":members.iter().filter_map(|m|m["id"].as_str()).collect::<Vec<_>>(),"count":members.iter().filter(|m|m["archived"]!=true).count()})).collect::<Vec<_>>()}))
}

pub(super) fn change(tx: &Connection, plugin: &str, args: &Value, session: &str, actor: &Value) -> Result<Value, String> {
    let op = text(args, "operation", 20)?;
    let name = text(args, "name", 80)?.trim();
    if name.is_empty() || name.contains([',','，']) { return Err("分组名称不能为空或包含逗号".into()); }
    let all = list(tx, plugin)?;
    let existing = all["groups"].as_array().unwrap().iter().find(|g|g["name"]==name);
    if op == "create" {
        if existing.is_some() { return Err("同名分组已存在".into()); }
        tx.execute("INSERT INTO requirement_groups(plugin,name) VALUES(?1,?2)",params![plugin,name]).map_err(err)?;
        return list(tx,plugin);
    }
    let existing = existing.ok_or("分组已移除，请刷新后重试")?;
    if existing["version"] != args["expectedVersion"] { return Err("分组或需求已更新，请刷新分组后重试，未覆盖已有修改".into()); }
    let new_name = if ["rename","update"].contains(&op) {
        let n=text(args,"newName",80)?.trim();
        if n.is_empty() || n.contains([',','，']) { return Err("分组名称不能为空或包含逗号".into()); }
        if n!=name && all["groups"].as_array().unwrap().iter().any(|g|g["name"]==n) { return Err("同名分组已存在".into()); }
        n
    }else{name};
    if !["rename","delete","members","update"].contains(&op) { return Err("不支持的分组操作".into()); }
    let selected: BTreeSet<String> = if ["members","update"].contains(&op) {
        args["documentIds"].as_array().ok_or("请选择需求")?.iter().map(|v|v.as_str().map(str::to_owned).ok_or_else(||"需求 ID 无效".to_string())).collect::<Result<_,_>>()?
    }else{BTreeSet::new()};
    let mut stmt=tx.prepare("SELECT doc FROM requirement_documents WHERE plugin=?1 ORDER BY id").map_err(err)?;
    let raw=stmt.query_map([plugin],|r|r.get::<_,String>(0)).map_err(err)?.collect::<Result<Vec<_>,_>>().map_err(err)?;
    let mut found=BTreeSet::new();
    for raw in raw {
        let mut doc:Value=serde_json::from_str(&raw).map_err(err)?;
        let id=doc["id"].as_str().unwrap().to_string();found.insert(id.clone());
        let mut tags:Vec<String>=doc["tags"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect();
        let before=tags.clone();
        if ["members","update"].contains(&op) { tags.retain(|t|t!=name);if selected.contains(&id){tags.push(new_name.into());} }
        else { for t in &mut tags { if t==name {*t=new_name.into();} } if op=="delete" {tags.retain(|t|t!=name);} }
        if tags==before {continue;}
        doc["tags"]=json!(tags);doc["revision"]=json!(doc["revision"].as_i64().unwrap_or(0)+1);doc["updatedAt"]=json!(now());
        event(&mut doc,"edited","更新需求分组",actor,session,json!({"group":name,"operation":op}));
        tx.execute("UPDATE requirement_documents SET doc=?3,updated=?4 WHERE plugin=?1 AND id=?2",params![plugin,id,doc.to_string(),now()]).map_err(err)?;
    }
    if !selected.is_subset(&found) {return Err("部分需求已移除，请刷新后重试".into());}
    tx.execute("DELETE FROM requirement_groups WHERE plugin=?1 AND name=?2",params![plugin,name]).map_err(err)?;
    if op!="delete" {tx.execute("INSERT OR IGNORE INTO requirement_groups(plugin,name) VALUES(?1,?2)",params![plugin,new_name]).map_err(err)?;}
    list(tx,plugin)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn durable_empty_groups_atomic_membership_rename_conflicts_and_delete() {
        let root=std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let run=|action:&str,args:Value|execute(&root,"lumo.requirements",action,&args,"",json!({"name":"产品经理"}));
        let created=run("group",json!({"operation":"create","name":"本月迭代","commandId":"c"})).unwrap();
        assert_eq!(created,run("group",json!({"operation":"create","name":"本月迭代","commandId":"c"})).unwrap());
        assert_eq!(created["groups"][0]["count"],0);
        let d=run("create",json!({"title":"验收需求","commandId":"d","tags":["保留标签"]})).unwrap();
        let version=created["groups"][0]["version"].clone();
        let updated=run("group",json!({"operation":"update","name":"本月迭代","newName":"交付分组","documentIds":[d["id"]],"expectedVersion":version,"commandId":"u"})).unwrap();
        let doc=run("get",json!({"id":d["id"]})).unwrap();assert_eq!(doc["tags"],json!(["保留标签","交付分组"]));assert_eq!(doc["revision"],2);assert_eq!(doc["documentRevision"],1);
        assert!(run("group",json!({"operation":"delete","name":"交付分组","expectedVersion":version,"commandId":"stale"})).is_err());
        let g=updated["groups"].as_array().unwrap().iter().find(|g|g["name"]=="交付分组").unwrap();
        assert!(run("group",json!({"operation":"update","name":"交付分组","newName":"错误分组","expectedVersion":g["version"],"documentIds":["missing"],"commandId":"bad"})).is_err());
        assert_eq!(run("get",json!({"id":d["id"]})).unwrap()["tags"],doc["tags"]);
        run("group",json!({"operation":"delete","name":"交付分组","expectedVersion":g["version"],"commandId":"delete"})).unwrap();
        assert_eq!(run("get",json!({"id":d["id"]})).unwrap()["tags"],json!(["保留标签"]));
        assert_eq!(execute(&root,"other.plugin","groups",&json!({}),"",Value::Null).unwrap()["groups"],json!([]));
        std::fs::remove_dir_all(root).unwrap();
    }
}
