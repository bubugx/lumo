//! WebView2 creation must not block the command or menu callback that pumps its messages.
use tauri::AppHandle;

// There is one pet per process. Keep lookup, creation and preference updates together
// so a second show or a hide cannot race a window that is still being constructed.
async fn dispatch(
    operation: impl FnOnce() -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    static GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let guard = GATE.lock().await;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        operation()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn show_pet(app: AppHandle) -> Result<(), String> {
    dispatch(move || crate::show_pet(app)).await
}

#[tauri::command]
pub(crate) async fn hide_pet(app: AppHandle) -> Result<(), String> {
    dispatch(move || crate::hide_pet(app)).await
}

#[cfg(test)]
mod tests {
    use super::dispatch;
    use std::sync::mpsc;

    #[tokio::test]
    async fn commands_leave_the_caller_thread_and_recover_after_creation_failure() {
        let caller = std::thread::current().id();
        let (finished, previous) = mpsc::channel();
        let (show, hide) = tokio::join!(
            biased;
            dispatch(move || {
                assert_ne!(std::thread::current().id(), caller);
                finished.send(()).unwrap();
                Err("creation failed".into())
            }),
            dispatch(move || {
                assert_ne!(std::thread::current().id(), caller);
                previous.try_recv().expect("hide overtook show");
                Ok(())
            })
        );
        assert_eq!(show.unwrap_err(), "creation failed");
        hide.unwrap();
    }
}
