fn cjk(c: char) -> bool {
    matches!(c as u32,0x3400..=0x9fff|0x3040..=0x30ff|0xac00..=0xd7af)
}
pub(crate) fn terms(text: &str) -> Vec<String> {
    let mut result = vec![];
    let mut word = String::new();
    let mut previous = None;
    for c in text.to_lowercase().chars().chain(std::iter::once(' ')) {
        if cjk(c) {
            if !word.is_empty() {
                result.push(std::mem::take(&mut word));
            }
            result.push(format!("z{:x}", c as u32));
            if let Some(p) = previous {
                result.push(format!("z{:x}z{:x}", p as u32, c as u32));
            }
            previous = Some(c);
        } else {
            previous = None;
            if c.is_alphanumeric() || c == '_' {
                word.push(c);
            } else if !word.is_empty() {
                result.push(std::mem::take(&mut word));
            }
        }
    }
    result
}
