//! The client owns one SQLite database. Plugins receive scoped collections,
//! never a database path, SQL access, or another plugin's namespace.
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
pub(crate) static MIGRATION_BACKUPS: std::sync::Mutex<()> = std::sync::Mutex::new(());
fn err(e: impl std::fmt::Display) -> String { format!("客户端存储：{e}") }
fn now() -> i64 { crate::host_store::now() as i64 }
pub fn path(root: &Path) -> PathBuf { root.join("host-runtime/host.sqlite") }
pub fn valid_plugin(plugin: &str) -> Result<(), String> {
    if plugin.is_empty() || plugin.len()>160 || [".",".."].contains(&plugin) || !plugin.bytes().all(|b|b.is_ascii_alphanumeric()||b".-".contains(&b)) { return Err("插件标识无效".into()); }
    Ok(())
}
pub fn open(root: &Path) -> Result<Connection, String> {
    std::fs::create_dir_all(root.join("host-runtime")).map_err(err)?;
    let db=Connection::open(path(root)).map_err(err)?;
    db.busy_timeout(std::time::Duration::from_secs(10)).map_err(err)?;
    // Concurrent first readers can race while switching a fresh database to WAL.
    // SQLite may bypass its busy handler for that lock upgrade. Retry only this
    // idempotent initialization; never replay application writes or migrations.
    let deadline=std::time::Instant::now()+std::time::Duration::from_secs(10);
    loop {
        match configure(&db) {
            Ok(())=>break,
            Err(rusqlite::Error::SqliteFailure(error,_))
                if std::time::Instant::now()<deadline && matches!(error.code,rusqlite::ErrorCode::DatabaseBusy|rusqlite::ErrorCode::DatabaseLocked)=>
                    std::thread::sleep(std::time::Duration::from_millis(10)),
            Err(error)=>return Err(err(error)),
        }
    }
    #[cfg(unix)] {use std::os::unix::fs::PermissionsExt;std::fs::set_permissions(path(root),std::fs::Permissions::from_mode(0o600)).map_err(err)?;}
    Ok(db)
}
fn configure(db:&Connection)->rusqlite::Result<()> {
    let mode:String=db.query_row("PRAGMA journal_mode",[],|r|r.get(0))?;
    if mode!="wal" { db.execute_batch("PRAGMA journal_mode=WAL;")?; }
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS client_migrations(namespace TEXT PRIMARY KEY,source TEXT NOT NULL,backup TEXT NOT NULL,rows INTEGER NOT NULL,at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS plugin_records(plugin TEXT NOT NULL,collection TEXT NOT NULL,key_hash TEXT NOT NULL,key_name TEXT,value TEXT NOT NULL,bytes INTEGER NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(plugin,collection,key_hash));
      CREATE INDEX IF NOT EXISTS plugin_records_metadata ON plugin_records(plugin,collection,key_hash,key_name,bytes,updated);
      CREATE TABLE IF NOT EXISTS plugin_project_grants(plugin TEXT PRIMARY KEY,value TEXT NOT NULL);")
}
fn identifier(s:&str)->Result<String,String>{if !s.is_empty()&&s.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'_'){Ok(format!("\"{s}\""))}else{Err("存储表标识无效".into())}}
/// Copy an immutable online backup in one destination transaction. A failed
/// copy never publishes its migration marker; the original database is retained.
pub fn migrate(root:&Path,db:&mut Connection,namespace:&str,source:&Path,tables:&[(&str,&str)],tenant:Option<&str>)->Result<(),String>{
    let done:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM client_migrations WHERE namespace=?1)",[namespace],|r|r.get(0)).map_err(err)?;
    if done || !source.is_file() {return Ok(());}
    let _backup = MIGRATION_BACKUPS.lock().map_err(|_| "存储迁移忙碌")?;
    let dir=root.join("storage-backups");std::fs::create_dir_all(&dir).map_err(err)?;
    #[cfg(unix)] {use std::os::unix::fs::PermissionsExt;std::fs::set_permissions(&dir,std::fs::Permissions::from_mode(0o700)).map_err(err)?;}
    let backup=dir.join(format!("{}-{}.sqlite",namespace.chars().map(|c|if c.is_ascii_alphanumeric(){c}else{'-'}).collect::<String>(),uuid::Uuid::new_v4()));
    let old=Connection::open_with_flags(source,rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
    old.busy_timeout(std::time::Duration::from_secs(10)).map_err(err)?;
    old.backup("main",&backup,rusqlite::backup::NO_PROGRESS).map_err(err)?;
    #[cfg(unix)] {use std::os::unix::fs::PermissionsExt;std::fs::set_permissions(&backup,std::fs::Permissions::from_mode(0o600)).map_err(err)?;}
    // Attach a read-only snapshot, so new source WAL writes cannot produce a partial import.
    let mut uri=reqwest::Url::from_file_path(std::fs::canonicalize(&backup).map_err(err)?).map_err(|_|"备份路径无效")?;
    uri.set_query(Some("mode=ro"));
    db.execute("ATTACH DATABASE ?1 AS legacy_import",[uri.as_str()]).map_err(err)?;
    let result=(||{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(err)?;
        if tx.query_row("SELECT EXISTS(SELECT 1 FROM client_migrations WHERE namespace=?1)",[namespace],|r|r.get::<_,bool>(0)).map_err(err)? {return Ok(());}
        let mut rows=0;
        for (old,new) in tables {
            let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM legacy_import.sqlite_master WHERE name=?1 AND type='table')",[old],|r|r.get(0)).map_err(err)?;
            if !exists {continue;}
            let cols={let mut q=tx.prepare(&format!("PRAGMA legacy_import.table_info({})",identifier(old)?)).map_err(err)?;let r=q.query_map([],|r|r.get::<_,String>(1)).map_err(err)?;r.collect::<Result<Vec<_>,_>>().map_err(err)?};
            let colsql=cols.iter().map(|s|identifier(s)).collect::<Result<Vec<_>,_>>()?.join(",");
            let count:i64=tx.query_row(&format!("SELECT COUNT(*) FROM legacy_import.{}",identifier(old)?),[],|r|r.get(0)).map_err(err)?;
            if let Some(plugin)=tenant {
                tx.execute(&format!("INSERT INTO main.{}(plugin,{colsql}) SELECT ?1,{colsql} FROM legacy_import.{}",identifier(new)?,identifier(old)?),[plugin]).map_err(err)?;
            }else{
                tx.execute(&format!("INSERT INTO main.{}({colsql}) SELECT {colsql} FROM legacy_import.{}",identifier(new)?,identifier(old)?),[]).map_err(err)?;
            }
            if tx.changes() as i64 != count {return Err("迁移行数不一致，原数据库已保留".into());}
            rows+=count;
        }
        tx.execute("INSERT INTO client_migrations VALUES(?1,?2,?3,?4,?5)",params![namespace,source.to_string_lossy(),backup.to_string_lossy(),rows,now()]).map_err(err)?;
        tx.commit().map_err(err)
    })();
    let detached=db.execute_batch("DETACH DATABASE legacy_import;").map_err(err);
    result?;detached
}
fn keyhash(key:&str)->String{format!("{:x}",Sha256::digest(key.as_bytes()))}
fn collection(args:&Value)->Result<&str,String>{let c=args["collection"].as_str().unwrap_or("default");if c.is_empty()||c.len()>80||!c.bytes().all(|b|b.is_ascii_alphanumeric()||b".-_".contains(&b))||c.starts_with('_'){return Err("集合名称无效".into());}Ok(c)}
fn key(args:&Value)->Result<&str,String>{args["key"].as_str().filter(|s|!s.is_empty()&&s.len()<=500&&!s.chars().any(char::is_control)).ok_or_else(||"存储键须为 1–500 字节的有效文本".into())}
fn migrate_kv(root:&Path,plugin:&str,db:&mut Connection)->Result<(),String>{
    let namespace=format!("plugin-kv:{plugin}");
    if db.query_row("SELECT EXISTS(SELECT 1 FROM client_migrations WHERE namespace=?1)",[&namespace],|r|r.get::<_,bool>(0)).map_err(err)?{return Ok(());}
    let dir=root.join("plugins").join(plugin).join("data");
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(err)?;
    if tx.query_row("SELECT EXISTS(SELECT 1 FROM client_migrations WHERE namespace=?1)",[&namespace],|r|r.get::<_,bool>(0)).map_err(err)?{return Ok(());}
    let mut rows=0;
    if dir.exists(){
      for e in std::fs::read_dir(&dir).map_err(err)? {
        let e=e.map_err(err)?;if !e.file_type().map_err(err)?.is_file(){continue;}
        let p=e.path();let name=p.file_stem().and_then(|x|x.to_str()).unwrap_or("");
        if p.extension().is_some_and(|x|x=="json")&&name.len()==64&&name.bytes().all(|b|b.is_ascii_hexdigit()){
            let raw=std::fs::read_to_string(&p).map_err(err)?;let _:Value=serde_json::from_str(&raw).map_err(|e|format!("旧插件数据 {} 无法读取：{e}；原文件未修改",p.display()))?;
            tx.execute("INSERT INTO plugin_records VALUES(?1,'default',?2,NULL,?3,?4,?5)",params![plugin,name,raw,raw.len() as i64,now()]).map_err(err)?;rows+=1;
        }
      }
      let grants=dir.join("project-grants.json");
      if grants.is_file(){let raw=std::fs::read_to_string(&grants).map_err(err)?;let _:Vec<String>=serde_json::from_str(&raw).map_err(err)?;tx.execute("INSERT INTO plugin_project_grants VALUES(?1,?2)",params![plugin,raw]).map_err(err)?;rows+=1;}
    }
    tx.execute("INSERT INTO client_migrations VALUES(?1,?2,?2,?3,?4)",params![namespace,dir.to_string_lossy(),rows,now()]).map_err(err)?;
    tx.commit().map_err(err)
}
/// Generic capability: bounded JSON records, scoped by host-authenticated plugin ID.
pub fn records(root:&Path,plugin:&str,action:&str,args:&Value)->Result<Value,String>{
    records_checked(root,plugin,action,args,|_| Ok(()))
}

