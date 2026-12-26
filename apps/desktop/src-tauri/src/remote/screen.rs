//! One viewer per unlocked desktop. A pairing never stores frames or input.
use super::{
    access::{desktop_unlocked, Access},
    transport::{self, Config},
    AppHandle, Emitter,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;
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
    pub(super) fn displays() -> Result<Vec<super::Display>, String> {
        Err("无法读取屏幕".into())
    }
    pub(super) fn capture(_: &super::Display, _: (u32, u32)) -> Result<Vec<u8>, String> {
        Err("无法读取屏幕".into())
    }
    pub(super) fn input(_: super::Input, _: &super::Display) -> Result<(), String> {
        ready()
    }
}

const IDLE: Duration = Duration::from_secs(15);
const RECENT_REVISION: Duration = Duration::from_secs(1);
const MIN_CAPTURE_INTERVAL: Duration = Duration::from_millis(85);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct Display {
    id: String,
    #[serde(skip)]
    origin: (i32, i32),
    #[serde(skip)]
    size: (u32, u32),
    primary: bool,
}

fn selected_display<'a>(displays: &'a [Display], id: Option<&str>) -> &'a Display {
    // The list starts with the primary display. If the selected display
    // was unplugged, return to the primary display.
    displays
        .iter()
        .find(|display| Some(display.id.as_str()) == id)
        .unwrap_or(&displays[0])
}
const CLOSED: &str = "远程桌面已关闭，请重新连接";
pub(super) const UNAUTHORIZED: &str = "本机未授权远程桌面";
const CHANGED: &str = "桌面画面已变化，请核对后重试";
const RETRY_FRAME: &str = "桌面画面暂时无法更新";
const SECURE_INPUT: &str = "Mac 正在接收安全输入，远程桌面已暂停";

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
        x: Option<f64>,
        y: Option<f64>,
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
            Self::Scroll { delta, x, y } => {
                (1..=10).contains(&delta.unsigned_abs())
                    && match (x, y) {
                        (None, None) => true,
                        (Some(x), Some(y)) => point(x, y),
                        _ => false,
                    }
            }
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
    viewer: Option<String>,
    connection: String,
    channel: String,
    last: Instant,
    capturing: bool,
    capture_started: Instant,
    displays: Vec<Display>,
    display: Display,
    frame_width: u32,
    pixels: Option<Arc<Vec<u8>>>,
    revision: String,
    previous: VecDeque<(String, Instant)>,
    last_input: Option<Instant>,
    protection_epoch: u64,
}

impl View {
    fn matches(&self, c: &Config, args: &Value) -> bool {
        self.connection == c.connection_id
            && self.channel == c.channel
            && args["id"] == self.id
            && self.last.elapsed() < IDLE
    }
    fn accepts(&self, rev: &Value, display: &Display) -> bool {
        // A new frame can be in flight while the user clicks the preceding one.
        self.display == *display
            && self.pixels.is_some()
            && self.last.elapsed() < Duration::from_secs(4)
            && (rev == &self.revision
                || self
                    .previous
                    .iter()
                    .any(|(prev, at)| rev == prev && at.elapsed() < RECENT_REVISION))
    }
}

fn status(app: &AppHandle, id: &str, sharing: bool) {
    let _ = app.emit_to(
        "main",
        "remote-screen-status",
        json!({"connectionId":id,"sharing":sharing}),
    );
}

fn pause_for_secure_input(slot: &mut Option<View>) -> Option<&str> {
    // Until the first frame arrives the viewer has no id to close.
    slot.take_if(|view| !view.capturing && view.revision.is_empty());
    let view = slot.as_mut()?;
    view.protection_epoch = view.protection_epoch.wrapping_add(1);
    view.previous.clear();
    view.pixels.take().map(|_| view.connection.as_str())
}

fn pause_sharing(app: &AppHandle, slot: &mut Option<View>) {
    if let Some(connection) = pause_for_secure_input(slot) {
        status(app, connection, false);
    }
}

