# 本地混合知识检索

Lumo 在本机解析文档、切片并建立全文和向量索引。Agent 只获得当前会话关联知识库的只读检索工具，不会自动获得整份文档。网页来源需要联网抓取网页；本地文档与 Embedding 不上传外部模型服务。

## 模型与依赖

- 推理：Hugging Face Candle 0.9、Tokenizers 0.22，编译进 Rust 应用，使用 CPU，不要求 Python、Ollama 或 Embedding API Key。
- 模型：`intfloat/multilingual-e5-small`，MIT 许可，支持中文和多语言，384 维。
- 固定版本：`614241f622f53c4eeff9890bdc4f31cfecc418b3`。
- 下载文件：config.json、tokenizer.json、model.safetensors，合计约 465 MiB；每个文件校验固定 SHA-256，临时文件验证后才替换正式缓存。
- 正式版缓存：`~/.lumo/models/embeddings/multilingual-e5-small/<固定版本>/`。
- 索引：客户端统一数据库 `~/.lumo/host-runtime/host.sqlite` 的 `knowledge_*` 表；旧 `knowledge/index.sqlite` 自动迁移并保留备份。原文、片段与向量都留在本机；缓存和索引不是加密文件，目录使用用户权限保护。

首次在知识库页面点击「准备模型」。界面显示下载进度和补建索引状态。已下载且校验正确的文件会复用。中断或失败时可重试；准备完成后，查询不需要访问模型下载站点。桌面发行包不内置约 465 MiB 的权重，断网新机器需要先完成一次模型准备。

### 本地保存与下载失败

主数据库同时保存 `knowledge_collections`（知识库信息）、`knowledge_chunks`（片段和全文索引）和 `knowledge_vectors`（向量）。每条向量通过 `chunk_id` 关联片段，并记录 `model`、`content_hash` 和 `embedding`。向量使用 384 个 float32 的小端二进制 BLOB，单条向量数据为 1,536 字节，不含文本、元数据和 SQLite 索引开销。文件权限在 Unix 上设为 0600、目录 0700，不是加密数据库。

模型不会在应用首次启动时自动下载，也不会打进安装包；当前由用户点击「准备模型」触发。下载源为 Hugging Face，连接超时 20 秒、单个请求超时 30 分钟。文件先写 `.part`，大小及 SHA-256 全部通过后才转为正式文件，三个文件都完成后才标记模型就绪。

下载失败时显示错误和「重试」，全文检索继续可用。重试复用已经完整下载且校验正确的文件；失败文件从头下载，当前不支持文件内断点续传、自动退避重试、镜像切换或界面的离线模型导入。国内无法访问 Hugging Face 时，单纯重试不能解决下载源不可达的问题。这些属于后续下载体验的改进方向，尚未实现。

## 处理与查询

1. 解析 Markdown、文本、HTML、PDF、DOCX 等来源，剔除网页脚本与导航。
2. 切为最多约 1,200 个字符的片段，相邻重叠约 160 字符，优先在句子或换行处切分。
3. 全文分支使用 SQLite FTS5 与 BM25。英文按词处理，中文使用单字和相邻双字索引。
4. 语义分支使用 E5 的 `passage:` 与 `query:` 前缀，mean pooling 和 L2 归一化。长文片段按 480 token 窗口、64 token 重叠计算再聚合，避免只编码片段开头。
5. 在当前会话允许的知识库范围内，以归一化向量的点积计算余弦相似度。当前采用本地精确扫描，适合个人、中小规模知识库，没有引入远程向量库或 ANN 服务。
6. 两路各召回最多 32 个候选，用 Reciprocal Rank Fusion，`k=60`、等权合并，按片段 ID 去重，最终返回 1～8 项。

融合排名避免直接比较 BM25 与余弦分数。返回分数用于排序，不是回答置信度。语义检索会返回最近的相关候选，即使问题超出文档范围也可能有近邻；Agent 需要核对内容相关性，不应把无关近邻当成答案。

## 刷新、兼容与回退

准备模型时补建已有知识库。之后保存、刷新或会话准备时，根据固定模型版本和「标题 + 片段正文」指纹判断是否需要重新编码；未变片段复用向量。源文件发生变化后，仍需在知识库页面刷新，网站不会被后台持续重抓。

模型未准备、损坏或推理失败时保留全文分支，并在页面或工具结果中说明当前方式。失败的源文档刷新不会清空已有索引。向量插入前再次核对正文，避免并发刷新把旧向量写给新文本。

历史 Markdown 知识库与旧 FTS 索引继续可用。数据库按需增加 vectors 表，不覆盖源文档。正式版资源目录迁移后会按新路径准备索引。

## Agent 工具

- `knowledge_search({ query, limit? })`：返回 `results`、`mode`（hybrid / keyword）、可选 `notice`，以及片段来源和检索分支。
- `knowledge_read({ chunkId, neighbors? })`：读取指定片段及前后最多各一段。

两个工具都限制在当前任务关联的知识库 ID 集合。Agent 的 MCP 进程以只读方式打开数据库，不能通过工具建立索引、修改文档或越界读取另一知识库的片段。索引由主应用负责建立。

## 验证

常规 Rust 测试覆盖切片、文档解析、检索范围、刷新、RRF 去重和向量格式。实际模型测试是显式运行的 ignored test，会下载一次固定开源权重，验证中文同义表达、跨语言查询、精确标识符、隔离和未变向量复用：

```sh
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib \
  knowledge::tests::real_local_hybrid_retrieval_finds_paraphrases_and_preserves_scope_and_incremental_index \
  -- --ignored --nocapture
```

测试缓存保存在仓库 `work/local-embedding`，不进入源码发布包；合成夹具与证据不包含用户文档。实际速度取决于 CPU、文本长度和片段数量，首次加载还需要读取权重。
