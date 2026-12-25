use super::*;
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("lumo-knowledge-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
    fn library(&self) -> String {
        let path = self.0.join("library");
        fs::create_dir_all(&path).unwrap();
        path.to_string_lossy().into()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn source(kind: &str, paths: Vec<String>, text: &str) -> Source {
    Source {
        kind: kind.into(),
        paths,
        text: text.into(),
        url: String::new(),
        max_pages: 20,
    }
}
#[tokio::test]
async fn knowledge_import_does_not_overwrite_an_edit_made_while_fetching_a_website() {
    use std::sync::Arc;
    let f=Fixture::new();let library=f.library();
    let original=save(&f.0,&library,None,"Notes",vec![source("text",vec![],"original")],None).await.unwrap();
    let started=Arc::new(tokio::sync::Notify::new());let release=Arc::new(tokio::sync::Notify::new());
    let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();let address=listener.local_addr().unwrap();
    let ready=started.clone();let proceed=release.clone();
    let router=axum::Router::new().route("/",axum::routing::get(move || {
        let ready=ready.clone();let proceed=proceed.clone();
        async move {ready.notify_one();proceed.notified().await;axum::response::Html("<html><body>imported text</body></html>")}
    }));
    let server=tokio::spawn(async move {axum::serve(listener,router).await.unwrap()});
    let mut website=source("website",vec![],"");website.url=format!("http://{address}/");website.max_pages=1;
    let importing=save(&f.0,&library,Some(&original.path),"Import",vec![website],None);
    let edit=async {started.notified().await;fs::write(&original.path,"another editor's saved content").unwrap();release.notify_one();};
    let (result,())=tokio::time::timeout(Duration::from_secs(10),async {tokio::join!(importing,edit)}).await.unwrap();
    assert!(result.err().unwrap().contains("已更新"));
    assert_eq!(fs::read_to_string(&original.path).unwrap(),"another editor's saved content");
    server.abort();
}
#[tokio::test]
async fn new_knowledge_uses_selected_project_and_edits_keep_the_original_path() {
    let f = Fixture::new();
    let library = f.library();
    let project = f.0.join("project");
    fs::create_dir_all(&project).unwrap();
    let cwd = project.to_str().unwrap();
    let resource = save(
        &f.0,
        &library,
        None,
        "项目知识",
        vec![source("text", vec![], "PROJECT_SCOPE_MARKER")],
        Some(cwd),
    )
    .await
    .unwrap();
    assert!(Path::new(&resource.path)
        .starts_with(fs::canonicalize(&project).unwrap().join(".lumo/knowledge")));
    assert!(!Path::new(&library).join(".lumo/knowledge").exists());
    assert!(validate_path(&library, &library, &resource.path).is_err());
    let updated = save(
        &f.0,
        &library,
        Some(&resource.path),
        "项目知识更新",
        vec![source("text", vec![], "PROJECT_SCOPE_UPDATED")],
        Some(cwd),
    )
    .await
    .unwrap();
    assert_eq!(resource.path, updated.path);
    let ids = prepare(&f.0, &library, cwd, &[updated.path]).await.unwrap();
    assert_eq!(
        search(&database(&f.0), &ids, "PROJECT_SCOPE_UPDATED", 1)
            .unwrap()
            .len(),
        1
    );
}

#[cfg(unix)]
#[tokio::test]
async fn project_knowledge_cannot_create_directories_through_an_escaping_symlink() {
    let f = Fixture::new();
    let library = f.library();
    let project = f.0.join("project");
    let outside = f.0.join("outside");
    fs::create_dir_all(&project).unwrap();
    fs::create_dir_all(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, project.join(".lumo")).unwrap();
    assert!(save(
        &f.0,
        &library,
        None,
        "项目知识",
        vec![source("text", vec![], "content")],
        project.to_str(),
    )
    .await
    .is_err());
    assert!(!outside.join("knowledge").exists());
}

#[tokio::test]
async fn multilingual_retrieval_is_bounded_scoped_persistent_and_refreshable() {
    let f = Fixture::new();
    let library = f.library();
    let a=save(&f.0,&library,None,"产品文档",vec![source("text",vec![],"# 登录流程\n飞船计划的登录验证码有效期为十分钟。\nOrbit refresh tokens expire after ninety days.")],None).await.unwrap();
    let b = save(
        &f.0,
        &library,
        None,
        "隔离库",
        vec![source("text", vec![], "登录密码为 OTHER_COLLECTION_SECRET")],
        None,
    )
    .await
    .unwrap();
    let ids = prepare(&f.0, &library, &library, &[a.path.clone()])
        .await
        .unwrap();
    let hits = search(&database(&f.0), &ids, "验证码有效期", 4).unwrap();
    assert_eq!(hits.len(), 1);
    assert!(hits[0].text.contains("十分钟"));
    assert_eq!(
        search(&database(&f.0), &ids, "expire tokens", 4)
            .unwrap()
            .len(),
        1
    );
    assert!(search(&database(&f.0), &ids, "OTHER_COLLECTION_SECRET", 8)
        .unwrap()
        .is_empty());
    assert_eq!(
        read_chunk(&database(&f.0), &ids, &hits[0].id, 1)
            .unwrap()
            .len(),
        1
    );
    let other_ids = prepare(&f.0, &library, &library, &[b.path.clone()])
        .await
        .unwrap();
    let other = search(&database(&f.0), &other_ids, "OTHER_COLLECTION_SECRET", 1).unwrap();
    assert!(read_chunk(&database(&f.0), &ids, &other[0].id, 1).is_err());
    save(
        &f.0,
        &library,
        Some(&a.path),
        "产品文档",
        vec![source("text", vec![], "验证码有效期调整为十五分钟。")],
        None,
    )
    .await
    .unwrap();
    let result = search(&database(&f.0), &ids, "验证码", 1).unwrap();
    assert!(result[0].text.contains("十五分钟"));
    assert!(!result[0].text.contains("十分钟"));
    let request = json!({"id":1,"method":"tools/call","params":{"name":"knowledge_search","arguments":{"query":"验证码"}}});
    let wire = rpc(&request, &database(&f.0), &ids).unwrap();
    assert!(wire.to_string().contains("十五分钟"));
    assert!(!wire.to_string().contains("OTHER_COLLECTION_SECRET"));
    let tools = rpc(
        &json!({"id":2,"method":"tools/list"}),
        &database(&f.0),
        &ids,
    )
    .unwrap();
    assert_eq!(tools["result"]["tools"].as_array().unwrap().len(), 2);
    assert!(rpc(
        &json!({"method":"notifications/initialized"}),
        &database(&f.0),
        &ids
    )
    .is_none());
}
#[tokio::test]
async fn directory_parses_docx_html_text_ignores_symlinks_and_failed_refresh_keeps_index() {
    use zip::write::SimpleFileOptions;
    let f = Fixture::new();
    let library = f.library();
    let dir = f.0.join("docs");
    fs::create_dir_all(dir.join("nested")).unwrap();
    fs::write(
        dir.join("a.md"),
        "分批发布的回滚窗口为三十分钟。 ROLLBACK_MARKER",
    )
    .unwrap();
    fs::write(dir.join("nested/page.html"),"<html><title>操作指南</title><body><nav>NAV_NOISE</nav><main><h1>发布操作</h1><p>HTML_SOURCE_MARKER</p><script>SCRIPT_NOISE</script></main></body></html>").unwrap();
    let docx = dir.join("guide.docx");
    let mut zip = zip::ZipWriter::new(fs::File::create(&docx).unwrap());
    zip.start_file("word/document.xml", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(br#"<?xml version="1.0"?><w:document xmlns:w="urn:test"><w:body><w:p><w:r><w:t>DOCX_SOURCE_MARKER &amp; details</w:t></w:r></w:p></w:body></w:document>"#).unwrap();
    zip.finish().unwrap();
    fs::write(dir.join("broken.pdf"), "invalid PDF").unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(dir.join("a.md"), dir.join("linked.md")).unwrap();
    }
    let resource = save(
        &f.0,
        &library,
        None,
        "发布文档",
        vec![source("directory", vec![dir.to_string_lossy().into()], "")],
        None,
    )
    .await
    .unwrap();
    let info = manifest(Path::new(&resource.path)).unwrap();
    assert_eq!(info.documents, 3);
    assert_eq!(info.warnings.len(), 1);
    let ids = prepare(&f.0, &library, &library, &[resource.path.clone()])
        .await
        .unwrap();
    assert!(
        search(&database(&f.0), &ids, "DOCX_SOURCE_MARKER", 1).unwrap()[0]
            .text
            .contains("& details")
    );
    assert!(search(&database(&f.0), &ids, "SCRIPT_NOISE NAV_NOISE", 8)
        .unwrap()
        .is_empty());
    assert!(save(
        &f.0,
        &library,
        Some(&resource.path),
        "发布文档",
        vec![source("files", vec!["/does-not-exist".into()], "")],
        None
    )
    .await
    .is_err());
    assert_eq!(
        search(&database(&f.0), &ids, "ROLLBACK_MARKER", 1)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        fs::read_to_string(dir.join("a.md")).unwrap(),
        "分批发布的回滚窗口为三十分钟。 ROLLBACK_MARKER"
    );
}
#[tokio::test]
async fn webpage_crawls_only_the_selected_origin_and_directory_and_extracts_body() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let visited = std::sync::Arc::new(std::sync::Mutex::new(vec![]));
    let seen = visited.clone();
    let job = tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let mut data = [0; 4096];
            let size = socket.read(&mut data).await.unwrap();
            let request = String::from_utf8_lossy(&data[..size]);
            let path = request.split_whitespace().nth(1).unwrap_or("/");
            seen.lock().unwrap().push(path.to_string());
            let page = if path == "/docs/" {
                "<title>站点文档</title><main><p>网页来源 WEBSITE_ROOT_MARKER</p><a href='detail'>详情</a><a href='/private'>越界</a><a href='http://example.invalid/docs/'>外站</a></main><script>BAD_SCRIPT</script>"
            } else {
                "<title>详细文档</title><article>队列保留时长为七十二小时。 WEBSITE_DETAIL_MARKER <a href='/docs/'>回首页</a></article>"
            };
            let reply=format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",page.len(),page);
            socket.write_all(reply.as_bytes()).await.unwrap();
        }
    });
    let f = Fixture::new();
    let library = f.library();
    let resource = save(
        &f.0,
        &library,
        None,
        "网页文档",
        vec![Source {
            url: format!("http://{address}/docs/"),
            ..source("website", vec![], "")
        }],
        None,
    )
    .await
    .unwrap();
    assert_eq!(manifest(Path::new(&resource.path)).unwrap().documents, 2);
    let ids = prepare(&f.0, &library, &library, &[resource.path])
        .await
        .unwrap();
    let hits = search(&database(&f.0), &ids, "队列保留时长", 4).unwrap();
    assert!(hits[0].text.contains("七十二小时"));
    assert!(hits[0].source.ends_with("/docs/detail"));
    assert_eq!(*visited.lock().unwrap(), vec!["/docs/", "/docs/detail"]);
    job.abort();
}
#[test]
fn chunks_preserve_unicode_and_reject_cross_library_paths() {
    let text = "知识片段的上下文需要保留。".repeat(400);
    let parts = chunks(&text);
    assert!(parts.len() > 2);
    assert!(parts.iter().all(|p| p.chars().count() <= 1200));
    let f = Fixture::new();
    let library = f.library();
    fs::write(f.0.join("outside.md"), "secret").unwrap();
    assert!(validate_path(
        &library,
        &library,
        &f.0.join("outside.md").to_string_lossy()
    )
    .is_err());
}
#[test]
fn extracts_a_real_pdf_text_stream() {
    let f = Fixture::new();
    let stream = "BT /F1 12 Tf 40 700 Td (LUMO_PDF_RETRIEVAL_572) Tj ET";
    let objects=vec!["<< /Type /Catalog /Pages 2 0 R >>".to_string(),"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>".into(),"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),format!("<< /Length {} >>\nstream\n{}\nendstream",stream.len(),stream)];
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = vec![0];
    for (i, obj) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{}\nendobj\n", i + 1, obj));
    }
    let xref = pdf.len();
    pdf.push_str(&format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()));
    for offset in offsets.iter().skip(1) {
        pdf.push_str(&format!("{offset:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF",
        offsets.len()
    ));
    let path = f.0.join("guide.pdf");
    fs::write(&path, pdf).unwrap();
    assert!(parse_file(&path)
        .unwrap()
        .text
        .contains("LUMO_PDF_RETRIEVAL_572"));
}