pub(crate) fn records_checked(
    root: &Path, plugin: &str, action: &str, args: &Value,
    before_commit: impl FnOnce(&Connection) -> Result<(),String>,
) -> Result<Value,String> {
    valid_plugin(plugin)?;let mut db=open(root)?;migrate_kv(root,plugin,&mut db)?;
    let c=collection(args)?;
    if action=="get"{let raw:Option<String>=db.query_row("SELECT value FROM plugin_records WHERE plugin=?1 AND collection=?2 AND key_hash=?3",params![plugin,c,keyhash(key(args)?)],|r|r.get(0)).optional().map_err(err)?;return raw.map(|s|serde_json::from_str(&s).map_err(err)).unwrap_or(Ok(Value::Null));}
    if action=="stats"{let (count,bytes):(i64,i64)=db.query_row("SELECT COUNT(*),COALESCE(SUM(bytes),0) FROM plugin_records WHERE plugin=?1",[plugin],|r|Ok((r.get(0)?,r.get(1)?))).map_err(err)?;return Ok(json!({"records":count,"bytes":bytes,"quota":8*1024*1024}));}
    if action=="list" {
      let read=db.transaction().map_err(err)?;
      let prefix=args["prefix"].as_str().unwrap_or("");let limit=args["limit"].as_i64().unwrap_or(50).clamp(1,100);let offset=args["offset"].as_i64().unwrap_or(0).max(0);
      let predicate="plugin=?1 AND collection=?2 AND (?3='' OR substr(key_name,1,length(?3))=?3)";
      let total:i64=read.query_row(&format!("SELECT COUNT(*) FROM plugin_records WHERE {predicate}"),params![plugin,c,prefix],|r|r.get(0)).map_err(err)?;
      let value=if args["includeValues"]==true{"value"}else{"NULL"};
      let mut q=read.prepare(&format!("SELECT key_name,key_hash,{value},bytes,updated FROM plugin_records WHERE {predicate} ORDER BY key_hash LIMIT ?4 OFFSET ?5")).map_err(err)?;
      let rows=q.query_map(params![plugin,c,prefix,limit,offset],|r|Ok((r.get::<_,Option<String>>(0)?,r.get::<_,String>(1)?,r.get::<_,Option<String>>(2)?,r.get::<_,i64>(3)?,r.get::<_,i64>(4)?))).map_err(err)?;
      let mut items=Vec::new();for row in rows{let (k,id,v,b,t)=row.map_err(err)?;let mut item=json!({"key":k,"recordId":id,"bytes":b,"updatedAt":t});if let Some(v)=v{item["value"]=serde_json::from_str(&v).map_err(err)?;}items.push(item);}
      return Ok(json!({"items":items,"total":total}));
    }
    let operations=if action=="batch"{args["operations"].as_array().filter(|xs|!xs.is_empty()&&xs.len()<=100).map(Vec::as_slice).ok_or("批量操作需要 1–100 项")?}else{std::slice::from_ref(args)};
    let mut changes=Vec::with_capacity(operations.len());
    for op in operations {
      let c=collection(op)?;let k=key(op)?;let h=keyhash(k);
      let value=match if action=="batch"{op["type"].as_str().unwrap_or("")}else{action} {
        "set"=>{let value=op.get("value").unwrap_or(&Value::Null).to_string();if value.len()>1024*1024{return Err("单项存储不能超过 1 MB".into());}Some(value)}
        "delete"=>None,
        _=>return Err("不支持的存储操作".into())
      };
      changes.push((c,k,h,value));
    }
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(err)?;
    {
      let mut set=tx.prepare("INSERT INTO plugin_records VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(plugin,collection,key_hash) DO UPDATE SET key_name=excluded.key_name,value=excluded.value,bytes=excluded.bytes,updated=excluded.updated").map_err(err)?;
      let mut delete=tx.prepare("DELETE FROM plugin_records WHERE plugin=?1 AND collection=?2 AND key_hash=?3").map_err(err)?;
      for ((c,k,h,value),op) in changes.into_iter().zip(operations) {
        if let Some(expected)=op.get("expectedValue") {
          let raw:Option<String>=tx.query_row("SELECT value FROM plugin_records WHERE plugin=?1 AND collection=?2 AND key_hash=?3",params![plugin,c,h],|r|r.get(0)).optional().map_err(err)?;
          let current:Value=raw.map(|s|serde_json::from_str(&s).map_err(err)).transpose()?.unwrap_or(Value::Null);
          if &current!=expected {return Err("记录已更新，请重新读取并合并".into());}
        }
        if let Some(value)=value{set.execute(params![plugin,c,h,k,value,value.len() as i64,now()]).map_err(err)?;}
        else{delete.execute(params![plugin,c,h]).map_err(err)?;}
      }
    }
    let bytes:i64=tx.query_row("SELECT COALESCE(SUM(bytes),0) FROM plugin_records WHERE plugin=?1",[plugin],|r|r.get(0)).map_err(err)?;
    if bytes>8*1024*1024{return Err("插件存储总量不能超过 8 MB".into());}
    before_commit(&tx)?;
    tx.commit().map_err(err)?;Ok(json!({"ok":true}))
}
pub fn project_grants(root:&Path,plugin:&str,value:Option<&Value>)->Result<Vec<String>,String>{
    valid_plugin(plugin)?;let mut db=open(root)?;migrate_kv(root,plugin,&mut db)?;
    if let Some(v)=value{let _:Vec<String>=serde_json::from_value(v.clone()).map_err(err)?;db.execute("INSERT INTO plugin_project_grants VALUES(?1,?2) ON CONFLICT(plugin) DO UPDATE SET value=excluded.value",params![plugin,v.to_string()]).map_err(err)?;}
    let raw:Option<String>=db.query_row("SELECT value FROM plugin_project_grants WHERE plugin=?1",[plugin],|r|r.get(0)).optional().map_err(err)?;raw.map(|s|serde_json::from_str(&s).map_err(err)).unwrap_or(Ok(vec![]))
}

