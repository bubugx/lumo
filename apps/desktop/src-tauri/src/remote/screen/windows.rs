use super::{Display, Input, Key};
use std::{mem::size_of, ptr::null_mut};
use windows_sys::Win32::{
    Foundation::{LPARAM, RECT},
    Graphics::Gdi::*,
    UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

pub(super) fn ready() -> Result<(), String> {
    // Windows enforces input permissions per destination when SendInput runs.
    Ok(())
}

pub(super) fn displays() -> Result<Vec<Display>, String> {
    unsafe extern "system" fn collect(
        monitor: HMONITOR,
        _: HDC,
        _: *mut RECT,
        data: LPARAM,
    ) -> i32 {
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        if unsafe { GetMonitorInfoW(monitor, &mut info.monitorInfo) } != 0 {
            let end = info
                .szDevice
                .iter()
                .position(|&unit| unit == 0)
                .unwrap_or(info.szDevice.len());
            let rect = info.monitorInfo.rcMonitor;
            let displays = unsafe { &mut *(data as *mut Vec<Display>) };
            displays.push(Display {
                id: String::from_utf16_lossy(&info.szDevice[..end]),
                origin: (rect.left, rect.top),
                size: (
                    (rect.right - rect.left) as u32,
                    (rect.bottom - rect.top) as u32,
                ),
                primary: info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0,
            });
        }
        1
    }

    let mut displays = Vec::<Display>::new();
    let ok = unsafe {
        EnumDisplayMonitors(
            null_mut(),
            std::ptr::null(),
            Some(collect),
            (&mut displays as *mut Vec<Display>) as LPARAM,
        )
    };
    if ok == 0 {
        return Err("无法读取 Windows 显示器".into());
    }
    Ok(displays)
}

fn draw_cursor(dc: HDC, display: &Display, scale: f64) {
    let mut cursor = CURSORINFO {
        cbSize: size_of::<CURSORINFO>() as u32,
        ..Default::default()
    };
    let mut icon = ICONINFO::default();
    let scaled = |v: i32| (f64::from(v) * scale).round() as i32;
    unsafe {
        if GetCursorInfo(&mut cursor) == 0
            || cursor.flags != CURSOR_SHOWING
            || GetIconInfo(cursor.hCursor, &mut icon) == 0
        {
            return;
        }
        DrawIconEx(
            dc,
            scaled(cursor.ptScreenPos.x - display.origin.0 - icon.xHotspot as i32),
            scaled(cursor.ptScreenPos.y - display.origin.1 - icon.yHotspot as i32),
            cursor.hCursor,
            scaled(GetSystemMetrics(SM_CXCURSOR)).max(1),
            scaled(GetSystemMetrics(SM_CYCURSOR)).max(1),
            0,
            null_mut(),
            DI_NORMAL,
        );
        // GetIconInfo gives us bitmap copies, but the cursor handle is shared.
        DeleteObject(icon.hbmMask);
        if !icon.hbmColor.is_null() {
            DeleteObject(icon.hbmColor);
        }
    }
}

pub(super) fn capture(display: &Display, (width, height): (u32, u32)) -> Result<Vec<u8>, String> {
    let (source_w, source_h) = display.size;
    let (w, h) = (width as i32, height as i32);
    if !(1..=1440).contains(&w) || !(1..=1000).contains(&h) {
        return Err("远程画面尺寸无效".into());
    }
    let mut info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h, // Top-down DIB.
            biPlanes: 1,
            biBitCount: 24,
            biCompression: BI_RGB,
            ..Default::default()
        },
        ..Default::default()
    };
    let row = width as usize * 3;
    let stride = row.next_multiple_of(4);
    let mut rgb = vec![0u8; stride * height as usize];
    let copied = unsafe {
        let screen = GetDC(null_mut());
        if screen.is_null() {
            return Err("无法读取 Windows 显示器".into());
        }
        let dc = CreateCompatibleDC(screen);
        let bitmap = CreateCompatibleBitmap(screen, w, h);
        let mut copied = false;
        if !dc.is_null() && !bitmap.is_null() {
            let previous = SelectObject(dc, bitmap);
            if !previous.is_null() {
                SetStretchBltMode(dc, HALFTONE);
                SetBrushOrgEx(dc, 0, 0, null_mut());
                let drawn = StretchBlt(
                    dc,
                    0,
                    0,
                    w,
                    h,
                    screen,
                    display.origin.0,
                    display.origin.1,
                    source_w as i32,
                    source_h as i32,
                    SRCCOPY | CAPTUREBLT,
                ) != 0;
                if drawn {
                    draw_cursor(dc, display, width as f64 / source_w as f64);
                }
                SelectObject(dc, previous);
                copied = drawn
                    && GetDIBits(
                        dc,
                        bitmap,
                        0,
                        height,
                        rgb.as_mut_ptr().cast(),
                        &mut info,
                        DIB_RGB_COLORS,
                    ) == h;
            }
        }
        if !dc.is_null() {
            DeleteDC(dc);
        }
        if !bitmap.is_null() {
            DeleteObject(bitmap);
        }
        ReleaseDC(null_mut(), screen);
        copied
    };
    if !copied {
        return Err("Windows 无法生成桌面画面".into());
    }
    Ok(pack_rgb(rgb, row, stride))
}