#[test]
fn rebuild_replaces_its_chunks_and_prunes_only_removed_vectors_atomically() {
    let fixture = Fixture::new();
    let path = database(&fixture.0);
    let collection = |id: &str| Manifest {
        lumo_knowledge: 1,
        id: id.into(),
        name: id.into(),
        sources: vec![],
        documents: 0,
        chunks: 0,
        indexed_at: 0,
        warnings: vec![],
    };
    let document = |source: &str, text: &str| Document {
        title: source.into(),
        source: source.into(),
        text: text.into(),
    };
    let mut first = collection("first");
    let mut second = collection("second");
    index(
        &path,
        &mut first,
        &[
            document("kept", "OLD_MARKER"),
            document("removed", "REMOVED_MARKER"),
            document("unchanged", "STABLE_MARKER"),
        ],
        "original",
    )
    .unwrap();
    index(
        &path,
        &mut second,
        &[document("kept", "OTHER_MARKER")],
        "other",
    )
    .unwrap();

    let db = open(&path).unwrap();
    db.execute_batch(
        "INSERT INTO knowledge_vectors SELECT id,'fixture','hash',X'01' FROM knowledge_chunks;
         CREATE TRIGGER reject_failed_rebuild BEFORE INSERT ON knowledge_collections
         WHEN NEW.fingerprint='failure'
         BEGIN SELECT RAISE(ABORT,'fixture'); END;",
    )
    .unwrap();
    let ids = vec![first.id.clone()];
    let refreshed = [
        document("kept", "NEW_MARKER"),
        document("unchanged", "STABLE_MARKER"),
    ];
    let stable_row = || -> i64 {
        db.query_row(
            "SELECT rowid FROM knowledge_chunks WHERE collection='first' AND body='STABLE_MARKER'",
            [],
            |row| row.get(0),
        )
        .unwrap()
    };
    let before = stable_row();

    assert!(index(&path, &mut first, &refreshed, "failure").is_err());
    assert_eq!(
        keyword_search(&path, &ids, "REMOVED_MARKER", 8)
            .unwrap()
            .len(),
        1
    );
    let vectors = || -> i64 {
        db.query_row("SELECT count(*) FROM knowledge_vectors", [], |row| {
            row.get(0)
        })
        .unwrap()
    };
    assert_eq!(vectors(), 4);

    index(&path, &mut first, &refreshed, "refresh").unwrap();
    assert_eq!(first.chunks, 2);
    assert_eq!(stable_row(), before);
    assert_eq!(
        keyword_search(&path, &ids, "NEW_MARKER", 8).unwrap().len(),
        1
    );
    assert!(keyword_search(&path, &ids, "REMOVED_MARKER", 8)
        .unwrap()
        .is_empty());
    assert_eq!(vectors(), 3);
    for id in ["first", "second"] {
        assert!(db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM knowledge_vectors WHERE chunk_id=?1)",
                [hash(&format!("{id}:kept:0"))],
                |row| row.get::<_, bool>(0),
            )
            .unwrap());
    }
}

