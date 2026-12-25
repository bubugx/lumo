use super::{Display, Input, Key, SECURE_INPUT};
use core_graphics::{
    access::ScreenCaptureAccess,
    base::{kCGBitmapByteOrder32Big, kCGImageAlphaNoneSkipLast},
    color_space::CGColorSpace,
    context::{CGContext, CGInterpolationQuality},
    display::CGDisplay,
    event::{
        CGEvent, CGEventFlags, CGEventTapLocation, CGEventType as Event, CGMouseButton as Button,
        EventField, KeyCode, ScrollEventUnit,
    },
    event_source::{CGEventSource, CGEventSourceStateID},
    geometry::{CGPoint, CGRect, CGSize},
};

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
}
fn check_secure_input() -> Result<(), String> {
    if crate::computer_tools::secure_input() {
        return Err(SECURE_INPUT.into());
    }
    Ok(())
}

pub(super) fn ready() -> Result<(), String> {
    if !ScreenCaptureAccess.preflight() || !unsafe { AXIsProcessTrusted() } {
        return Err("请在被控 Mac 的「系统设置 → 隐私与安全性」中为 Lumo 开启屏幕录制和辅助功能，再重新打开 Lumo".into());
    }
    check_secure_input()
}
pub(super) fn displays() -> Result<Vec<Display>, String> {
    let active = CGDisplay::active_displays().map_err(|_| "无法读取 macOS 显示器")?;
    Ok(active
        .into_iter()
        .map(|id| {
            let display = CGDisplay::new(id);
            let bounds = display.bounds();
            Display {
                id: id.to_string(),
                origin: (bounds.origin.x as i32, bounds.origin.y as i32),
                size: (bounds.size.width as u32, bounds.size.height as u32),
                primary: display.is_main(),
            }
        })
        .collect())
}

fn source() -> Result<CGEventSource, String> {
    CGEventSource::new(CGEventSourceStateID::CombinedSessionState)
        .map_err(|_| "无法访问指针或键盘".into())
}

pub(super) fn capture(display: &Display, (width, height): (u32, u32)) -> Result<Vec<u8>, String> {
    check_secure_input()?;
    let id = display.id.parse().map_err(|_| "显示器无效")?;
    let image = CGDisplay::new(id).image().ok_or("macOS 未返回显示器图像")?;
    let mut bitmap = CGContext::create_bitmap_context(
        None,
        width as usize,
        height as usize,
        8,
        width as usize * 4,
        &CGColorSpace::create_device_rgb(),
        kCGBitmapByteOrder32Big | kCGImageAlphaNoneSkipLast,
    );
    bitmap.set_interpolation_quality(CGInterpolationQuality::CGInterpolationQualityLow);
    bitmap.draw_image(
        CGRect::new(
            &CGPoint::new(0., 0.),
            &CGSize::new(width as f64, height as f64),
        ),
        &image,
    );
    if let Ok(event) = CGEvent::new(source()?) {
        let pointer = event.location();
        let x = (pointer.x - f64::from(display.origin.0)) * f64::from(width)
            / f64::from(display.size.0);
        let y = (1. - (pointer.y - f64::from(display.origin.1)) / f64::from(display.size.1))
            * f64::from(height);
        let ring = CGRect::new(&CGPoint::new(x - 5., y - 5.), &CGSize::new(10., 10.));
        bitmap.set_rgb_fill_color(0.1, 0.1, 0.1, 0.9);
        bitmap.fill_ellipse_in_rect(ring);
        bitmap.set_rgb_stroke_color(1., 1., 1., 1.);
        bitmap.set_line_width(2.);
        bitmap.stroke_ellipse_in_rect(ring);
    }
    Ok(bitmap
        .data()
        .chunks_exact(4)
        .flat_map(|p| [p[0], p[1], p[2]])
        .collect())
}

fn key_code(key: Key) -> (u16, bool) {
    use KeyCode as K;
    match key {
        Key::Enter => (K::RETURN, false),
        Key::Escape => (K::ESCAPE, false),
        Key::Backspace => (K::DELETE, false),
        Key::Tab => (K::TAB, false),
        Key::ArrowUp => (K::UP_ARROW, false),
        Key::ArrowDown => (K::DOWN_ARROW, false),
        Key::ArrowLeft => (K::LEFT_ARROW, false),
        Key::ArrowRight => (K::RIGHT_ARROW, false),
        Key::Space => (K::SPACE, false),
        Key::SwitchApp => (K::TAB, true),
        Key::Copy => (K::ANSI_C, true),
        Key::Paste => (K::ANSI_V, true),
        Key::SelectAll => (K::ANSI_A, true),
        Key::Undo => (K::ANSI_Z, true),
    }
}

fn point(x: f64, y: f64, display: &Display) -> CGPoint {
    CGPoint::new(
        f64::from(display.origin.0) + (x * f64::from(display.size.0 - 1)).round(),
        f64::from(display.origin.1) + (y * f64::from(display.size.1 - 1)).round(),
    )
}

