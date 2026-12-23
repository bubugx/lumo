//! One viewer per unlocked desktop. A pairing never stores frames or input.
use super::{
    access::{desktop_unlocked, Access},
    transport::Config,
    AppHandle, Emitter,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    hash::{DefaultHasher, Hasher},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;

#[cfg(target_os = "macos")]
#[path = "screen/macos.rs"]
mod platform;
#[cfg(windows)]
#[path = "screen/windows.rs"]
mod platform;
#[cfg(not(any(target_os = "macos", windows)))]
mod platform {
    pub(super) fn ready() -> Result<(), String> {
        Err("这台电脑暂不支持远程桌面".into())
    }
    pub(super) fn dimensions() -> Result<(u32, u32), String> {
        Err("无法读取屏幕".into())
    }
    pub(super) fn capture(_: (u32, u32)) -> Result<Vec<u8>, String> {
        Err("无法读取屏幕".into())
    }
    pub(super) fn input(_: super::Input, _: (u32, u32)) -> Result<(), String> {
        ready()
    }
}

const IDLE: Duration = Duration::from_secs(15);
const CLOSED: &str = "远程桌面已关闭，请重新连接";
const CHANGED: &str = "桌面画面已变化，请核对后重试";

#[derive(Deserialize, Debug)]
enum Key {
    Enter,
    Escape,
    Backspace,
    Tab,
    ArrowUp,
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    Space,
    SwitchApp,
    Copy,
    Paste,
    SelectAll,
    Undo,
}
#[derive(Deserialize, Debug)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Input {
    Click {
        x: f64,
        y: f64,
    },
    Double {
        x: f64,
        y: f64,
    },
    Right {
        x: f64,
        y: f64,
    },
    Move {
        x: f64,
        y: f64,
    },
    Drag {
        x: f64,
        y: f64,
        to_x: f64,
        to_y: f64,
    },
    Scroll {
        delta: i32,
    },
    Text {
        text: String,
    },
    Key {
        key: Key,
    },
}
impl Input {
    fn parse(value: &Value) -> Result<Self, String> {
        let input = Self::deserialize(value).map_err(|_| "不支持的桌面操作")?;
        let point = |x: &f64, y: &f64| (0.0..=1.0).contains(x) && (0.0..=1.0).contains(y);
        let valid = match &input {
            Self::Click { x, y }
            | Self::Double { x, y }
            | Self::Right { x, y }
            | Self::Move { x, y } => point(x, y),
            Self::Drag { x, y, to_x, to_y } => point(x, y) && point(to_x, to_y),
            Self::Scroll { delta } => (1..=10).contains(&delta.unsigned_abs()),
            Self::Text { text } => {
                (1..=256).contains(&text.chars().count()) && !text.chars().any(char::is_control)
            }
            Self::Key { .. } => true,
        };
        valid
            .then_some(input)
            .ok_or_else(|| "坐标、滚动距离或文字超出范围".into())
    }
}

#[derive(Default, Clone)]
pub(super) struct Control(Arc<Mutex<Option<View>>>);

struct View {
    id: String,
    connection: String,
    channel: String,
    last: Instant,
    capturing: bool,
    size: (u32, u32),
    hash: Option<u64>,
    revision: String,
    previous: Option<(String, Instant)>,
    last_input: Option<Instant>,
}

impl View {
    fn matches(&self, c: &Config, args: &Value) -> bool {
        self.connection == c.connection_id
            && self.channel == c.channel
            && args["id"] == self.id
            && self.last.elapsed() < IDLE
    }
    fn accepts(&self, rev: &Value, size: (u32, u32)) -> bool {
        // A new frame can be in flight while the user clicks the preceding one.
        self.size == size
            && self.hash.is_some()
            && self.last.elapsed() < Duration::from_secs(4)
            && (rev == &self.revision
                || self
                    .previous
                    .as_ref()
                    .is_some_and(|(prev, at)| rev == prev && at.elapsed() < Duration::from_secs(1)))
    }
}

fn status(app: &AppHandle, id: &str, sharing: bool) {
    let _ = app.emit_to(
        "main",
        "remote-screen-status",
        json!({"connectionId":id,"sharing":sharing}),
    );
}
impl Control {
    pub(super) fn clear(&self, channel: Option<&str>) {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if channel.is_none_or(|name| guard.as_ref().is_some_and(|v| name == v.channel)) {
            *guard = None;
        }
    }
    pub(super) fn disconnect(&self, app: &AppHandle, c: &Config) {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if guard
            .as_ref()
            .is_some_and(|v| v.connection == c.connection_id)
        {
            *guard = None;
            status(app, &c.connection_id, false);
        }
    }
    fn expire(&self, app: AppHandle, id: String) {
        let control = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut delay = IDLE;
            loop {
                tokio::time::sleep(delay).await;
                let mut guard = control.0.lock().unwrap_or_else(|e| e.into_inner());
                let Some(view) = guard.as_ref().filter(|v| v.id == id) else {
                    return;
                };
                delay = IDLE.saturating_sub(view.last.elapsed());
                if delay.is_zero() {
                    status(&app, &view.connection, false);
                    *guard = None;
                    return;
                }
            }
        });
    }
}

