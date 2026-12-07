use super::{Action, Provider, Repository};
use crate::plugin_git::forge::http::WriteFailure;
use reqwest::Method;
use serde_json::{json, Value};
#[derive(Debug)]
pub struct Confirmed {
    pub id: String,
    pub number: u64,
    pub url: String,
}
pub fn request(repo: &Repository, action: &Action) -> Result<(Method, String, Value), String> {
    let github = repo.provider != Provider::Gitlab;
    let base = repo.api_path();
    Ok(match action {
        Action::Create {
            title,
            body,
            source,
            target,
            draft,
        } => (
            Method::POST,
            format!("{base}/{}", if github { "pulls" } else { "merge_requests" }),
            if github {
                json!({"title":title,"body":body,"head":source,"base":target,"draft":draft})
            } else {
                json!({"title":if *draft && !title.starts_with("Draft:") {format!("Draft: {title}")} else {title.clone()},"description":body,"source_branch":source,"target_branch":target})
            },
        ),
        Action::Comment { number, body } => (
            Method::POST,
            if repo.provider == Provider::Gitee {
                format!("{}/comments", repo.request_path(*number)?)
            } else if github {
                format!("{base}/issues/{number}/comments")
            } else {
                format!("{}/notes", repo.request_path(*number)?)
            },
            json!({"body":body}),
        ),
        Action::Review {
            number,
            head,
            decision,
            body,
            ..
        } => (
            Method::POST,
            format!(
                "{}/{}",
                repo.request_path(*number)?,
                if github { "reviews" } else { "approve" }
            ),
            if github {
                json!({"commit_id":head,"event": match decision.as_str() {"approve"=>"APPROVE","request_changes"=>"REQUEST_CHANGES",_=>"COMMENT"},"body":body})
            } else {
                json!({"sha":head})
            },
        ),
        Action::Merge {
            number,
            head,
            method,
            ..
        } => (
            Method::PUT,
            format!("{}/merge", repo.request_path(*number)?),
            if github {
                json!({"sha":head,"merge_method":method})
            } else {
                json!({"sha":head,"auto_merge":false,"should_remove_source_branch":false})
            },
        ),
    })
}
fn id(value: &Value) -> Option<String> {
    value.as_u64().filter(|n| *n > 0).map(|n| n.to_string())
}
pub fn request_url(repo: &Repository, number: u64) -> String {
    format!(
        "{}/{}/{number}",
        repo.web_url,
        if repo.provider != Provider::Gitlab {
            "pull"
        } else {
            "-/merge_requests"
        }
    )
}
pub fn verify(
    repo: &Repository,
    action: &Action,
    account: &str,
    value: &Value,
) -> Result<Confirmed, WriteFailure> {
    let github = repo.provider != Provider::Gitlab;
    let invalid = || WriteFailure::uncertain("平台响应与已确认的仓库、操作或版本不一致");
    let n = value[if github { "number" } else { "iid" }].as_u64();
    let expected_number = action.number();
    let url_field = if github { "html_url" } else { "web_url" };
    let (number, remote_id, url) = match action {
        Action::Create { source, target, .. } => {
            let number = n
                .filter(|n| *n > 0 && *n <= 9_007_199_254_740_991)
                .ok_or_else(invalid)?;
            let url = request_url(repo, number);
            let actual_source = if github {
                value["head"]["ref"].as_str()
            } else {
                value["source_branch"].as_str()
            };
            if value[url_field].as_str() != Some(url.as_str())
                || actual_source != Some(source.as_str())
            {
                return Err(invalid());
            }
            let actual_target = if github {
                value["base"]["ref"].as_str()
            } else {
                value["target_branch"].as_str()
            };
            if actual_target != Some(target.as_str()) {
                return Err(invalid());
            }
            (number, id(&value["id"]).ok_or_else(invalid)?, url)
        }
        Action::Comment { body, .. } => {
            let number = expected_number.unwrap();
            let remote_id = id(&value["id"]).ok_or_else(invalid)?;
            if value["body"].as_str() != Some(body.as_str()) {
                return Err(invalid());
            }
            if repo.provider == Provider::Gitee {
                // Gitee does not use GitHub's issuecomment anchors. Verify the
                // returned link belongs to this PR, and preserve its own
                // fragment instead of manufacturing a GitHub-style URL.
                let raw = value["html_url"].as_str().ok_or_else(invalid)?;
                let actual = reqwest::Url::parse(raw).map_err(|_| invalid())?;
                let expected =
                    reqwest::Url::parse(&request_url(repo, number)).map_err(|_| invalid())?;
                if actual.origin() != expected.origin()
                    || actual.path() != expected.path()
                    || actual.query().is_some()
                    || !actual.username().is_empty()
                    || actual.password().is_some()
                {
                    return Err(invalid());
                }
                return Ok(Confirmed {
                    id: remote_id,
                    number,
                    url: actual.into(),
                });
            }
            let url = if github {
                format!("{}#issuecomment-{remote_id}", request_url(repo, number))
            } else {
                format!("{}#note_{remote_id}", request_url(repo, number))
            };
            if github
                && value[url_field].as_str() != Some(url.as_str())
                && value[url_field].as_str()
                    != Some(
                        format!("{}/issues/{number}#issuecomment-{remote_id}", repo.web_url)
                            .as_str(),
                    )
            {
                return Err(invalid());
            }
            (number, remote_id, url)
        }
        Action::Review { head, decision, .. } => {
            let number = expected_number.unwrap();
            if github {
                let remote_id = id(&value["id"]).ok_or_else(invalid)?;
                let expected_state = match decision.as_str() {
                    "approve" => "APPROVED",
                    "request_changes" => "CHANGES_REQUESTED",
                    _ => "COMMENTED",
                };
                let url = format!(
                    "{}#pullrequestreview-{remote_id}",
                    request_url(repo, number)
                );
                if value["commit_id"].as_str() != Some(head.as_str())
                    || value["state"].as_str() != Some(expected_state)
                    || value[url_field].as_str() != Some(url.as_str())
                {
                    return Err(invalid());
                }
                (number, remote_id, url)
            } else {
                if n != Some(number)
                    || !value["approved_by"].as_array().is_some_and(|users| {
                        users
                            .iter()
                            .any(|u| u["user"]["username"].as_str() == Some(account))
                    })
                {
                    return Err(invalid());
                }
                (
                    number,
                    id(&value["id"]).ok_or_else(invalid)?,
                    request_url(repo, number),
                )
            }
        }
        Action::Merge { .. } => {
            let number = expected_number.unwrap();
            let url = request_url(repo, number);
            if github {
                if value["merged"].as_bool() == Some(false) {
                    return Err(WriteFailure::rejected(
                        "平台未执行合并，请检查分支保护、审批和必需检查",
                    ));
                }
                let sha = value["sha"]
                    .as_str()
                    .filter(|s| super::valid_sha(s))
                    .ok_or_else(invalid)?;
                if value["merged"].as_bool() != Some(true) {
                    return Err(invalid());
                }
                (number, sha.to_string(), url)
            } else {
                if n != Some(number)
                    || value["state"].as_str() != Some("merged")
                    || value[url_field].as_str() != Some(url.as_str())
                {
                    return Err(invalid());
                }
                (number, id(&value["id"]).ok_or_else(invalid)?, url)
            }
        }
    };
    Ok(Confirmed {
        id: remote_id,
        number,
        url,
    })
}

#[cfg(test)]
mod provider_tests {
    use super::*;
    #[test]
    fn gitee_comment_links_keep_platform_anchors_and_reject_other_requests() {
        let repo = Repository::parse("https://gitee.com/acme/app").unwrap();
        let action = Action::Comment {
            number: 7,
            body: "讨论".into(),
        };
        let value =
            json!({"id":88,"body":"讨论","html_url":"https://gitee.com/acme/app/pull/7#note_88"});
        let confirmed = verify(&repo, &action, "alice", &value).unwrap();
        assert_eq!(confirmed.url, "https://gitee.com/acme/app/pull/7#note_88");
        for url in [
            "https://gitee.com/acme/app/pull/8#note_88",
            "https://evil.test/acme/app/pull/7#note_88",
            "https://user:pass@gitee.com/acme/app/pull/7",
            "https://gitee.com/acme/app/pull/7?redirect=evil",
        ] {
            let mut wrong = value.clone();
            wrong["html_url"] = json!(url);
            assert!(verify(&repo, &action, "alice", &wrong).is_err(), "{url}");
        }
        let mut wrong = value;
        wrong["body"] = json!("不是原评论");
        assert!(verify(&repo, &action, "alice", &wrong).is_err());
    }
}