fn pack_rgb(mut rgb: Vec<u8>, row: usize, stride: usize) -> Vec<u8> {
    if stride != row {
        let height = rgb.len() / stride;
        for i in 1..height {
            rgb.copy_within(i * stride..i * stride + row, i * row);
        }
        rgb.truncate(row * height);
    }
    for pixel in rgb.chunks_exact_mut(3) {
        pixel.swap(0, 2);
    }
    rgb
}

fn mouse(flags: u32, x: f64, y: f64, data: u32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: (x * 65535.).round() as i32,
                dy: (y * 65535.).round() as i32,
                dwFlags: flags,
                mouseData: data,
                ..Default::default()
            },
        },
    }
}

fn keyboard(code: u16, scan: u16, flags: u32) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: code,
                wScan: scan,
                dwFlags: flags,
                ..Default::default()
            },
        },
    }
}

fn events(action: Input, display: &Display, desktop: RECT) -> Vec<INPUT> {
    let mut batch = Vec::new();
    let point = |x: f64, y: f64| {
        let x = f64::from(display.origin.0 - desktop.left)
            + (x * f64::from(display.size.0 - 1)).round();
        let y =
            f64::from(display.origin.1 - desktop.top) + (y * f64::from(display.size.1 - 1)).round();
        let center = |pixel: f64, length: i32| {
            // SendInput maps [0, 65535] to bins across the virtual desktop.
            // Target the middle of the pixel's bin, including monitor edges.
            ((pixel + 0.5) * 65536. / f64::from(length.max(1)))
                .floor()
                .clamp(0., 65535.)
                / 65535.
        };
        mouse(
            MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_MOVE | MOUSEEVENTF_VIRTUALDESK,
            center(x, desktop.right - desktop.left),
            center(y, desktop.bottom - desktop.top),
            0,
        )
    };
    let button = |flags| mouse(flags, 0., 0., 0);
    match action {
        Input::Move { x, y } => batch.push(point(x, y)),
        Input::Click { x, y } | Input::Right { x, y } | Input::Double { x, y } => {
            batch.push(point(x, y));
            let (down, up) = if matches!(action, Input::Right { .. }) {
                (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
            } else {
                (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)
            };
            batch.extend([button(down), button(up)]);
            if matches!(action, Input::Double { .. }) {
                batch.extend([button(down), button(up)]);
            }
        }
        Input::Drag { x, y, to_x, to_y } => {
            batch.extend([
                point(x, y),
                button(MOUSEEVENTF_LEFTDOWN),
                point(to_x, to_y),
                button(MOUSEEVENTF_LEFTUP),
            ]);
        }
        Input::Scroll { delta, x, y } => {
            if let (Some(x), Some(y)) = (x, y) {
                batch.push(point(x, y));
            }
            batch.push(mouse(
                MOUSEEVENTF_WHEEL,
                0.,
                0.,
                (delta * WHEEL_DELTA as i32) as u32,
            ));
        }
        Input::Text { text } => {
            for unit in text.encode_utf16() {
                batch.push(keyboard(0, unit, KEYEVENTF_UNICODE));
                batch.push(keyboard(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
            }
        }
        Input::Key { key } => {
            let (modifier, code) = match key {
                Key::Enter => (0, VK_RETURN),
                Key::Escape => (0, VK_ESCAPE),
                Key::Backspace => (0, VK_BACK),
                Key::Tab => (0, VK_TAB),
                Key::Space => (0, VK_SPACE),
                Key::ArrowUp => (0, VK_UP),
                Key::ArrowDown => (0, VK_DOWN),
                Key::ArrowLeft => (0, VK_LEFT),
                Key::ArrowRight => (0, VK_RIGHT),
                Key::SwitchApp => (VK_MENU, VK_TAB),
                Key::Copy => (VK_CONTROL, VK_C),
                Key::Paste => (VK_CONTROL, VK_V),
                Key::SelectAll => (VK_CONTROL, VK_A),
                Key::Undo => (VK_CONTROL, VK_Z),
            };
            let flags = if matches!(code, VK_UP | VK_DOWN | VK_LEFT | VK_RIGHT) {
                KEYEVENTF_EXTENDEDKEY
            } else {
                0
            };
            if modifier != 0 {
                batch.push(keyboard(modifier, 0, 0));
            }
            batch.push(keyboard(code, 0, flags));
            batch.push(keyboard(code, 0, flags | KEYEVENTF_KEYUP));
            if modifier != 0 {
                batch.push(keyboard(modifier, 0, KEYEVENTF_KEYUP));
            }
        }
    }
    batch
}

// Batches use nested press/release pairs. Never replay an incomplete gesture.
fn releases(sent: &[INPUT]) -> Vec<INPUT> {
    let mut held = Vec::new();
    for event in sent {
        if event.r#type == INPUT_KEYBOARD {
            let k = unsafe { event.Anonymous.ki };
            if k.dwFlags & KEYEVENTF_KEYUP == 0 {
                held.push(keyboard(k.wVk, k.wScan, k.dwFlags | KEYEVENTF_KEYUP));
            } else {
                held.pop();
            }
        } else if event.r#type == INPUT_MOUSE {
            match unsafe { event.Anonymous.mi.dwFlags } {
                MOUSEEVENTF_LEFTDOWN => held.push(mouse(MOUSEEVENTF_LEFTUP, 0., 0., 0)),
                MOUSEEVENTF_RIGHTDOWN => held.push(mouse(MOUSEEVENTF_RIGHTUP, 0., 0., 0)),
                MOUSEEVENTF_LEFTUP | MOUSEEVENTF_RIGHTUP => {
                    held.pop();
                }
                _ => {}
            }
        }
    }
    held.reverse();
    held
}

pub(super) fn input(action: Input, display: &Display) -> Result<(), String> {
    let desktop = unsafe {
        let left = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let top = GetSystemMetrics(SM_YVIRTUALSCREEN);
        RECT {
            left,
            top,
            right: left + GetSystemMetrics(SM_CXVIRTUALSCREEN),
            bottom: top + GetSystemMetrics(SM_CYVIRTUALSCREEN),
        }
    };
    let batch = events(action, display, desktop);
    let send = |events: &[INPUT]| unsafe {
        SendInput(
            events.len() as u32,
            events.as_ptr(),
            size_of::<INPUT>() as i32,
        ) as usize
    };
    let sent = send(&batch);
    if sent != batch.len() {
        let cleanup = releases(&batch[..sent]);
        if !cleanup.is_empty() {
            send(&cleanup);
        }
        return Err("Windows 未能完成输入，请检查目标窗口是否受系统保护".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn primary_events(action: Input) -> Vec<INPUT> {
        events(
            action,
            &Display {
                id: "main".into(),
                origin: (0, 0),
                size: (65536, 65536),
                primary: true,
            },
            RECT {
                left: 0,
                top: 0,
                right: 65536,
                bottom: 65536,
            },
        )
    }

    #[test]
    fn secondary_display_input_uses_the_virtual_desktop_origin() {
        let display = Display {
            id: "secondary".into(),
            origin: (-1000, -200),
            size: (1000, 800),
            primary: false,
        };
        let desktop = RECT {
            left: -1000,
            top: -200,
            right: 1001,
            bottom: 801,
        };
        let batch = events(Input::Click { x: 1., y: 0. }, &display, desktop);
        let point = unsafe { batch[0].Anonymous.mi };
        assert_eq!((point.dx, point.dy), (32735, 32));
        assert_ne!(point.dwFlags & MOUSEEVENTF_VIRTUALDESK, 0);
    }

    #[test]
    fn positioned_scroll_moves_to_the_target_before_sending_the_signed_wheel_delta() {
        for delta in [-3, 4] {
            let batch = primary_events(Input::Scroll {
                delta,
                x: Some(0.25),
                y: Some(0.75),
            });
            assert_eq!(batch.len(), 2);
            let (point, wheel) = unsafe { (batch[0].Anonymous.mi, batch[1].Anonymous.mi) };
            assert_eq!(
                point.dwFlags,
                MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_MOVE | MOUSEEVENTF_VIRTUALDESK
            );
            assert_eq!((point.dx, point.dy), (16384, 49151));
            assert_eq!(wheel.dwFlags, MOUSEEVENTF_WHEEL);
            assert_eq!(wheel.mouseData as i32, delta * WHEEL_DELTA as i32);
        }
    }

    #[test]
    fn odd_width_dib_keeps_rows_in_order_and_removes_padding() {
        assert_eq!(
            pack_rgb(vec![1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0], 3, 4),
            [3, 2, 1, 6, 5, 4, 9, 8, 7]
        );
    }

    #[test]
    fn drag_moves_between_primary_display_edges_and_releases_mouse() {
        let batch = primary_events(Input::Drag {
            x: 0.,
            y: 1.,
            to_x: 1.,
            to_y: 0.,
        });
        let mouse = |i: usize| unsafe { batch[i].Anonymous.mi };
        assert_eq!((mouse(0).dx, mouse(0).dy), (0, 65535));
        assert_eq!(mouse(1).dwFlags, MOUSEEVENTF_LEFTDOWN);
        assert_eq!((mouse(2).dx, mouse(2).dy), (65535, 0));
        assert_eq!(mouse(3).dwFlags, MOUSEEVENTF_LEFTUP);
        let cleanup = releases(&batch[..3]);
        assert_eq!(cleanup.len(), 1);
        assert_eq!(
            unsafe { cleanup[0].Anonymous.mi.dwFlags },
            MOUSEEVENTF_LEFTUP
        );
        assert!(releases(&batch).is_empty());
    }

    #[test]
    fn interrupted_shortcut_releases_only_the_keys_already_pressed() {
        let batch = primary_events(Input::Key { key: Key::Paste });
        for (n, expected) in [
            vec![],
            vec![VK_CONTROL],
            vec![VK_V, VK_CONTROL],
            vec![VK_CONTROL],
            vec![],
        ]
        .iter()
        .enumerate()
        {
            let cleanup = releases(&batch[..n]);
            let keys: Vec<_> = cleanup
                .iter()
                .map(|event| {
                    let key = unsafe { event.Anonymous.ki };
                    assert_eq!(key.dwFlags, KEYEVENTF_KEYUP);
                    key.wVk
                })
                .collect();
            assert_eq!(&keys, expected);
        }
    }

    #[test]
    fn text_preserves_surrogate_pairs_and_shortcuts_release_the_modifier() {
        let batch = primary_events(Input::Text {
            text: "甲🚀".into(),
        });
        assert_eq!(batch.len(), 6);
        for (pair, unit) in batch.chunks_exact(2).zip("甲🚀".encode_utf16()) {
            let down = unsafe { pair[0].Anonymous.ki };
            let up = unsafe { pair[1].Anonymous.ki };
            assert_eq!((down.wScan, down.dwFlags), (unit, KEYEVENTF_UNICODE));
            assert_eq!(
                (up.wScan, up.dwFlags),
                (unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)
            );
        }
        let shortcut = primary_events(Input::Key {
            key: Key::SwitchApp,
        });
        let keys: Vec<_> = shortcut
            .iter()
            .map(|event| {
                let k = unsafe { event.Anonymous.ki };
                (k.wVk, k.dwFlags)
            })
            .collect();
        assert_eq!(
            keys,
            [
                (VK_MENU, 0),
                (VK_TAB, 0),
                (VK_TAB, KEYEVENTF_KEYUP),
                (VK_MENU, KEYEVENTF_KEYUP)
            ]
        );
    }
}
