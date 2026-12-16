//! A terminal cutout must also pass native mouse events through to the main WebView.
use super::surface::Bounds;
use std::cell::RefCell;

use objc2::{define_class, msg_send, rc::Retained, DefinedClass, MainThreadOnly};
use objc2_app_kit::{NSAutoresizingMaskOptions, NSColor, NSView};
use objc2_foundation::{MainThreadMarker, NSPoint, NSRect, NSSize};
use objc2_quartz_core::{CALayer, CATransaction};
use tauri::Webview;

#[derive(Default)]
pub(crate) struct InputRegions {
    rectangles: Vec<NSRect>,
    passthrough: bool,
}

define_class!(
    #[unsafe(super = NSView)]
    #[thread_kind = MainThreadOnly]
    #[ivars = RefCell<InputRegions>]
    pub(crate) struct LumoEditorSurface;

    impl LumoEditorSurface {
        #[unsafe(method_id(hitTest:))]
        fn hit_test(&self, point: NSPoint) -> Option<Retained<NSView>> {
            self.target(point)
        }
    }
);

impl LumoEditorSurface {
    fn target(&self, point: NSPoint) -> Option<Retained<NSView>> {
        let local = self.convertPoint_fromView(point, unsafe { self.superview() }.as_deref());
        let child = self.subviews().firstObject()?;
        // Wry hides the WKWebView, while this full-window container stays in the
        // native hierarchy. Falling back to the container would swallow clicks
        // after a tab hides or the main renderer reloads.
        if child.isHiddenOrHasHiddenAncestor() {
            return None;
        }
        let input = self.ivars().borrow();
        if input.passthrough || !contains(child.frame(), local)
            || !input.rectangles.iter().any(|region| contains(*region, local))
        {
            return None;
        }
        let target: Option<Retained<NSView>> = unsafe { msg_send![super(self), hitTest: point] };
        target.filter(|view| !std::ptr::eq(&**view, &**self))
    }
}

fn contains(rect: NSRect, point: NSPoint) -> bool {
    point.x >= rect.origin.x
        && point.x < rect.origin.x + rect.size.width
        && point.y >= rect.origin.y
        && point.y < rect.origin.y + rect.size.height
}

pub(crate) fn root(native: &NSView) -> Option<Retained<NSView>> {
    unsafe { native.superview() }
        .filter(|parent| parent.downcast_ref::<LumoEditorSurface>().is_some())
}

pub(crate) fn plugin_layout(child: &Webview, width: f64, height: f64, passthrough: bool) -> Result<(), String> {
    layout(child, vec![Bounds { x: 0., y: 0., width, height }], None, passthrough)
}

pub(super) fn layout(child: &Webview, regions: Vec<Bounds>, input_regions: Option<Vec<Bounds>>, passthrough: bool) -> Result<(), String> {
    child
        .with_webview(move |webview| unsafe {
            let native = &*(webview.inner() as *const NSView);
            let Some(parent) = native.superview() else {
                return;
            };
            let container = if let Ok(container) = parent.downcast::<LumoEditorSurface>() {
                container
            } else {
                // Match the content view's coordinate space so Wry's set_bounds keeps working.
                let parent = native.superview().unwrap();
                let frame = native.frame();
                let allocated = LumoEditorSurface::alloc(MainThreadMarker::new().unwrap())
                    .set_ivars(RefCell::new(InputRegions::default()));
                let container: Retained<LumoEditorSurface> =
                    msg_send![super(allocated), initWithFrame: parent.bounds()];
                container.setAutoresizingMask(
                    NSAutoresizingMaskOptions::ViewWidthSizable
                        | NSAutoresizingMaskOptions::ViewHeightSizable,
                );
                parent.addSubview(&container);
                container.addSubview(native);
                native.setFrame(frame);
                container
            };
            let frame = native.frame();
            let size = frame.size;
            let rectangles: Vec<_> = input_regions.as_ref().unwrap_or(&regions)
                .iter()
                .filter(|region| region.width > 0. && region.height > 0.)
                .map(|region| {
                    NSRect::new(
                        NSPoint::new(
                            frame.origin.x + region.x,
                            frame.origin.y + size.height - region.y - region.height,
                        ),
                        NSSize::new(region.width, region.height),
                    )
                })
                .collect();
            *container.ivars().borrow_mut() = InputRegions { rectangles, passthrough };
            native.setWantsLayer(true);
            if let Some(layer) = native.layer() {
                CATransaction::begin();
                CATransaction::setDisableActions(true);
                let mask = CALayer::layer();
                mask.setFrame(NSRect::new(NSPoint::new(0., 0.), size));
                let color = NSColor::whiteColor().CGColor();
                for region in regions
                    .iter()
                    .filter(|region| region.width > 0. && region.height > 0.)
                {
                    let part = CALayer::layer();
                    part.setFrame(NSRect::new(
                        NSPoint::new(
                            region.x,
                            if layer.isGeometryFlipped() {
                                region.y
                            } else {
                                size.height - region.y - region.height
                            },
                        ),
                        NSSize::new(region.width, region.height),
                    ));
                    part.setBackgroundColor(Some(&color));
                    mask.addSublayer(&part);
                }
                layer.setMask(Some(&mask));
                CATransaction::commit();
            }
        })
        .map_err(|error| error.to_string())
}

