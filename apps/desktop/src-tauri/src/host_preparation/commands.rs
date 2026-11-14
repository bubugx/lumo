use serde_json::Value;
pub(super) fn action(text: &str) -> Option<String> {
    let head = text.trim().strip_prefix('/')?.split_whitespace().next()?;
    ["compact", "review"]
        .contains(&head)
        .then(|| head.to_string())
}
fn strip_frontmatter(content: &str) -> &str {
    let rest = content
        .strip_prefix("---\r\n")
        .or_else(|| content.strip_prefix("---\n"));
    if let Some(rest) = rest {
        for (i, _) in rest.match_indices('\n') {
            let after = &rest[i + 1..];
            if let Some(body) = after
                .strip_prefix("---\r\n")
                .or_else(|| after.strip_prefix("---\n"))
            {
                return body;
            }
        }
    }
    content
}
// Interpolate the original template once. User arguments are literal data,
// including any dollar tokens; inserted arguments must never be re-expanded.
fn interpolate(content: &str, args: &str) -> (String, bool) {
    let values: Vec<_> = args.split_whitespace().collect();
    let mut result = String::new();
    let mut rest = content;
    let mut found = false;
    while let Some(start) = rest.find('$') {
        result.push_str(&rest[..start]);
        let tail = &rest[start + 1..];
        if let Some(after) = tail.strip_prefix("ARGUMENTS") {
            result.push_str(args);
            rest = after;
            found = true;
            continue;
        }
        let digit = tail.as_bytes().first().copied().unwrap_or(b'0');
        let boundary = tail
            .chars()
            .nth(1)
            .is_none_or(|c| !c.is_ascii_alphanumeric() && c != '_');
        if (b'1'..=b'9').contains(&digit) && boundary {
            found = true;
            result.push_str(values.get((digit - b'1') as usize).copied().unwrap_or(""));
            rest = &tail[1..];
        } else {
            result.push('$');
            rest = tail;
        }
    }
    result.push_str(rest);
    (result, found)
}
pub(super) fn expand(text: &str, commands: &[Value]) -> String {
    let trimmed = text.trim();
    let Some(rest) = trimmed.strip_prefix('/') else {
        return text.into();
    };
    let split = rest.find(char::is_whitespace).unwrap_or(rest.len());
    let name = &rest[..split];
    let args = rest[split..].trim_start();
    let Some(prompt) = commands
        .iter()
        .find(|c| c["name"] == name && c["prompt"].as_str().is_some_and(|p| !p.is_empty()))
        .and_then(|c| c["prompt"].as_str())
    else {
        return text.into();
    };
    let (result, used) = interpolate(strip_frontmatter(prompt), args);
    if !args.is_empty() && !used {
        format!("{result}\n\n{args}")
    } else {
        result
    }
}