#[test]
fn vector_batches_require_current_chunk_content_and_skip_duplicate_results() {
    let fixture = Fixture::new();
    let mut db = open(&database(&fixture.0)).unwrap();
    db.execute_batch(
        "INSERT INTO knowledge_chunks(rowid,id,collection,title,body) VALUES
            (1,'different-id','collection','title','old text'),
            (2,'updated','collection','title','updated text'),
            (3,'current','collection','title','old text');",
    )
    .unwrap();
    let chunk = |rowid, id: &str| EmbeddingChunk {
        rowid,
        id: id.into(),
        title: "title".into(),
        body: "old text".into(),
        content_hash: hash("title\nold text"),
    };
    let (reused, updated, current) = (chunk(1, "old-id"), chunk(2, "updated"), chunk(3, "current"));
    let batch = [(&reused, vec![1]), (&updated, vec![2]), (&current, vec![3])];
    assert_eq!(write_embeddings(&mut db, &batch).unwrap(), 1);
    assert_eq!(
        write_embeddings(&mut db, &[(&current, vec![4])]).unwrap(),
        0
    );
    let count: i64 = db
        .query_row("SELECT COUNT(*) FROM knowledge_vectors", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 1);
    let saved: Vec<u8> = db
        .query_row(
            "SELECT embedding FROM knowledge_vectors WHERE chunk_id='current'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(saved, vec![3]);
}

#[test]
fn semantic_ranking_keeps_the_best_scoped_matches_and_checks_content() {
    let f = Fixture::new();
    let db = open(&database(&f.0)).unwrap();
    let query = vec![1.; embeddings::DIM];
    for (id, collection, score, stale) in [
        ("low", "allowed", 0.2, false),
        ("tie-b", "allowed", 0.7, false),
        ("tie-a", "allowed", 0.7, false),
        ("first", "allowed", 0.9, false),
        ("stale", "allowed", 1., true),
        ("other", "private", 1., false),
    ] {
        db.execute(
            "INSERT INTO knowledge_chunks VALUES(?1,?2,'title','source',1,'body','terms')",
            params![id, collection],
        )
        .unwrap();
        db.execute(
            "INSERT INTO knowledge_vectors VALUES(?1,?2,?3,?4)",
            params![
                id,
                embeddings::VERSION,
                hash(if stale {
                    "previous content"
                } else {
                    "title\nbody"
                }),
                embeddings::encode(&vec![score; embeddings::DIM])
            ],
        )
        .unwrap();
    }
    let hits = rank_semantic_matches(&db, r#"["allowed"]"#, &query, 2).unwrap();
    assert_eq!(
        hits.iter().map(|hit| hit.id.as_str()).collect::<Vec<_>>(),
        ["first", "tie-a"]
    );
    assert!(hits.iter().all(|hit| hit.retrieval == ["semantic"]));
}

#[test]
fn reciprocal_rank_fusion_deduplicates_and_rewards_both_retrievers() {
    let candidate = |id: &str| Hit {
        id: id.into(),
        collection: "allowed".into(),
        title: id.into(),
        source: "fixture".into(),
        position: 1,
        text: id.into(),
        retrieval: vec![],
        score: 0.,
    };
    let results = fuse(
        vec![candidate("exact"), candidate("both")],
        vec![candidate("meaning"), candidate("both")],
        8,
    );
    assert_eq!(results[0].id, "both");
    assert_eq!(results[0].retrieval, vec!["keyword", "semantic"]);
    assert_eq!(results.len(), 3);
}

#[tokio::test]
#[ignore = "Downloads the pinned open-source model once; local CPU inference, no model API"]
async fn real_local_hybrid_retrieval_finds_paraphrases_and_preserves_scope_and_incremental_index() {
    let cache = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../work/local-embedding");
    let f = Fixture::new();
    let library = f.library();
    let texts=vec![
        "身份认证异常时，清除浏览器中已过期的会话凭据并重新验证账号。AUTH_GUIDE",
        "花园里的玫瑰需要充足阳光，每周浇水两次。GARDEN_GUIDE",
        "烤箱提前预热到180度，面包烘烤25分钟。BAKING_GUIDE",
        "The artifact retention window for ORBIT_8842 is exactly 47 minutes. Rollback requires two reviewers.",
        "手机电池寿命会受到高温影响，避免长时间充电。BATTERY_GUIDE",
    ];
    let resource = save(
        &f.0,
        &library,
        None,
        "混合检索验收",
        texts
            .iter()
            .map(|text| source("text", vec![], text))
            .collect(),
        None,
    )
    .await
    .unwrap();
    let ids = prepare(&f.0, &library, &library, &[resource.path.clone()])
        .await
        .unwrap();
    assert!(
        keyword_search(&database(&f.0), &ids, "I cannot sign in to my account", 8)
            .unwrap()
            .is_empty()
    );
    assert!(keyword_search(&database(&f.0), &ids, "登不进去怎么解决", 8)
        .unwrap()
        .is_empty());
    assert_eq!(
        search_detailed(&database(&f.0), &ids, "AUTH_GUIDE", 4)
            .unwrap()
            .mode,
        "keyword"
    );
    embeddings::download(&cache).await.unwrap();
    let target = embeddings::directory(&f.0);
    fs::create_dir_all(&target).unwrap();
    for name in [
        "config.json",
        "tokenizer.json",
        "model.safetensors",
        "verified.json",
    ] {
        fs::hard_link(embeddings::directory(&cache).join(name), target.join(name)).unwrap();
    }
    assert_eq!(backfill_embeddings(&f.0, Some(&ids)).unwrap(), 5);
    assert_eq!(backfill_embeddings(&f.0, Some(&ids)).unwrap(), 0);
    let mut evidence = vec![];
    for query in [
        "I cannot sign in to my account",
        "登不进去怎么解决",
        "ORBIT_8842",
    ] {
        let start = std::time::Instant::now();
        let result = search_detailed(&database(&f.0), &ids, query, 3).unwrap();
        assert_eq!(result.mode, "hybrid");
        assert!(
            result.results[0].text.contains(if query == "ORBIT_8842" {
                "47 minutes"
            } else {
                "AUTH_GUIDE"
            }),
            "query={query}, top={}",
            result.results[0].text
        );
        evidence
            .push(json!({"query":query,"results":result,"elapsedMs":start.elapsed().as_millis()}));
    }
    let other = save(
        &f.0,
        &library,
        None,
        "隔离资源",
        vec![source(
            "text",
            vec![],
            "PRIVATE_OTHER_SECRET 身份认证账号登录",
        )],
        None,
    )
    .await
    .unwrap();
    let other_ids = prepare(&f.0, &library, &library, &[other.path])
        .await
        .unwrap();
    let scoped = search_detailed(&database(&f.0), &ids, "PRIVATE_OTHER_SECRET login", 8).unwrap();
    assert!(scoped
        .results
        .iter()
        .all(|hit| !hit.text.contains("PRIVATE_OTHER_SECRET")));
    let secret = search_detailed(&database(&f.0), &other_ids, "PRIVATE_OTHER_SECRET", 1).unwrap();
    assert!(read_chunk(&database(&f.0), &ids, &secret.results[0].id, 0).is_err());
    let before:Vec<u8>=open(&database(&f.0)).unwrap().query_row("SELECT embedding FROM knowledge_vectors v JOIN knowledge_chunks c ON c.id=v.chunk_id WHERE c.body LIKE '%GARDEN_GUIDE%'",[],|r|r.get(0)).unwrap();
    let mut changed = texts.clone();
    changed[0] = "身份认证异常时，请联系管理员重置账号。AUTH_UPDATED";
    save(
        &f.0,
        &library,
        Some(&resource.path),
        "混合检索验收",
        changed
            .iter()
            .map(|text| source("text", vec![], text))
            .collect(),
        None,
    )
    .await
    .unwrap();
    let after:Vec<u8>=open(&database(&f.0)).unwrap().query_row("SELECT embedding FROM knowledge_vectors v JOIN knowledge_chunks c ON c.id=v.chunk_id WHERE c.body LIKE '%GARDEN_GUIDE%'",[],|r|r.get(0)).unwrap();
    assert_eq!(before, after);
    assert_eq!(backfill_embeddings(&f.0, Some(&ids)).unwrap(), 0);
    let updated =
        search_detailed(&database(&f.0), &ids, "I cannot sign in to my account", 1).unwrap();
    assert!(updated.results[0].text.contains("AUTH_UPDATED"));
    crate::storage::save(&cache.join("verification.json"),&json!({"model":embeddings::MODEL,"revision":embeddings::REVISION,"dimensions":embeddings::DIM,"queries":evidence,"scopeIsolation":true,"incrementalUnchangedVectorPreserved":true,"fallbackBeforeDownload":true})).unwrap();
}

#[tokio::test]
async fn knowledge_file_import_preserves_the_picker_title() {
    let f = Fixture::new();
    let library = f.library();
    let title = if cfg!(windows) { "团队.Research" } else { r"Team\Research" };
    let file = f.0.join(format!("{title}.md"));
    fs::write(&file, "# Research\nImported from a file").unwrap();
    let resource = save(
        &f.0,
        &library,
        None,
        title,
        vec![source("files", vec![file.to_string_lossy().into_owned()], "")],
        None,
    )
    .await
    .unwrap();
    assert_eq!(resource.name, title);
    assert_eq!(manifest(Path::new(&resource.path)).unwrap().name, title);
}
