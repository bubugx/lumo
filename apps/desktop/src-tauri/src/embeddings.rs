//! Local multilingual sentence embeddings with Candle. No document leaves this process.
use candle_core::{DType, Device, Tensor};
use candle_nn::VarBuilder;
use candle_transformers::models::bert::{BertModel, Config};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock, TryLockError},
};
use tokenizers::Tokenizer;

pub const MODEL: &str = "intfloat/multilingual-e5-small";
pub const REVISION: &str = "614241f622f53c4eeff9890bdc4f31cfecc418b3";
pub const DIM: usize = 384;
pub const VERSION: &str = "multilingual-e5-small:614241f6:mean:window480:v1";
const FILES: &[(&str, u64, &str)] = &[
    (
        "config.json",
        655,
        "69137736cab8b8903a07fe8afaafdda25aac55415a12a55d1bffa9f581abf959",
    ),
    (
        "tokenizer.json",
        17082730,
        "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
    ),
    (
        "model.safetensors",
        470641600,
        "1a55775f53449dac10a2bcbc312469fac40b96d53198c407081a831f81c98477",
    ),
];
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub state: String,
    pub model: String,
    pub downloaded: u64,
    pub total: u64,
    pub message: String,
}
static STATES: OnceLock<Mutex<HashMap<PathBuf, Status>>> = OnceLock::new();
static DOWNLOAD: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static EMBEDDER: OnceLock<Mutex<Option<(PathBuf, Embedder)>>> = OnceLock::new();
fn states() -> &'static Mutex<HashMap<PathBuf, Status>> {
    STATES.get_or_init(Default::default)
}
pub fn directory(root: &Path) -> PathBuf {
    root.join("models/embeddings/multilingual-e5-small")
        .join(REVISION)
}
pub fn ready(root: &Path) -> bool {
    let dir = directory(root);
    dir.join("verified.json").is_file()
        && FILES
            .iter()
            .all(|(name, size, _)| fs::metadata(dir.join(name)).is_ok_and(|m| m.len() == *size))
}
fn state(root: &Path, phase: &str, downloaded: u64, message: &str) {
    if let Ok(mut states) = states().lock() {
        states.insert(
            root.into(),
            Status {
                state: phase.into(),
                model: MODEL.into(),
                downloaded,
                total: FILES.iter().map(|f| f.1).sum(),
                message: message.into(),
            },
        );
    }
}
pub fn status(root: &Path) -> Status {
    let existing = states().lock().ok().and_then(|s| s.get(root).cloned());
    if let Some(existing) = existing {
        return existing;
    }
    let ready = ready(root);
    Status {
        state: if ready { "ready" } else { "missing" }.into(),
        model: MODEL.into(),
        downloaded: if ready {
            FILES.iter().map(|f| f.1).sum()
        } else {
            0
        },
        total: FILES.iter().map(|f| f.1).sum(),
        message: if ready {
            "本地语义模型已就绪"
        } else {
            "准备模型后启用混合检索；当前可使用全文检索"
        }
        .into(),
    }
}
fn verify(path: &Path, expected: &str) -> Result<(), String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        let n = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    if format!("{:x}", hash.finalize()) != expected {
        return Err(format!(
            "模型文件校验失败：{}",
            path.file_name().unwrap_or_default().to_string_lossy()
        ));
    }
    Ok(())
}
pub async fn download(root: &Path) -> Result<(), String> {
    let _lock = DOWNLOAD.lock().await;
    let result = download_inner(root).await;
    if let Err(error) = &result {
        state(
            root,
            "error",
            status(root).downloaded,
            &format!("{error}；已回退全文检索，可重试"),
        );
    }
    result
}
async fn download_inner(root: &Path) -> Result<(), String> {
    let dir = directory(root);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    }
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(20))
        .timeout(std::time::Duration::from_secs(1800))
        .build()
        .map_err(|e| e.to_string())?;
    let mut completed = 0;
    for (name, size, checksum) in FILES {
        let target = dir.join(name);
        if fs::metadata(&target).is_ok_and(|m| m.len() == *size)
            && verify(&target, checksum).is_ok()
        {
            completed += size;
            continue;
        }
        state(
            root,
            "downloading",
            completed,
            &format!("下载本地语义模型 · {name}"),
        );
        let url = format!("https://huggingface.co/{MODEL}/resolve/{REVISION}/{name}");
        let mut response = client
            .get(url)
            .send()
            .await
            .map_err(|e| format!("模型下载失败：{e}"))?
            .error_for_status()
            .map_err(|e| e.to_string())?;
        let partial = target.with_extension("part");
        let mut file = fs::File::create(&partial).map_err(|e| e.to_string())?;
        let mut received = 0;
        let mut hash = Sha256::new();
        while let Some(bytes) = response.chunk().await.map_err(|e| e.to_string())? {
            received += bytes.len() as u64;
            if received > *size {
                return Err("下载的模型文件大小异常".into());
            }
            file.write_all(&bytes).map_err(|e| e.to_string())?;
            hash.update(&bytes);
            state(
                root,
                "downloading",
                completed + received,
                &format!("下载本地语义模型 · {name}"),
            );
        }
        file.sync_all().map_err(|e| e.to_string())?;
        if received != *size || format!("{:x}", hash.finalize()) != *checksum {
            return Err(format!("{name} 下载不完整或校验失败"));
        }
        fs::rename(partial, target).map_err(|e| e.to_string())?;
        completed += received;
    }
    crate::storage::save(
        &dir.join("verified.json"),
        &serde_json::json!({"model":MODEL,"revision":REVISION,"dimensions":DIM,"license":"MIT"}),
    )?;
    state(root, "ready", completed, "本地语义模型已就绪");
    Ok(())
}
pub fn indexing(root: &Path, done: usize, total: usize) {
    state(
        root,
        "indexing",
        FILES.iter().map(|f| f.1).sum(),
        &format!("建立语义索引 · {done}/{total} 个片段"),
    );
}
pub fn finish(root: &Path) {
    state(
        root,
        "ready",
        FILES.iter().map(|f| f.1).sum(),
        "混合检索已就绪 · 全文检索 + 本地语义检索",
    );
}
pub fn failed(root: &Path, error: &str) {
    state(
        root,
        "error",
        status(root).downloaded,
        &format!("{error}；当前使用全文检索，可重试"),
    );
}
struct Embedder {
    model: BertModel,
    tokenizer: Tokenizer,
}
impl Embedder {
    fn load(root: &Path) -> Result<Self, String> {
        let dir = directory(root);
        for (name, _, hash) in FILES {
            verify(&dir.join(name), hash)?;
        }
        let config: Config =
            serde_json::from_slice(&fs::read(dir.join("config.json")).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
        let mut tokenizer =
            Tokenizer::from_file(dir.join("tokenizer.json")).map_err(|e| e.to_string())?;
        tokenizer.with_padding(None);
        tokenizer.with_truncation(None).map_err(|e| e.to_string())?;
        // Immutable, checksum-verified safetensors are mapped read-only by Candle.
        let vb = unsafe {
            VarBuilder::from_mmaped_safetensors(
                &[dir.join("model.safetensors")],
                DType::F32,
                &Device::Cpu,
            )
        }
        .map_err(|e| e.to_string())?;
        let model = BertModel::load(vb, &config).map_err(|e| e.to_string())?;
        Ok(Self { model, tokenizer })
    }
    fn embed(&self, text: &str, query: bool) -> Result<Vec<f32>, String> {
        let input = format!("{}: {text}", if query { "query" } else { "passage" });
        let encoding = self
            .tokenizer
            .encode(input, true)
            .map_err(|e| e.to_string())?;
        let ids = encoding.get_ids();
        if ids.len() < 2 {
            return Err("无法编码空文本".into());
        }
        let content = &ids[1..ids.len() - 1];
        let mut result = vec![0f32; DIM];
        let mut start = 0;
        loop {
            let end = (start + 480).min(content.len());
            let mut tokens = vec![ids[0]];
            tokens.extend_from_slice(&content[start..end]);
            tokens.push(*ids.last().unwrap());
            let ids = Tensor::new(tokens.as_slice(), &Device::Cpu)
                .and_then(|t| t.unsqueeze(0))
                .map_err(|e| e.to_string())?;
            let types = ids.zeros_like().map_err(|e| e.to_string())?;
            let output = self
                .model
                .forward(&ids, &types, None)
                .map_err(|e| e.to_string())?;
            let mean = output
                .mean(1)
                .and_then(|t| t.squeeze(0))
                .and_then(|t| t.to_vec1::<f32>())
                .map_err(|e| e.to_string())?;
            if mean.len() != DIM {
                return Err("Embedding 维度不匹配".into());
            }
            let vector = normalize(mean)?;
            for (sum, value) in result.iter_mut().zip(vector) {
                *sum += value;
            }
            if end == content.len() || query {
                break;
            }
            start = end.saturating_sub(64);
        }
        normalize(result)
    }
}
fn normalize(mut vector: Vec<f32>) -> Result<Vec<f32>, String> {
    let length = vector.iter().map(|v| v * v).sum::<f32>().sqrt();
    if !length.is_finite() || length < 1e-12 {
        return Err("Embedding 向量无效".into());
    }
    vector.iter_mut().for_each(|v| *v /= length);
    Ok(vector)
}
fn infer(
    cache: &mut Option<(PathBuf, Embedder)>,
    root: &Path,
    text: &str,
    query: bool,
) -> Result<Vec<f32>, String> {
    if !ready(root) {
        return Err("本地语义模型尚未准备".into());
    }
    if cache.as_ref().is_none_or(|(path, _)| path != root) {
        *cache = Some((root.into(), Embedder::load(root)?));
    }
    cache.as_ref().unwrap().1.embed(text, query)
}
pub fn embed_passage(root: &Path, text: &str) -> Result<Vec<f32>, String> {
    let mut cache = EMBEDDER
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "语义模型不可用")?;
    infer(&mut cache, root, text, false)
}
pub fn try_embed_query(root: &Path, text: &str) -> Result<Option<Vec<f32>>, String> {
    match EMBEDDER.get_or_init(Default::default).try_lock() {
        Ok(mut cache) => infer(&mut cache, root, text, true).map(Some),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Poisoned(_)) => Err("语义模型不可用".into()),
    }
}
pub fn encode(vector: &[f32]) -> Vec<u8> {
    vector.iter().flat_map(|v| v.to_le_bytes()).collect()
}
pub fn decode(bytes: &[u8]) -> Option<Vec<f32>> {
    if bytes.len() != DIM * 4 {
        return None;
    }
    let vector: Vec<f32> = bytes
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
        .collect();
    vector.iter().all(|v| v.is_finite()).then_some(vector)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn interactive_query_returns_while_background_inference_holds_model() {
        let active = EMBEDDER.get_or_init(Default::default).lock().unwrap();
        let (sender, result) = std::sync::mpsc::channel();
        let query = std::thread::spawn(move || {
            sender.send(try_embed_query(Path::new("."), "query")).unwrap();
        });
        let finished = result.recv_timeout(std::time::Duration::from_secs(2));
        drop(active);
        query.join().unwrap();
        assert_eq!(finished.unwrap().unwrap(), None);
    }
    #[test]
    fn cpu_matrix_backend_preserves_f32_and_f16_values() {
        // Exercise Candle's real CPU/GEMM dispatch without downloading a model.
        // Generic ARM64 must compile the FP16 helpers without enabling FP16 on
        // the entire application; the library chooses a supported kernel.
        let n = 32;
        let values: Vec<f32> = (0..n * n).map(|i| (i % 7) as f32 - 3.).collect();
        let identity: Vec<f32> = (0..n * n)
            .map(|i| if i / n == i % n { 1. } else { 0. })
            .collect();
        for dtype in [DType::F32, DType::F16] {
            let input = Tensor::from_vec(values.clone(), (n, n), &Device::Cpu)
                .unwrap()
                .to_dtype(dtype)
                .unwrap();
            let identity = Tensor::from_vec(identity.clone(), (n, n), &Device::Cpu)
                .unwrap()
                .to_dtype(dtype)
                .unwrap();
            let output = input
                .matmul(&identity)
                .unwrap()
                .to_dtype(DType::F32)
                .unwrap()
                .flatten_all()
                .unwrap()
                .to_vec1::<f32>()
                .unwrap();
            assert_eq!(output, values, "{dtype:?} matrix backend changed values");
        }
    }
    #[test]
    fn vector_roundtrip_rejects_bad_dimensions_and_nonfinite_data() {
        let vector = normalize(vec![1.; DIM]).unwrap();
        assert_eq!(decode(&encode(&vector)).unwrap(), vector);
        assert!(decode(&[0; 16]).is_none());
        assert!(decode(&encode(&vec![f32::NAN; DIM])).is_none());
    }
}