fn scaled((width, height): (u32, u32)) -> (u32, u32) {
    let scale = (1440.0 / width as f64).min(1000.0 / height as f64).min(1.);
    let round = |n| ((n as f64 * scale).round() as u32).max(1);
    (round(width), round(height))
}

fn jpeg(rgb: &[u8], (w, h): (u32, u32)) -> Result<String, String> {
    let mut bytes = Vec::new();
    for quality in [72, 46, 24, 10] {
        bytes.clear();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, quality)
            .encode(rgb, w, h, image::ExtendedColorType::Rgb8)
            .map_err(|_| "桌面画面编码失败")?;
        if bytes.len() <= 240_000 {
            return Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)));
        }
    }
    Err("桌面画面过大，请重试".into())
}

fn ready() -> Result<(u32, u32), String> {
    if !desktop_unlocked() {
        return Err("电脑已锁定或不在当前登录桌面".into());
    }
    platform::ready()?;
    let size = platform::dimensions()?;
    if size.0 == 0 || size.1 == 0 {
        return Err("主屏幕不可用".into());
    }
    Ok(size)
}

#[tauri::command]
pub async fn remote_screen_check(
    window: super::Webview,
    relay: super::State<'_, super::Relay>,
    access_id: String,
) -> Result<(), String> {
    super::access::ensure_main(&window)?;
    let access = relay.0.lock().await.require_access(&access_id)?;
    ready()?;
    access.ensure_active()
}

pub(super) async fn dispatch(
    app: AppHandle,
    c: Config,
    access: Access,
    peer: tokio::sync::watch::Receiver<()>,
    body: &Value,
) -> Result<Value, String> {
    let method = body["method"].as_str().unwrap_or_default().to_owned();
    let args = body["args"].clone();
    tauri::async_runtime::spawn_blocking(move || handle(&app, &c, &access, &peer, &method, &args))
        .await
        .map_err(|_| "远程桌面任务中断")?
}

