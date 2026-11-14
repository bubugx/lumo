use super::{
    http::{Reader, Response},
    types::*,
};
use serde_json::Value;
fn text(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or("").to_string()
}
fn optional(value: &Value, key: &str) -> Option<String> {
    value[key].as_str().map(String::from)
}
fn limited(value: &Value, key: &str, max: usize) -> String {
    text(value, key).chars().take(max).collect()
}
fn array(value: &Value) -> Result<&Vec<Value>, String> {
    value
        .as_array()
        .ok_or("代码托管响应格式无效，预期为列表".into())
}
fn pagination(page: u32) -> Result<Vec<(&'static str, String)>, String> {
    if !(1..=10000).contains(&page) {
        return Err("分页编号无效".into());
    }
    Ok(vec![("page", page.to_string()), ("per_page", "30".into())])
}
fn page<T>(
    response: Response,
    number: u32,
    map: impl Fn(&Value) -> Result<T, String>,
) -> Result<Page<T>, String> {
    Ok(Page {
        items: array(&response.value)?
            .iter()
            .map(map)
            .collect::<Result<_, _>>()?,
        page: number,
        has_next: response.has_next,
    })
}
fn link(value: Option<&str>, repo: &Repository) -> Option<String> {
    let url = reqwest::Url::parse(value?).ok()?;
    if url.scheme() != "https"
        || url.origin() != reqwest::Url::parse(&repo.web_url).ok()?.origin()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    Some(url.into())
}
pub fn summary(repo: &Repository, value: &Value) -> Result<PullRequest, String> {
    let number = value[if repo.provider != Provider::Gitlab {
        "number"
    } else {
        "iid"
    }]
    .as_u64()
    .filter(|n| *n > 0)
    .ok_or("合并请求缺少有效编号")?;
    let state = if !value["merged_at"].is_null() {
        "merged".into()
    } else {
        text(value, "state")
    };
    Ok(PullRequest {
        id: format!("{}/{}", repo.web_url, number),
        number,
        title: limited(value, "title", 1000),
        state,
        author: value["user"]["login"]
            .as_str()
            .or(value["author"]["username"].as_str())
            .unwrap_or("未知用户")
            .into(),
        source_branch: value["head"]["ref"]
            .as_str()
            .or(value["source_branch"].as_str())
            .unwrap_or("")
            .into(),
        target_branch: value["base"]["ref"]
            .as_str()
            .or(value["target_branch"].as_str())
            .unwrap_or("")
            .into(),
        head_sha: value["head"]["sha"]
            .as_str()
            .or(value["sha"].as_str())
            .filter(|s| super::writes::valid_sha(s))
            .map(String::from),
        web_url: link(
            value["html_url"].as_str().or(value["web_url"].as_str()),
            repo,
        )
        .unwrap_or_else(|| {
            format!(
                "{}/{}/{}",
                repo.web_url,
                if repo.provider != Provider::Gitlab {
                    "pull"
                } else {
                    "-/merge_requests"
                },
                number
            )
        }),
        repository_url: repo.web_url.clone(),
        updated_at: optional(value, "updated_at"),
        draft: value["draft"].as_bool().unwrap_or(false),
        body: limited(
            value,
            if repo.provider != Provider::Gitlab {
                "body"
            } else {
                "description"
            },
            100_000,
        ),
    })
}
pub async fn requests(
    reader: &Reader,
    repo: &Repository,
    state: &str,
    number: u32,
) -> Result<Page<PullRequest>, String> {
    let mut query = pagination(number)?;
    if !["open", "closed", "all"].contains(&state) {
        return Err("请求状态筛选无效".into());
    }
    query.push((
        "state",
        if repo.provider == Provider::Gitlab && state == "open" {
            "opened".into()
        } else {
            state.into()
        },
    ));
    query.push((
        "sort",
        if repo.provider != Provider::Gitlab {
            "updated".into()
        } else {
            "desc".into()
        },
    ));
    if repo.provider == Provider::Gitlab {
        query.push(("order_by", "updated_at".into()));
    }
    let response = reader
        .get(
            &format!(
                "{}/{}",
                repo.api_path(),
                if repo.provider != Provider::Gitlab {
                    "pulls"
                } else {
                    "merge_requests"
                }
            ),
            &query,
        )
        .await?;
    page(response, number, |v| summary(repo, v))
}
pub async fn detail(
    reader: &Reader,
    repo: &Repository,
    number: u64,
) -> Result<PullRequest, String> {
    summary(
        repo,
        &reader.get(&repo.request_path(number)?, &[]).await?.value,
    )
}
pub async fn checks(
    reader: &Reader,
    repo: &Repository,
    number: u64,
    p: u32,
) -> Result<Page<Check>, String> {
    let query = pagination(p)?;
    let request_path = repo.request_path(number)?;
    if repo.provider == Provider::Gitlab {
        return page(
            reader
                .get(&format!("{request_path}/pipelines"), &query)
                .await?,
            p,
            |v| {
                Ok(Check {
                    id: text_id(v),
                    name: format!("流水线 #{}", v["id"]),
                    status: text(v, "status"),
                    conclusion: optional(v, "status"),
                    url: link(v["web_url"].as_str(), repo),
                })
            },
        );
    }
    let request = reader.get(&request_path, &[]).await?.value;
    let sha = request["head"]["sha"]
        .as_str()
        .filter(|v| v.len() >= 7 && v.len() <= 64 && v.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("合并请求缺少有效的最新提交编号")?;
    let path = format!("{}/commits/{sha}", repo.api_path());
    if repo.provider == Provider::Gitee {
        return page(
            reader
                .get(&format!("{}/statuses/{sha}", repo.api_path()), &query)
                .await?,
            p,
            |v| {
                Ok(Check {
                    id: text_id(v),
                    name: text(v, "context"),
                    status: text(v, "state"),
                    conclusion: optional(v, "state"),
                    url: link(v["target_url"].as_str(), repo),
                })
            },
        );
    }
    let checks_path = format!("{path}/check-runs");
    let statuses_path = format!("{path}/statuses");
    let (runs, statuses) = tokio::try_join!(
        reader.get(&checks_path, &query),
        reader.get(&statuses_path, &query)
    )?;
    let has_next = runs.has_next || statuses.has_next;
    let mut items = array(&runs.value["check_runs"])?
        .iter()
        .map(|v| Check {
            id: format!("check:{}", text_id(v)),
            name: text(v, "name"),
            status: text(v, "status"),
            conclusion: optional(v, "conclusion"),
            url: link(v["html_url"].as_str(), repo),
        })
        .collect::<Vec<_>>();
    items.extend(array(&statuses.value)?.iter().map(|v| Check {
        id: format!("status:{}", text_id(v)),
        name: text(v, "context"),
        status: text(v, "state"),
        conclusion: optional(v, "state"),
        url: link(v["target_url"].as_str(), repo),
    }));
    Ok(Page {
        items,
        page: p,
        has_next,
    })
}
fn text_id(value: &Value) -> String {
    value["id"]
        .as_str()
        .map(String::from)
        .unwrap_or_else(|| value["id"].to_string())
}
pub async fn comments(
    reader: &Reader,
    repo: &Repository,
    number: u64,
    p: u32,
    kind: &str,
) -> Result<Page<Comment>, String> {
    let request = repo.request_path(number)?;
    let query = pagination(p)?;
    let path = match (repo.provider, kind) {
        (Provider::Github, "discussion") => format!("{}/issues/{number}/comments", repo.api_path()),
        (Provider::Github, "reviews") => format!("{request}/reviews"),
        (Provider::Github, "inline") => format!("{request}/comments"),
        (Provider::Gitee, "discussion") => format!("{request}/comments"),
        (Provider::Gitlab, "discussion") => format!("{request}/notes"),
        _ => return Err("此服务不支持该评审类型".into()),
    };
    page(reader.get(&path, &query).await?, p, |v| {
        Ok(Comment {
            id: text_id(v),
            author: v["user"]["login"]
                .as_str()
                .or(v["author"]["username"].as_str())
                .unwrap_or("未知用户")
                .into(),
            body: limited(v, "body", 100_000),
            created_at: optional(v, "created_at").or(optional(v, "submitted_at")),
            url: link(v["html_url"].as_str().or(v["web_url"].as_str()), repo),
            path: optional(v, "path").or(optional(&v["position"], "new_path")),
            line: v["line"].as_u64().or(v["position"]["new_line"].as_u64()),
            kind: if v["system"].as_bool() == Some(true) {
                "system".into()
            } else {
                kind.into()
            },
            state: optional(v, "state"),
        })
    })
}
pub async fn files(
    reader: &Reader,
    repo: &Repository,
    number: u64,
    p: u32,
) -> Result<Page<ChangedFile>, String> {
    let query = pagination(p)?;
    let path = format!(
        "{}/{}",
        repo.request_path(number)?,
        if repo.provider != Provider::Gitlab {
            "files"
        } else {
            "diffs"
        }
    );
    page(reader.get(&path, &query).await?, p, |v| {
        let raw = v[if repo.provider != Provider::Gitlab {
            "patch"
        } else {
            "diff"
        }]
        .as_str();
        let truncated = raw.is_none()
            || raw.is_some_and(|s| s.len() > 200_000)
            || v["collapsed"].as_bool() == Some(true)
            || v["too_large"].as_bool() == Some(true);
        Ok(ChangedFile {
            path: text(
                v,
                if repo.provider != Provider::Gitlab {
                    "filename"
                } else {
                    "new_path"
                },
            ),
            previous_path: optional(v, "previous_filename").or(optional(v, "old_path")),
            status: if repo.provider != Provider::Gitlab {
                text(v, "status")
            } else if v["deleted_file"].as_bool() == Some(true) {
                "removed".into()
            } else if v["new_file"].as_bool() == Some(true) {
                "added".into()
            } else if v["renamed_file"].as_bool() == Some(true) {
                "renamed".into()
            } else {
                "modified".into()
            },
            additions: v["additions"].as_u64(),
            deletions: v["deletions"].as_u64(),
            patch: raw.map(|s| s.chars().take(200_000).collect()),
            truncated,
        })
    })
}
