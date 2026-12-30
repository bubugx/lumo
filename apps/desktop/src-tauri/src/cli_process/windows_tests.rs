use super::*;
use std::{fs, io::Write, os::windows::fs::OpenOptionsExt};

#[test]
#[ignore = "CLI query worker invoked by the batch launcher below"]
fn query_worker() {
    let Some(mode) = std::env::var_os("LUMO_TEST_QUERY_MODE") else {
        return;
    };
    // The marker can only be opened by the parent after this worker exits.
    let _marker = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .share_mode(0)
        .open("worker.lock")
        .unwrap();
    if mode == "limit" {
        let _ = std::io::stdout().write_all(&[b'x'; 8192]);
    }
    std::thread::sleep(Duration::from_secs(15));
}

#[tokio::test]
async fn failed_queries_reap_batch_workers_without_progress_markers() {
    for mode in ["timeout", "limit"] {
        let root = std::env::temp_dir().join(format!("Lumo 查询 {}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let launcher = root.join("query.cmd");
        fs::write(
            &launcher,
            "@echo off\r\n\"%LUMO_TEST_QUERY_EXE%\" --ignored --exact cli_process::windows_tests::query_worker --nocapture\r\n",
        )
        .unwrap();
        let mut cmd = Command::new(launcher);
        cmd.current_dir(&root)
            .env("LUMO_TEST_QUERY_EXE", std::env::current_exe().unwrap())
            .env("LUMO_TEST_QUERY_MODE", mode);
        let deadline = Duration::from_secs(4);
        let error = if mode == "limit" {
            output_with_limits(&mut cmd, deadline, 4096, 4096).await
        } else {
            output(&mut cmd, deadline).await
        }
        .unwrap_err();
        assert!(
            error.contains(if mode == "limit" {
                "大小限制"
            } else {
                "超时"
            }),
            "{error}"
        );
        let marker = root.join("worker.lock");
        assert!(marker.is_file(), "worker did not start: {mode}");
        timeout(Duration::from_secs(2), async {
            while fs::File::open(&marker).is_err() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("query left its worker holding the lock");
        fs::remove_dir_all(&root).unwrap();
    }
}
