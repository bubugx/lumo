use serde::{Deserialize, Serialize};
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub kind: String,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub text: String,
    #[serde(default = "default_pages")]
    pub max_pages: usize,
}
fn default_pages() -> usize {
    20
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub lumo_knowledge: u8,
    pub id: String,
    pub name: String,
    pub sources: Vec<Source>,
    #[serde(default)]
    pub documents: usize,
    #[serde(default)]
    pub chunks: usize,
    #[serde(default)]
    pub indexed_at: u64,
    #[serde(default)]
    pub warnings: Vec<String>,
}
pub fn label(content: &str) -> Option<String> {
    serde_json::from_str::<Manifest>(content)
        .ok()
        .filter(|m| m.lumo_knowledge == 1)
        .map(|m| m.name)
}
