use crate::language::Locale;
use std::collections::{BTreeMap, HashSet};
use std::sync::Mutex;
use tauri::{
    menu::{AboutMetadata, Menu, MenuItem, MenuItemKind, PredefinedMenuItem as Native, Submenu},
    AppHandle, Emitter, Manager, Webview,
};
use tauri_plugin_global_shortcut::{Modifiers, Shortcut};

type Bindings = BTreeMap<String, String>;
#[cfg(not(target_os = "linux"))]
type Localize = Box<dyn Fn(Locale) -> tauri::Result<()> + Send + Sync>;

struct MenuItems {
    shortcuts: BTreeMap<String, MenuItem<tauri::Wry>>,
    #[cfg(not(target_os = "linux"))]
    labels: Vec<Localize>,
}

pub struct ShortcutMenu {
    items: Mutex<MenuItems>,
    bindings: Mutex<Bindings>,
    #[cfg(target_os = "macos")]
    pub recording: std::sync::atomic::AtomicBool,
}

#[cfg(target_os = "macos")]
impl ShortcutMenu {
    pub fn window_shortcut(&self, binding: &str) -> Option<&'static str> {
        let bindings = self.bindings.lock().unwrap();
        ["search", "close"]
            .into_iter()
            .find(|id| bindings[*id] == binding)
    }
}

#[tauri::command]
pub fn set_app_shortcuts(app: AppHandle, view: Webview, bindings: Bindings) -> Result<(), String> {
    if view.label() != "main" || view.window().label() != "main" {
        return Err("快捷键设置来源无效".into());
    }
    let menu = app.state::<ShortcutMenu>();
    let items = menu.items.lock().unwrap();
    if bindings.len() != items.shortcuts.len() || bindings.keys().ne(items.shortcuts.keys()) {
        return Err("快捷键命令无效".into());
    }
    let mut unique = HashSet::new();
    for binding in bindings.values() {
        let shortcut: Shortcut = binding.parse().map_err(|_| "快捷键格式无效")?;
        if !shortcut
            .mods
            .intersects(Modifiers::CONTROL | Modifiers::SUPER)
            || !unique.insert(shortcut.id)
        {
            return Err("快捷键无效或重复".into());
        }
    }
    let previous = menu.bindings.lock().unwrap().clone();
    let changed = bindings
        .iter()
        // The renderer routes Find according to focus, so Monaco keeps its shortcut.
        .filter(|(id, binding)| id.as_str() != "findMessage" && previous[*id] != **binding);
    for (id, binding) in changed.clone() {
        if let Err(error) = items.shortcuts[id].set_accelerator(Some(binding.as_str())) {
            for (id, _) in changed {
                let _ = items.shortcuts[id].set_accelerator(Some(previous[id].as_str()));
            }
            return Err(error.to_string());
        }
    }
    *menu.bindings.lock().unwrap() = bindings;
    Ok(())
}

#[tauri::command]
pub fn set_app_shortcut_recording(
    app: AppHandle,
    view: Webview,
    recording: bool,
) -> Result<(), String> {
    if view.label() != "main" || view.window().label() != "main" {
        return Err("快捷键录制来源无效".into());
    }
    #[cfg(target_os = "macos")]
    app.state::<ShortcutMenu>()
        .recording
        .store(recording, std::sync::atomic::Ordering::Relaxed);
    #[cfg(not(target_os = "macos"))]
    let _ = (app, recording);
    Ok(())
}

pub fn set_locale(app: &AppHandle, locale: Locale) -> tauri::Result<()> {
    let menu = app.state::<ShortcutMenu>();
    #[cfg(target_os = "linux")]
    {
        let mut items = menu.items.lock().unwrap();
        let bindings = menu.bindings.lock().unwrap().clone();
        // Muda builds GTK submenu labels inside a custom child widget. Updating the
        // GtkMenuItem label does not update that child, so rebuild from the current bindings.
        *items = install_items(app, locale, &bindings)?;
    }
    #[cfg(not(target_os = "linux"))]
    for set_text in &menu.items.lock().unwrap().labels {
        set_text(locale)?;
    }
    Ok(())
}