fn handle(
    app: &AppHandle,
    c: &Config,
    access: &Access,
    peer: &tokio::sync::watch::Receiver<()>,
    method: &str,
    args: &Value,
) -> Result<Value, String> {
    let live = || access.active() && peer.has_changed().is_ok();
    let lock = || access.screen.0.lock().unwrap_or_else(|e| e.into_inner());
    let (id, old_hash, size) = {
        let mut guard = lock();
        if !live() {
            return Err(CLOSED.into());
        }
        if method == "remote_screen_open" {
            if let Some(other) = guard.as_ref() {
                if other.last.elapsed() < IDLE {
                    return Err("已有一台设备正在控制电脑，请先退出".into());
                }
                status(app, &other.connection, false);
            }
            let size = ready()?;
            let id = Uuid::new_v4().to_string();
            *guard = Some(View {
                id: id.clone(),
                connection: c.connection_id.clone(),
                channel: c.channel.clone(),
                size,
                capturing: true,
                last: Instant::now(),
                revision: String::new(),
                previous: None,
                hash: None,
                last_input: None,
            });
            status(app, &c.connection_id, true);
            access.screen.expire(app.clone(), id.clone());
            (id, None, size)
        } else {
            let view = guard
                .as_mut()
                .filter(|v| v.matches(c, args))
                .ok_or(CLOSED)?;
            if method == "remote_screen_close" {
                *guard = None;
                status(app, &c.connection_id, false);
                return Ok(json!({"ok":true}));
            }
            let size = match ready() {
                Ok(size) => size,
                Err(err) => {
                    *guard = None;
                    status(app, &c.connection_id, false);
                    return Err(err);
                }
            };
            if method == "remote_screen_input" {
                let action = Input::parse(&args["action"])?;
                if !view.accepts(&args["revision"], size) {
                    return Err(CHANGED.into());
                }
                if view
                    .last_input
                    .is_some_and(|t| t.elapsed() < Duration::from_millis(25))
                {
                    return Err("操作过快，请稍后重试".into());
                }
                if !live() {
                    return Err(CLOSED.into());
                }
                view.last_input = (!matches!(action, Input::Move { .. })).then(Instant::now);
                platform::input(action, size)?;
                return Ok(json!({"ok":true}));
            }
            if method != "remote_screen_frame" {
                return Err("不支持的桌面请求".into());
            }
            if view.capturing || view.last.elapsed() < Duration::from_millis(180) {
                return Ok(Value::Null);
            }
            view.capturing = true;
            let same = size == view.size && args["revision"] == view.revision;
            (view.id.clone(), view.hash.filter(|_| same), size)
        }
    };
    // Capture and encode outside the lock so a local stop never waits for JPEG compression.
    let target = scaled(size);
    let capture = (|| {
        let pixels = platform::capture(target)?;
        let mut hasher = DefaultHasher::new();
        hasher.write(&pixels);
        let hash = hasher.finish();
        let image = if Some(hash) == old_hash {
            None
        } else {
            Some(jpeg(&pixels, target)?)
        };
        if !live() || ready()? != size {
            return Err(CHANGED.to_string());
        }
        Ok((hash, image))
    })();
    let mut guard = lock();
    let view = guard
        .as_mut()
        .filter(|v| v.id == id && live())
        .ok_or(CLOSED)?;
    let (hash, image) = match capture {
        Ok(result) => result,
        Err(err) => {
            *guard = None;
            status(app, &c.connection_id, false);
            return Err(err);
        }
    };
    view.capturing = false;
    view.last = Instant::now();
    let Some(image) = image else {
        return Ok(Value::Null);
    };
    view.previous =
        (view.size == size && view.hash.is_some()).then(|| (view.revision.clone(), Instant::now()));
    view.revision = Uuid::new_v4().to_string();
    view.hash = Some(hash);
    view.size = size;
    Ok(json!({"id":id,"width":target.0,"height":target.1,"revision":view.revision,"image":image}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepted_gestures_are_bounded_and_typed() {
        for action in [
            json!({"kind":"click","x":0,"y":1}),
            json!({"kind":"scroll","delta":-10}),
            json!({"kind":"drag","x":0.1,"y":0.2,"toX":0.4,"toY":0.9}),
            json!({"kind":"key","key":"SwitchApp"}),
            json!({"kind":"text","text":"好🙂".repeat(128)}),
        ] {
            Input::parse(&action).unwrap();
        }
        for action in [
            json!({"kind":"right","x":1.1,"y":1}),
            json!({"kind":"scroll","delta":-11}),
            json!({"kind":"drag","x":0.1,"y":0.2,"toX":0.4,"toY":-1}),
            json!({"kind":"key","key":"Unknown"}),
            json!({"kind":"text","text":"a".repeat(257)}),
            json!({"kind":"text","text":"line\n"}),
            json!({"kind":"text","text":""}),
        ] {
            assert!(Input::parse(&action).is_err());
        }
    }

    #[test]
    fn dimensions_and_jpeg_stay_within_the_viewer_limits() {
        assert_eq!(scaled((3840, 2160)), (1440, 810));
        assert_eq!(scaled((1080, 1920)), (563, 1000));
        assert_eq!(scaled((800, 600)), (800, 600));
        let rgb = vec![48; 160 * 90 * 3];
        let data = jpeg(&rgb, (160, 90)).unwrap();
        let decoded = STANDARD
            .decode(data.strip_prefix("data:image/jpeg;base64,").unwrap())
            .unwrap();
        assert!(decoded.len() <= 240_000);
        let decoded = image::load_from_memory(&decoded).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (160, 90));
    }
    #[test]
    fn only_the_current_viewer_can_use_recent_frames_at_the_same_resolution() {
        let c = Config {
            connection_id: "a".into(),
            channel: "mobile".into(),
            server: String::new(),
            room: String::new(),
            token: String::new(),
            key: None,
        };
        let size = (1920, 1080);
        let mut view = View {
            connection: "a".into(),
            channel: "mobile".into(),
            id: "viewer".into(),
            size,
            revision: "now".into(),
            previous: Some(("last".into(), Instant::now())),
            hash: Some(99),
            last: Instant::now(),
            capturing: false,
            last_input: None,
        };
        let args = json!({"id":"viewer"});
        assert!(view.matches(&c, &args));
        assert!(!view.matches(
            &Config {
                connection_id: "b".into(),
                ..c.clone()
            },
            &args
        ));
        assert!(!view.matches(&c, &json!({"id":"old"})));
        assert!(view.accepts(&json!("now"), size));
        assert!(view.accepts(&json!("last"), size));
        assert!(!view.accepts(&json!("other"), size));
        assert!(!view.accepts(&json!("now"), (800, 600)));
        view.previous = Some(("last".into(), Instant::now() - Duration::from_secs(2)));
        assert!(!view.accepts(&json!("last"), size));
        view.last = Instant::now() - IDLE;
        assert!(!view.matches(&c, &args));
        assert!(!view.accepts(&json!("now"), size));
    }
}