impl Control {
    fn set_permission<T>(
        &self,
        channel: &str,
        enabled: bool,
        persist: impl FnOnce() -> Result<T, String>,
    ) -> Result<(T, Option<String>), String> {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let result = persist()?;
        let stopped = if enabled {
            None
        } else {
            slot.take_if(|view| view.channel == channel)
                .map(|view| view.connection)
        };
        Ok((result, stopped))
    }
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

fn scaled((width, height): (u32, u32), max_width: u32) -> (u32, u32) {
    let scale = (max_width as f64 / width as f64)
        .min(1000.0 / height as f64)
        .min(1.);
    let round = |n| ((n as f64 * scale).round() as u32).max(1);
    (round(width), round(height))
}

fn jpeg(rgb: &[u8], (w, h): (u32, u32), compact: bool) -> Result<String, String> {
    let mut bytes = Vec::new();
    let (qualities, target_bytes) = if compact {
        ([65, 45, 24, 10], 110_000)
    } else {
        ([72, 50, 28, 10], 180_000)
    };
    for quality in qualities {
        bytes.clear();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, quality)
            .encode(rgb, w, h, image::ExtendedColorType::Rgb8)
            .map_err(|_| "桌面画面编码失败")?;
        if bytes.len() <= target_bytes || (quality == 10 && bytes.len() <= 240_000) {
            return Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)));
        }
    }
    Err("桌面画面过大，请重试".into())
}

fn ready() -> Result<Vec<Display>, String> {
    if !desktop_unlocked() {
        return Err("电脑已锁定或不在当前登录桌面".into());
    }
    platform::ready()?;
    let mut displays = platform::displays()?;
    displays.retain(|display| display.size.0 > 0 && display.size.1 > 0);
    displays.sort_by(|a, b| (!a.primary, &a.id).cmp(&(!b.primary, &b.id)));
    if displays.is_empty() {
        return Err("没有可用的显示器".into());
    }
    displays.truncate(16);
    Ok(displays)
}

type Capture = Option<(Arc<Vec<u8>>, String)>;

fn checked_capture(
    method: &str,
    same_display: Result<bool, String>,
    interrupted: bool,
    capture: Result<Capture, String>,
) -> Result<Capture, String> {
    // A locked desktop ends the viewer even if secure input interrupted this frame.
    let same_display = same_display?;
    if interrupted {
        return Err(SECURE_INPUT.into());
    }
    match capture {
        Err(error) if error == SECURE_INPUT => Err(error),
        Ok(frame) if same_display => Ok(frame),
        _ if method == "remote_screen_frame" => Err(RETRY_FRAME.into()),
        _ if !same_display => Err(CHANGED.into()),
        result => result,
    }
}

#[tauri::command]
pub async fn remote_screen_check(window: super::Webview) -> Result<(), String> {
    super::access::ensure_main(&window)?;
    ready()?;
    Ok(())
}