pub fn install(app: &AppHandle, locale: Locale) -> tauri::Result<()> {
    let primary = if cfg!(target_os = "macos") {
        "Cmd"
    } else {
        "Ctrl"
    };
    let mut bindings: Bindings =
        serde_json::from_str(include_str!("../../src/lib/app-shortcut-defaults.json"))
            .expect("valid bundled shortcuts");
    for binding in bindings.values_mut() {
        *binding = binding.replace("CmdOrCtrl", primary);
    }
    let items = install_items(app, locale, &bindings)?;
    app.manage(ShortcutMenu {
        items: Mutex::new(items),
        bindings: Mutex::new(bindings),
        #[cfg(target_os = "macos")]
        recording: Default::default(),
    });
    Ok(())
}

fn install_items(app: &AppHandle, locale: Locale, bindings: &Bindings) -> tauri::Result<MenuItems> {
    #[cfg(not(target_os = "linux"))]
    let mut labels: Vec<Localize> = Vec::new();
    macro_rules! localized {
        ($chinese:literal, $english:literal, |$text:ident| $create:expr) => {{
            let $text = locale.text($chinese, $english);
            let item = $create?;
            #[cfg(not(target_os = "linux"))]
            {
                let handle = item.clone();
                labels.push(Box::new(move |locale| {
                    handle.set_text(locale.text($chinese, $english))
                }));
            }
            item
        }};
    }
    let item = |id: &str, text: &str, shortcut: Option<&str>| {
        MenuItem::with_id(app, id, text, true, shortcut)
    };
    let separator = || Native::separator(app);
    let application = Submenu::with_items(
        app,
        "Lumo",
        true,
        &[
            &localized!("关于 Lumo", "About Lumo", |text| Native::about(
                app,
                Some(text),
                Some(AboutMetadata {
                    name: Some("Lumo".into()),
                    version: Some(app.package_info().version.to_string()),
                    ..Default::default()
                }),
            )),
            &localized!("设置…", "Settings…", |text| item(
                "settings",
                text,
                Some(&bindings["settings"])
            )),
            &localized!("检查更新…", "Check for Updates…", |text| item(
                "updates", text, None
            )),
            &separator()?,
            #[cfg(not(windows))]
            &localized!("服务", "Services", |text| Native::services(
                app,
                Some(text)
            )),
            #[cfg(not(windows))]
            &separator()?,
            &localized!("隐藏 Lumo", "Hide Lumo", |text| Native::hide(
                app,
                Some(text)
            )),
            #[cfg(not(windows))]
            &localized!("隐藏其他应用", "Hide Others", |text| {
                Native::hide_others(app, Some(text))
            }),
            #[cfg(not(windows))]
            &localized!("显示全部", "Show All", |text| Native::show_all(
                app,
                Some(text)
            )),
            &separator()?,
            &localized!("退出 Lumo", "Quit Lumo", |text| Native::quit(
                app,
                Some(text)
            )),
        ],
    )?;
    let file = localized!("文件", "File", |text| Submenu::with_items(
        app,
        text,
        true,
        &[
            &localized!("新建会话", "New Chat", |text| item(
                "new",
                text,
                Some(&bindings["new"])
            )),
            &localized!("添加项目…", "Add Project…", |text| item(
                "project",
                text,
                Some(&bindings["project"])
            )),
            &localized!("全局搜索…", "Search Everywhere…", |text| item(
                "search",
                text,
                Some(&bindings["search"])
            )),
            &separator()?,
            &localized!(
                "关闭当前工具、会话或窗口",
                "Close Active Tool, Chat, or Window",
                |text| item("close", text, Some(&bindings["close"]))
            ),
        ],
    ));
    #[cfg(target_os = "macos")]
    let (undo, redo, select_all) = (
        localized!("撤销", "Undo", |text| item(
            "edit-undo",
            text,
            Some("CmdOrCtrl+Z")
        )),
        localized!("重做", "Redo", |text| item(
            "edit-redo",
            text,
            Some("CmdOrCtrl+Shift+Z")
        )),
        localized!("全选", "Select All", |text| item(
            "edit-select-all",
            text,
            Some("CmdOrCtrl+A")
        )),
    );
    #[cfg(not(target_os = "macos"))]
    let (undo, redo, select_all) = (
        localized!("撤销", "Undo", |text| Native::undo(app, Some(text))),
        localized!("重做", "Redo", |text| Native::redo(app, Some(text))),
        localized!("全选", "Select All", |text| Native::select_all(
            app,
            Some(text)
        )),
    );
    let edit = localized!("编辑", "Edit", |text| Submenu::with_items(
        app,
        text,
        true,
        &[
            &undo,
            &redo,
            &separator()?,
            &localized!("剪切", "Cut", |text| Native::cut(app, Some(text))),
            &localized!("复制", "Copy", |text| Native::copy(app, Some(text))),
            &localized!("粘贴", "Paste", |text| Native::paste(app, Some(text))),
            &select_all,
            &separator()?,
            &localized!(
                "在当前会话查找消息…",
                "Find in Current Chat…",
                |text| item("findMessage", text, None)
            ),
        ],
    ));
    let view = localized!("视图", "View", |text| Submenu::with_items(
        app,
        text,
        true,
        &[
            &localized!(
                "展开 / 收起会话列表",
                "Toggle Chat Sidebar",
                |text| item("sidebar", text, Some(&bindings["sidebar"]))
            ),
            &localized!("展开 / 收起工具面板", "Toggle Tools Panel", |text| {
                item("tools", text, Some(&bindings["tools"]))
            }),
            &localized!("显示桌面 Lumo", "Show Desktop Lumo", |text| item(
                "pet", text, None
            )),
            &separator()?,
            // The predefined fullscreen item is disabled on Windows.
            #[cfg(windows)]
            &localized!("切换全屏", "Toggle Full Screen", |text| item(
                "toggle-fullscreen", text, None
            )),
            #[cfg(not(windows))]
            &localized!("进入全屏", "Enter Full Screen", |text| {
                Native::fullscreen(app, Some(text))
            }),
        ],
    ));
    let window = localized!("窗口", "Window", |text| Submenu::with_items(
        app,
        text,
        true,
        &[
            &localized!("最小化", "Minimize", |text| Native::minimize(
                app,
                Some(text)
            )),
            &localized!("缩放", "Zoom", |text| Native::maximize(app, Some(text))),
            &separator()?,
            &localized!("显示主窗口", "Show Main Window", |text| item(
                "main", text, None
            )),
        ],
    ));
    let help = localized!("帮助", "Help", |text| Submenu::with_items(
        app,
        text,
        true,
        &[
            &localized!("键盘快捷键", "Keyboard Shortcuts", |text| item(
                "shortcuts",
                text,
                None
            )),
            &localized!("使用说明", "User Guide", |text| item(
                "help", text, None
            )),
        ],
    ));
    let mut items = BTreeMap::new();
    for submenu in [&application, &file, &edit, &view] {
        for item in submenu.items()? {
            if let MenuItemKind::MenuItem(item) = item {
                let id = item.id().as_ref();
                if bindings.contains_key(id) {
                    items.insert(id.to_owned(), item);
                }
            }
        }
    }
    app.set_menu(Menu::with_items(
        app,
        &[&application, &file, &edit, &view, &window, &help],
    )?)?;
    #[cfg(target_os = "macos")]
    {
        window.set_as_windows_menu_for_nsapp()?;
        help.set_as_help_menu_for_nsapp()?;
    }
    Ok(MenuItems {
        shortcuts: items,
        #[cfg(not(target_os = "linux"))]
        labels,
    })
}
pub fn action(app: &AppHandle, id: &str) {
    if id == "close" {
        let Some(window) = app.get_focused_window() else {
            return;
        };
        if window.label() != "main" {
            let _ = window.close();
            return;
        }
    }
    match id {
        #[cfg(windows)]
        "toggle-fullscreen" => {
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(fullscreen) = window.is_fullscreen() {
                    let _ = window.set_fullscreen(!fullscreen);
                }
            }
        }
        #[cfg(target_os = "macos")]
        "edit-undo" | "edit-redo" | "edit-select-all" => {
            let action = match id {
                "edit-redo" => "redo",
                "edit-select-all" => "selectAll",
                _ => "undo",
            };
            let _ = app.run_on_main_thread(move || crate::macos::editor_edit(action));
        }
        "main" => {
            let _ = crate::focus_main(app.clone());
        }
        "pet" => {
            let _ = crate::show_pet(app.clone());
        }
        _ => {
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.show();
                let _ = main.set_focus();
            }
            let _ = app.emit_to("main", "app-menu", id);
        }
    }
}