pub(crate) fn remove(child: &Webview) -> Result<(), String> {
    child
        .with_webview(move |webview| unsafe {
            let native = &*(webview.inner() as *const NSView);
            if let Some(container) = root(native) {
                container.removeFromSuperview();
            }
        })
        .map_err(|error| error.to_string())
}

#[cfg(debug_assertions)]
pub(super) async fn inspect(
    app: &tauri::AppHandle,
    child: &Webview,
) -> Result<serde_json::Value, String> {
    use tauri::Manager;
    let main = app.get_webview("main").ok_or("主工作台不可用")?;
    let child = child.clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    main.with_webview(move |main| {
        let main_pointer = main.inner() as usize;
        let _ = child.with_webview(move |webview| unsafe {
            let native = &*(webview.inner() as *const NSView);
            let main = &*(main_pointer as *const NSView);
            let result = root(native).and_then(|container| {
                let typed = container.downcast_ref::<LumoEditorSurface>()?;
                let input = typed.ivars().borrow();
                let rectangles = &input.rectangles;
                let code = rectangles.first()?;
                let frame = native.frame();
                let parent = container.superview()?;
                let point = |x, y| container.convertPoint_toView(NSPoint::new(x, y), Some(&parent));
                let terminal = parent.hitTest(point(code.origin.x + code.size.width / 2., frame.origin.y + (code.origin.y-frame.origin.y) / 2.));
                let sidebar = rectangles.get(1).and_then(|sidebar| parent.hitTest(point(sidebar.origin.x + sidebar.size.width / 2., sidebar.origin.y + sidebar.size.height / 2.)));
                let editor = parent.hitTest(point(code.origin.x + code.size.width / 2., code.origin.y + code.size.height / 2.));
                let separator = parent.hitTest(point(code.origin.x + code.size.width / 2., code.origin.y - 1.));
                Some(serde_json::json!({
                    "separatorPassesThrough":separator.is_some_and(|view| view.isDescendantOf(main)),
                    "inputPassthrough":input.passthrough,
                    "editorPassesThrough":editor.is_some_and(|view| view.isDescendantOf(main)),
                    "terminalPassesThrough":terminal.is_some_and(|view| view.isDescendantOf(main)),
                    "sidebarReceivesInput":sidebar.is_some_and(|view| view.isDescendantOf(native)),
                    "terminalHeight":code.origin.y-frame.origin.y,
                    "editorWidth":code.size.width
                }))
            }).unwrap_or(serde_json::Value::Null);
            let _ = tx.send(result);
        });
    }).map_err(|error| error.to_string())?;
    tokio::time::timeout(std::time::Duration::from_secs(2), rx)
        .await
        .map_err(|_| "原生编辑器检查超时")?
        .map_err(|_| "原生编辑器检查中断".into())
}