#[tauri::command]
pub async fn remote_set_screen_permission(
    window: super::Webview,
    app: AppHandle,
    relay: super::State<'_, super::Relay>,
    channel: String,
    room: String,
    enabled: bool,
    access_id: Option<String>,
    phone_room: Option<String>,
    phone_channel: Option<String>,
) -> Result<&'static str, String> {
    super::access::ensure_main(&window)?;
    let channel = super::remote_channel(Some(channel))?;
    let assisted = channel.starts_with("assisted:");
    if access_id.is_some() != phone_room.is_some()
        || (phone_room.is_some() && !assisted)
        || phone_channel.as_deref().is_some_and(|channel| {
            phone_room.is_none() || !super::device_channel(channel, "mobile")
        })
    {
        return Err("手机只能管理协助配对的电脑".into());
    }
    let (control, authorizer) = {
        let state = relay.0.lock().await;
        let authorizer = access_id
            .as_deref()
            .map(|id| state.require_access(id))
            .transpose()?;
        (state.desktop.screen.clone(), authorizer)
    };
    tauri::async_runtime::spawn_blocking(move || {
        let (scope, stopped) = control.set_permission(&channel, enabled, || {
            if let Some(authorizer) = authorizer {
                authorizer.ensure_active()?;
                let phone = transport::saved(&app, phone_channel.as_deref().unwrap_or("mobile"))?;
                if phone["room"].as_str() != phone_room.as_deref()
                    || phone["trusted"] != true
                    || phone["revokePending"] == true
                    || !transport::screen_allowed(&phone)
                {
                    return Err("请先在电脑上允许当前手机控屏".into());
                }
            }
            let mut config = transport::saved(&app, &channel)?;
            let eligible_scope = match config.get("scope") {
                None => true,
                Some(value) => matches!(
                    value.as_str(),
                    Some("collaboration" | "collaboration_screen" | "screen" | "approval")
                ),
            };
            if config["room"] != room
                || config["trusted"] != true
                || (assisted && config["delegated"] != true)
                || config["revokePending"] == true
                || !eligible_scope
            {
                return Err("此电脑的配对已失效，请刷新设备列表".into());
            }
            let scope = if enabled {
                "collaboration_screen"
            } else {
                "collaboration"
            };
            if config["scope"] != scope {
                config["scope"] = json!(scope);
                let hub = app.state::<crate::Hub>();
                let root = hub.file.parent().ok_or("应用目录不可用")?;
                crate::credentials::write(
                    root,
                    &super::credential_key(&channel),
                    Some(&config.to_string()),
                )?;
            }
            Ok(scope)
        })?;
        if let Some(connection) = stopped {
            status(&app, &connection, false);
        }
        Ok(scope)
    })
    .await
    .map_err(|_| "桌面权限更新中断")?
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
    let (id, display, displays, frame_width, protection_epoch, old_pixels) = {
        let mut guard = lock();
        if !live() {
            return Err(CLOSED.into());
        }
        if !transport::screen_authorized(app, c) {
            return Err(UNAUTHORIZED.into());
        }
        if method == "remote_screen_open" {
            let viewer = args["viewer"]
                .as_str()
                .filter(|value| !value.is_empty() && value.len() <= 80);
            let displays = ready().inspect_err(|err| {
                if err == SECURE_INPUT {
                    pause_sharing(app, &mut guard);
                }
            })?;
            let display = selected_display(&displays, args["displayId"].as_str()).clone();
            let frame_width = args["maxWidth"].as_u64().unwrap_or(1440).clamp(640, 1440) as u32;
            if let Some(current) = guard.as_mut().filter(|view| view.last.elapsed() < IDLE) {
                if current.connection != c.connection_id
                    || current.channel != c.channel
                    || viewer.is_none()
                    || current.viewer.as_deref() != viewer
                {
                    return Err("已有一台设备正在控制电脑，请先退出".into());
                }
                if current.capturing {
                    return Err(RETRY_FRAME.into());
                }
                current.capturing = true;
                current.capture_started = Instant::now();
                current.frame_width = frame_width;
                (
                    current.id.clone(),
                    display,
                    displays,
                    frame_width,
                    current.protection_epoch,
                    None,
                )
            } else {
                if let Some(other) = guard.as_ref() {
                    status(app, &other.connection, false);
                }
                let id = Uuid::new_v4().to_string();
                *guard = Some(View {
                    id: id.clone(),
                    viewer: viewer.map(str::to_owned),
                    connection: c.connection_id.clone(),
                    channel: c.channel.clone(),
                    display: display.clone(),
                    displays: Vec::new(),
                    frame_width,
                    capturing: true,
                    capture_started: Instant::now(),
                    last: Instant::now(),
                    revision: String::new(),
                    previous: VecDeque::new(),
                    pixels: None,
                    last_input: None,
                    protection_epoch: 0,
                });
                access.screen.expire(app.clone(), id.clone());
                (id, display, displays, frame_width, 0, None)
            }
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
            let displays = match ready() {
                Ok(displays) => displays,
                Err(err) if err == SECURE_INPUT => {
                    pause_sharing(app, &mut guard);
                    return Err(err);
                }
                Err(err) => {
                    *guard = None;
                    status(app, &c.connection_id, false);
                    return Err(err);
                }
            };
            if method == "remote_screen_input" {
                let action = Input::parse(&args["action"])?;
                let display = selected_display(&displays, Some(&view.display.id));
                if !view.accepts(&args["revision"], display) {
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
                if let Err(err) = platform::input(action, display) {
                    if err == SECURE_INPUT {
                        pause_sharing(app, &mut guard);
                    }
                    return Err(err);
                }
                return Ok(json!({"ok":true}));
            }
            if method != "remote_screen_frame" {
                return Err("不支持的桌面请求".into());
            }
            if view.capturing {
                return Err(RETRY_FRAME.into());
            }
            let display = selected_display(
                &displays,
                args["displayId"].as_str().or(Some(&view.display.id)),
            )
            .clone();
            let same = display == view.display
                && displays == view.displays
                && args["revision"] == view.revision;
            if same
                && view.pixels.is_some()
                && view.capture_started.elapsed() < MIN_CAPTURE_INTERVAL
            {
                return Ok(Value::Null);
            }
            view.capturing = true;
            view.capture_started = Instant::now();
            (
                view.id.clone(),
                display,
                displays,
                view.frame_width,
                view.protection_epoch,
                view.pixels.as_ref().filter(|_| same).cloned(),
            )
        }
    };
    // Capture and encode outside the lock so a local stop never waits for JPEG compression.
    let target = scaled(display.size, frame_width);
    let capture = (|| {
        let pixels = platform::capture(&display, target)?;
        if old_pixels.as_deref() == Some(&pixels) {
            return Ok(None);
        }
        let image = jpeg(&pixels, target, frame_width <= 1080)?;
        Ok(Some((Arc::new(pixels), image)))
    })();
    let same_display = if !live() {
        Err(CLOSED.to_string())
    } else {
        ready().map(|current| current.contains(&display))
    };
    let mut guard = lock();
    let view = guard
        .as_mut()
        .filter(|v| v.id == id && live())
        .ok_or(CLOSED)?;
    view.capturing = false;
    let interrupted = view.protection_epoch != protection_epoch;
    let captured = match checked_capture(method, same_display, interrupted, capture) {
        Ok(result) => result,
        Err(err) if err == SECURE_INPUT => {
            pause_sharing(app, &mut guard);
            return Err(err);
        }
        Err(err) if err == RETRY_FRAME => return Err(err),
        Err(err) => {
            *guard = None;
            status(app, &c.connection_id, false);
            return Err(err);
        }
    };
    view.last = Instant::now();
    let Some((pixels, image)) = captured else {
        return Ok(Value::Null);
    };
    let previous = std::mem::replace(&mut view.revision, Uuid::new_v4().to_string());
    if view.display != display {
        view.previous.clear();
    } else if view.pixels.is_some() {
        view.previous
            .retain(|(_, at)| at.elapsed() < RECENT_REVISION);
        if view.previous.len() == 8 {
            view.previous.pop_front();
        }
        view.previous.push_back((previous, Instant::now()));
    }
    if view.pixels.replace(pixels).is_none() {
        status(app, &c.connection_id, true);
    }
    view.display = display;
    view.displays = displays;
    Ok(json!({
        "id":id, "width":target.0, "height":target.1, "revision":view.revision, "image":image,
        "displayId":view.display.id, "displays":view.displays
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepted_gestures_are_bounded_and_typed() {
        for action in [
            json!({"kind":"click","x":0,"y":1}),
            json!({"kind":"scroll","delta":-10}),
            json!({"kind":"scroll","delta":3,"x":0.2,"y":0.7}),
            json!({"kind":"drag","x":0.1,"y":0.2,"toX":0.4,"toY":0.9}),
            json!({"kind":"key","key":"SwitchApp"}),
            json!({"kind":"text","text":"好🙂".repeat(128)}),
        ] {
            Input::parse(&action).unwrap();
        }
        for action in [
            json!({"kind":"right","x":1.1,"y":1}),
            json!({"kind":"scroll","delta":-11}),
            json!({"kind":"scroll","delta":1,"x":0.2}),
            json!({"kind":"scroll","delta":-1,"x":0.2,"y":1.5}),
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
        assert_eq!(scaled((3840, 2160), 1440), (1440, 810));
        assert_eq!(scaled((1080, 1920), 1440), (563, 1000));
        assert_eq!(scaled((800, 600), 1440), (800, 600));
        let rgb = vec![48; 160 * 90 * 3];
        let data = jpeg(&rgb, (160, 90), true).unwrap();
        let decoded = STANDARD
            .decode(data.strip_prefix("data:image/jpeg;base64,").unwrap())
            .unwrap();
        assert!(decoded.len() <= 240_000);
        let decoded = image::load_from_memory(&decoded).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (160, 90));
    }

    fn active_view() -> View {
        View {
            connection: "a".into(),
            channel: "mobile".into(),
            id: "viewer".into(),
            viewer: Some("request".into()),
            display: Display {
                id: "main".into(),
                origin: (0, 0),
                size: (1920, 1080),
                primary: true,
            },
            displays: Vec::new(),
            frame_width: 1440,
            revision: "now".into(),
            previous: VecDeque::from([
                ("earlier".into(), Instant::now()),
                ("last".into(), Instant::now()),
            ]),
            pixels: Some(Arc::new(vec![0])),
            last: Instant::now(),
            capturing: false,
            capture_started: Instant::now(),
            last_input: None,
            protection_epoch: 0,
        }
    }

    #[test]
    fn screen_permission_changes_release_only_the_selected_computers_view() {
        let control = Control::default();
        *control.0.lock().unwrap() = Some(View {
            channel: "assisted:b".into(),
            capturing: true,
            ..active_view()
        });
        assert_eq!(
            control
                .set_permission("assisted:c", false, || Ok(()))
                .unwrap(),
            ((), None)
        );
        assert!(control.0.lock().unwrap().is_some());
        assert!(control
            .set_permission("assisted:b", false, || Err::<(), _>("write failed".into()))
            .is_err());
        assert!(control.0.lock().unwrap().is_some());
        assert_eq!(
            control
                .set_permission("assisted:b", false, || Ok(()))
                .unwrap(),
            ((), Some("a".into()))
        );
        control
            .set_permission("assisted:b", true, || Ok(()))
            .unwrap();
        assert!(
            control.0.lock().unwrap().is_none(),
            "old requests cannot reuse the view"
        );
    }

    #[test]
    fn a_display_resize_cannot_mask_secure_input_during_capture() {
        for method in ["remote_screen_frame", "remote_screen_open"] {
            assert_eq!(
                checked_capture(method, Ok(false), false, Err(SECURE_INPUT.into())).unwrap_err(),
                SECURE_INPUT
            );
        }
        assert_eq!(
            checked_capture("remote_screen_frame", Ok(false), false, Ok(None)).unwrap_err(),
            RETRY_FRAME
        );
        assert_eq!(
            checked_capture("remote_screen_open", Ok(false), false, Ok(None)).unwrap_err(),
            CHANGED
        );
    }

    #[test]
    fn a_locked_desktop_ends_even_an_interrupted_capture() {
        let interrupted = |size| checked_capture("remote_screen_frame", size, true, Ok(None));
        let locked = "电脑已锁定或不在当前登录桌面";
        assert_eq!(interrupted(Err(locked.into())), Err(locked.into()));
        assert_eq!(interrupted(Ok(true)), Err(SECURE_INPUT.into()));
    }

    #[test]
    fn secure_input_pauses_active_viewers_and_releases_unpublished_first_frames() {
        let mut slot = Some(active_view());
        assert_eq!(pause_for_secure_input(&mut slot), Some("a"));
        assert_eq!(pause_for_secure_input(&mut slot), None);
        let view = slot.as_mut().unwrap();
        assert_eq!(view.protection_epoch, 2);
        assert!(!view.accepts(&json!("now"), &view.display));
        assert!(!view.accepts(&json!("earlier"), &view.display));
        view.revision = "resumed".into();
        view.pixels = Some(Arc::new(vec![0]));
        assert!(view.accepts(&json!("resumed"), &view.display));
        assert!(!view.accepts(&json!("earlier"), &view.display));

        let mut opening = Some(View {
            revision: String::new(),
            previous: VecDeque::new(),
            pixels: None,
            capturing: true,
            ..active_view()
        });
        assert_eq!(pause_for_secure_input(&mut opening), None);
        opening.as_mut().unwrap().capturing = false;
        assert_eq!(pause_for_secure_input(&mut opening), None);
        assert!(opening.is_none());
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
        let mut view = active_view();
        let display = view.display.clone();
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
        assert!(view.accepts(&json!("now"), &display));
        assert!(view.accepts(&json!("last"), &display));
        assert!(view.accepts(&json!("earlier"), &display));
        assert!(!view.accepts(&json!("other"), &display));
        let secondary = Display {
            id: "external".into(),
            origin: (-1920, 0),
            primary: false,
            ..display.clone()
        };
        assert!(!view.accepts(&json!("now"), &secondary));
        assert_eq!(
            selected_display(&[display.clone(), secondary.clone()], Some("external")),
            &secondary
        );
        assert_eq!(
            selected_display(&[display.clone()], Some("external")),
            &display
        );
        view.previous[1].1 = Instant::now() - Duration::from_secs(2);
        assert!(!view.accepts(&json!("last"), &display));
        view.last = Instant::now() - IDLE;
        assert!(!view.matches(&c, &args));
        assert!(!view.accepts(&json!("now"), &display));
    }
}
