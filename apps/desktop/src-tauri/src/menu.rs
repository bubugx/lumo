use tauri::{
    menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem as Native, Submenu},
    AppHandle, Emitter, Manager,
};

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, text: &str, shortcut: Option<&str>| {
        MenuItem::with_id(app, id, text, true, shortcut)
    };
    let separator = || Native::separator(app);
    let application = Submenu::with_items(
        app,
        "Lumo",
        true,
        &[
            &Native::about(
                app,
                Some("关于 Lumo"),
                Some(AboutMetadata {
                    name: Some("Lumo".into()),
                    version: Some(app.package_info().version.to_string()),
                    ..Default::default()
                }),
            )?,
            &item("settings", "设置…", Some("CmdOrCtrl+,"))?,
            &item("updates", "检查更新…", None)?,
            &separator()?,
            &Native::services(app, Some("服务"))?,
            &separator()?,
            &Native::hide(app, Some("隐藏 Lumo"))?,
            &Native::hide_others(app, Some("隐藏其他应用"))?,
            &Native::show_all(app, Some("显示全部"))?,
            &separator()?,
            &Native::quit(app, Some("退出 Lumo"))?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        "文件",
        true,
        &[
            &item("new", "新建会话", Some("CmdOrCtrl+N"))?,
            &item("project", "添加项目…", Some("CmdOrCtrl+O"))?,
            &item("search", "全局搜索…", Some("CmdOrCtrl+K"))?,
            &separator()?,
            &Native::close_window(app, Some("关闭窗口"))?,
        ],
    )?;
    #[cfg(target_os = "macos")]
    let (undo, redo, select_all) = (
        item("edit-undo", "撤销", Some("CmdOrCtrl+Z"))?,
        item("edit-redo", "重做", Some("CmdOrCtrl+Shift+Z"))?,
        item("edit-select-all", "全选", Some("CmdOrCtrl+A"))?,
    );
    #[cfg(not(target_os = "macos"))]
    let (undo, redo, select_all) = (
        Native::undo(app, Some("撤销"))?,
        Native::redo(app, Some("重做"))?,
        Native::select_all(app, Some("全选"))?,
    );
    let edit = Submenu::with_items(
        app,
        "编辑",
        true,
        &[
            &undo,
            &redo,
            &separator()?,
            &Native::cut(app, Some("剪切"))?,
            &Native::copy(app, Some("复制"))?,
            &Native::paste(app, Some("粘贴"))?,
            &select_all,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "视图",
        true,
        &[
            &item("sidebar", "展开 / 收起会话列表", Some("CmdOrCtrl+B"))?,
            &item("tools", "展开 / 收起工具面板", Some("CmdOrCtrl+Shift+B"))?,
            &item("pet", "显示桌面 Lumo", None)?,
            &separator()?,
            &Native::fullscreen(app, Some("进入全屏"))?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "窗口",
        true,
        &[
            &Native::minimize(app, Some("最小化"))?,
            &Native::maximize(app, Some("缩放"))?,
            &separator()?,
            &item("main", "显示主窗口", None)?,
        ],
    )?;
    let help = Submenu::with_items(
        app,
        "帮助",
        true,
        &[
            &item("shortcuts", "键盘快捷键", None)?,
            &item("help", "使用说明", None)?,
        ],
    )?;
    app.set_menu(Menu::with_items(
        app,
        &[&application, &file, &edit, &view, &window, &help],
    )?)?;
    #[cfg(target_os = "macos")]
    {
        window.set_as_windows_menu_for_nsapp()?;
        help.set_as_help_menu_for_nsapp()?;
    }
    Ok(())
}
pub fn action(app: &AppHandle, id: &str) {
    match id {
        #[cfg(target_os = "macos")]
        "edit-undo" | "edit-redo" | "edit-select-all" => {
            let action = match id { "edit-redo" => "redo", "edit-select-all" => "selectAll", _ => "undo" };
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