fn events(action: Input, display: &Display, src: CGEventSource) -> Result<Vec<CGEvent>, ()> {
    let mut batch = Vec::new();
    let mouse = |kind, button, pos, count| {
        let e = CGEvent::new_mouse_event(src.clone(), kind, pos, button)?;
        e.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, count);
        Ok::<_, ()>(e)
    };
    let keyboard = |code, down, command| {
        let e = CGEvent::new_keyboard_event(src.clone(), code, down)?;
        e.set_flags(if command {
            CGEventFlags::CGEventFlagCommand
        } else {
            CGEventFlags::empty()
        });
        Ok::<_, ()>(e)
    };
    match action {
        Input::Click { x, y }
        | Input::Double { x, y }
        | Input::Right { x, y }
        | Input::Move { x, y }
        | Input::Drag { x, y, .. } => {
            let start = point(x, y, display);
            batch.push(mouse(Event::MouseMoved, Button::Left, start, 0)?);
            match action {
                Input::Move { .. } => {}
                Input::Right { .. } => {
                    batch.push(mouse(Event::RightMouseDown, Button::Right, start, 1)?);
                    batch.push(mouse(Event::RightMouseUp, Button::Right, start, 1)?);
                }
                Input::Drag { to_x, to_y, .. } => {
                    let end = point(to_x, to_y, display);
                    batch.push(mouse(Event::LeftMouseDown, Button::Left, start, 1)?);
                    batch.push(mouse(Event::LeftMouseDragged, Button::Left, end, 1)?);
                    batch.push(mouse(Event::LeftMouseUp, Button::Left, end, 1)?);
                }
                _ => {
                    for count in 1..=if matches!(action, Input::Double { .. }) {
                        2
                    } else {
                        1
                    } {
                        batch.push(mouse(Event::LeftMouseDown, Button::Left, start, count)?);
                        batch.push(mouse(Event::LeftMouseUp, Button::Left, start, count)?);
                    }
                }
            }
        }
        Input::Scroll { delta, x, y } => {
            let scroll =
                CGEvent::new_scroll_event(src.clone(), ScrollEventUnit::LINE, 1, delta, 0, 0)?;
            scroll.set_flags(CGEventFlags::empty());
            if let (Some(x), Some(y)) = (x, y) {
                let target = point(x, y, display);
                // Some applications route a wheel event using the actual cursor.
                let cursor = CGEvent::new(src.clone())?.location();
                if (cursor.x, cursor.y) != (target.x, target.y) {
                    batch.push(mouse(Event::MouseMoved, Button::Left, target, 0)?);
                }
                scroll.set_location(target);
            }
            batch.push(scroll);
        }
        Input::Text { text } => {
            for ch in text.chars() {
                let mut buf = [0; 2];
                let pair = ch.encode_utf16(&mut buf);
                for down in [true, false] {
                    let e = keyboard(0, down, false)?;
                    e.set_string_from_utf16_unchecked(pair);
                    batch.push(e);
                }
            }
        }
        Input::Key { key } => {
            let (code, command) = key_code(key);
            if command {
                batch.push(keyboard(KeyCode::COMMAND, true, true)?);
            }
            batch.push(keyboard(code, true, command)?);
            batch.push(keyboard(code, false, command)?);
            if command {
                batch.push(keyboard(KeyCode::COMMAND, false, false)?);
            }
        }
    }
    Ok(batch)
}

pub(super) fn input(action: Input, display: &Display) -> Result<(), String> {
    let batch = events(action, display, source()?).map_err(|_| "无法创建桌面操作")?;
    check_secure_input()?;
    for event in batch {
        event.post(CGEventTapLocation::HID);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scroll_targets_the_selected_display_and_keeps_both_directions() {
        let display = Display {
            id: "secondary".into(),
            origin: (-1001, -100),
            size: (1001, 801),
            primary: false,
        };
        for delta in [-3, 4] {
            let batch = events(
                Input::Scroll {
                    delta,
                    x: Some(0.25),
                    y: Some(0.75),
                },
                &display,
                source().unwrap(),
            )
            .unwrap();
            let wheel = batch.last().unwrap();
            let location = wheel.location();
            assert_eq!((location.x, location.y), (-751., 500.));
            assert_eq!(wheel.get_flags(), CGEventFlags::empty());
            assert_eq!(
                wheel.get_integer_value_field(EventField::SCROLL_WHEEL_EVENT_DELTA_AXIS_1),
                i64::from(delta)
            );
        }
    }

    #[test]
    fn main_display_points_use_logical_coordinates_and_stay_on_screen() {
        let display = Display {
            id: "main".into(),
            origin: (0, 0),
            size: (1512, 982),
            primary: true,
        };
        for (fraction, expected) in [(0., (0., 0.)), (1., (1511., 981.)), (0.5, (756., 491.))] {
            let p = point(fraction, fraction, &display);
            assert_eq!((p.x, p.y), expected);
        }
        assert_eq!(key_code(Key::SwitchApp), (KeyCode::TAB, true));
    }
}