/// Run before any agent worker starts. Each legacy domain has its own atomic,
/// durable receipt; subsequent launches do not reimport old data.
#[cfg(feature = "desktop")]
pub fn initialize(root:&Path)->Result<(),String>{
    drop(open(root)?);
    drop(crate::design::db(root)?);
    drop(crate::knowledge::open(&crate::knowledge::database(root))?);
    drop(crate::memory::MemoryStore::open(root)?);
    drop(crate::plugin_tool_runtime::db(root)?);
    let plugins=root.join("plugins");
    if plugins.is_dir(){for entry in std::fs::read_dir(plugins).map_err(err)?{
        let entry=entry.map_err(err)?;if !entry.file_type().map_err(err)?.is_dir(){continue;}
        let id=entry.file_name().to_string_lossy().to_string();if valid_plugin(&id).is_err(){continue;}
        records(root,&id,"stats",&json!({}))?;
        if id=="lumo.requirements"||entry.path().join("data/requirements.sqlite").is_file(){drop(crate::requirements::database(root,&id)?);}
    }}
    Ok(())
}

#[cfg(test)]
#[path = "client_storage_checks.rs"]
mod storage_checks;
#[cfg(test)]
mod tests {
 use super::*;
 #[test]
 fn conditional_records_reject_racing_workflow_writes_and_roll_back_the_batch() {
  let f=root();let p=f.path();let plugin="lumo.workflow-studio";
  let original=json!({"id":"flow","name":"first"});
  let key=json!({"collection":"workflows","key":"flow"});
  records(p,plugin,"set",&json!({"collection":"workflows","key":"flow","value":original,"expectedValue":null})).unwrap();
  assert!(records(p,plugin,"set",&json!({"collection":"workflows","key":"flow","value":{},"expectedValue":null})).is_err());
  let next=json!({"id":"flow","name":"second"});
  records(p,plugin,"set",&json!({"collection":"workflows","key":"flow","value":next,"expectedValue":original})).unwrap();
  assert!(records(p,plugin,"batch",&json!({"operations":[{"type":"set","key":"rollback","value":1},{"type":"delete","collection":"workflows","key":"flow","expectedValue":original}]})).is_err());
  assert_eq!(records(p,plugin,"get",&key).unwrap(),next);
  assert!(records(p,plugin,"get",&json!({"key":"rollback"})).unwrap().is_null());
  records(p,plugin,"delete",&json!({"collection":"workflows","key":"flow","expectedValue":next})).unwrap();
  assert!(records(p,plugin,"get",&key).unwrap().is_null());
 }
 struct Temp(std::path::PathBuf);
 impl Temp{fn path(&self)->&Path{&self.0}}
 impl Drop for Temp{fn drop(&mut self){let _=std::fs::remove_dir_all(&self.0);}}
 fn root()->Temp{let p=std::env::temp_dir().join(format!("lumo-central-storage-{}",uuid::Uuid::new_v4()));std::fs::create_dir_all(&p).unwrap();Temp(p)}
 #[test]
 fn concurrent_first_connections_preserve_all_records() {
     for _ in 0..8 {
         let root = root();
         let barrier = std::sync::Barrier::new(8);
         std::thread::scope(|scope| {
             let workers: Vec<_> = (0..8).map(|worker| {
                 let barrier = &barrier;
                 let path = root.path();
                 scope.spawn(move || {
                     barrier.wait();
                     records(path, "startup.plugin", "set", &json!({
                         "key": format!("worker-{worker}"), "value": worker
                     })).unwrap();
                 })
             }).collect();
             for worker in workers { worker.join().unwrap(); }
         });
         assert_eq!(records(root.path(), "startup.plugin", "stats", &json!({})).unwrap()["records"], 8);
     }
 }
 #[test]fn shared_database_scopes_collections_and_atomic_batches(){
  let r=root();let p=r.path();
  records(p,"a.plugin","set",&json!({"key":"same","value":{"owner":"a"}})).unwrap();
  records(p,"b.plugin","set",&json!({"key":"same","value":{"owner":"b"}})).unwrap();
  records(p,"a.plugin","set",&json!({"collection":"drafts","key":"same","value":"draft"})).unwrap();
  assert_eq!(records(p,"a.plugin","get",&json!({"key":"same"})).unwrap()["owner"],"a");
  assert_eq!(records(p,"b.plugin","get",&json!({"key":"same"})).unwrap()["owner"],"b");
  assert_eq!(records(p,"a.plugin","get",&json!({"collection":"drafts","key":"same"})).unwrap(),"draft");
  assert!(records(p,"a.plugin","batch",&json!({"operations":[{"type":"set","key":"rollback","value":1},{"type":"delete","key":""}]})).is_err());
  assert!(records(p,"a.plugin","get",&json!({"key":"rollback"})).unwrap().is_null());
  let list=records(p,"a.plugin","list",&json!({"prefix":"sa","includeValues":true,"limit":1})).unwrap();assert_eq!(list["total"],1);assert_eq!(list["items"][0]["value"]["owner"],"a");
  records(p,"a.plugin","batch",&json!({"operations":[{"type":"set","key":"new","value":2},{"type":"delete","key":"same"}]})).unwrap();assert!(records(p,"a.plugin","get",&json!({"key":"same"})).unwrap().is_null());
  assert!(records(p,"../escape","get",&json!({"key":"same"})).is_err());
  assert_eq!(records(p,"a.plugin","stats",&json!({})).unwrap()["records"],2);
 }
 #[test]fn legacy_json_migration_is_once_only_and_invalid_json_rolls_back(){
  let r=root();let p=r.path();let d=p.join("plugins/legacy.plugin/data");std::fs::create_dir_all(&d).unwrap();
  let a=d.join(format!("{}.json",keyhash("preferences")));std::fs::write(&a,r#"{"theme":"dark"}"#).unwrap();
  let b=d.join(format!("{}.json",keyhash("broken")));std::fs::write(&b,"broken").unwrap();
  assert!(records(p,"legacy.plugin","get",&json!({"key":"preferences"})).is_err());
  let db=open(p).unwrap();assert_eq!(db.query_row("SELECT COUNT(*) FROM plugin_records",[],|r|r.get::<_,i64>(0)).unwrap(),0);
  std::fs::write(&b,"null").unwrap();assert_eq!(records(p,"legacy.plugin","get",&json!({"key":"preferences"})).unwrap()["theme"],"dark");
  records(p,"legacy.plugin","delete",&json!({"key":"preferences"})).unwrap();assert!(records(p,"legacy.plugin","get",&json!({"key":"preferences"})).unwrap().is_null());assert_eq!(std::fs::read_to_string(a).unwrap(),r#"{"theme":"dark"}"#);
 }
 #[test]fn sqlite_snapshot_copies_uncheckpointed_wal_and_retains_source(){
  let r=root();let p=r.path();let old=p.join("legacy.sqlite");let db=Connection::open(&old).unwrap();db.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE original(id INTEGER PRIMARY KEY,value TEXT);INSERT INTO original VALUES(1,'中文😀');").unwrap();
  let mut main=open(p).unwrap();main.execute_batch("CREATE TABLE migrated(id INTEGER PRIMARY KEY,value TEXT)").unwrap();
  migrate(p,&mut main,"test-v1",&old,&[("original","migrated")],None).unwrap();
  assert_eq!(main.query_row("SELECT value FROM migrated",[],|r|r.get::<_,String>(0)).unwrap(),"中文😀");
  let backup:String=main.query_row("SELECT backup FROM client_migrations WHERE namespace='test-v1'",[],|r|r.get(0)).unwrap();assert!(Path::new(&backup).is_file());assert!(old.is_file());
  main.execute("DELETE FROM migrated",[]).unwrap();migrate(p,&mut main,"test-v1",&old,&[("original","migrated")],None).unwrap();assert_eq!(main.query_row("SELECT COUNT(*) FROM migrated",[],|r|r.get::<_,i64>(0)).unwrap(),0);
 }
 #[test]fn failed_sqlite_migration_is_atomic_and_retryable(){
  let r=root();let p=r.path();let old=p.join("legacy.sqlite");Connection::open(&old).unwrap().execute_batch("CREATE TABLE first(id INTEGER PRIMARY KEY);INSERT INTO first VALUES(1);CREATE TABLE second(id INTEGER PRIMARY KEY);INSERT INTO second VALUES(2);").unwrap();let mut main=open(p).unwrap();main.execute_batch("CREATE TABLE dest_first(id INTEGER PRIMARY KEY);").unwrap();
  assert!(migrate(p,&mut main,"rollback",&old,&[("first","dest_first"),("second","dest_second")],None).is_err());assert_eq!(main.query_row("SELECT COUNT(*) FROM dest_first",[],|r|r.get::<_,i64>(0)).unwrap(),0);assert_eq!(main.query_row("SELECT COUNT(*) FROM client_migrations",[],|r|r.get::<_,i64>(0)).unwrap(),0);
  main.execute_batch("CREATE TABLE dest_second(id INTEGER PRIMARY KEY)").unwrap();migrate(p,&mut main,"rollback",&old,&[("first","dest_first"),("second","dest_second")],None).unwrap();
 }
 #[cfg(feature = "desktop")]
 #[test]fn plugin_domains_share_the_existing_client_database(){
  let r=root();let p=r.path();let host=crate::host_store::HostStore::open(&p.join("host-runtime")).unwrap();initialize(p).unwrap();
  records(p,"lumo.agentplay","set",&json!({"key":"preferences","value":{"replay":true}})).unwrap();
  crate::requirements::execute(p,"lumo.requirements","create",&json!({"title":"统一存储","commandId":"new"}),"session-a",json!({"name":"我"})).unwrap();
  let db=open(p).unwrap();assert_eq!(host.identity(),path(p));assert_eq!(db.query_row("SELECT COUNT(*) FROM requirement_documents",[],|r|r.get::<_,i64>(0)).unwrap(),1);
  for table in ["host_commands","design_projects","knowledge_chunks","memory_facts","plugin_records","plugin_jobs","requirement_documents"] {assert!(db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name=?1)",[table],|r|r.get::<_,bool>(0)).unwrap(),"missing {table}");}
  assert!(!p.join("design.sqlite").exists());assert!(!p.join("knowledge/index.sqlite").exists());assert!(!p.join("plugins/lumo.requirements/data/requirements.sqlite").exists());
 }
}
