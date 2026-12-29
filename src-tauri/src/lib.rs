use tauri::Manager as _;

mod bank_commands;
mod data_backup;
mod llm_config;
mod persistence;
mod public_banks;
mod siliconflow;
mod updater;

/// Return the current app version for the "about/update" UI.
#[tauri::command]
fn get_app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}


#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .invoke_handler(tauri::generate_handler![
            get_app_version,
            bank_commands::open_content_location,
            bank_commands::list_question_banks,
            bank_commands::read_question_bank,
            bank_commands::save_question_bank,
            bank_commands::delete_question_bank,
            llm_config::read_llm_config,
            siliconflow::read_siliconflow_pricing,
            llm_config::write_llm_config,
            llm_config::open_llm_config_file,
            updater::download_and_install_update,
            updater::install_prepared_update,
            data_backup::read_app_document,
            data_backup::prepare_learning_upgrade,
            data_backup::write_app_document,
            data_backup::export_content_data,
            data_backup::restore_content_data,
            data_backup::data_storage_info
        ])
        .setup(|_app| {
            data_backup::recover_pending_restore(_app.handle()).map_err(std::io::Error::other)?;
            #[cfg(debug_assertions)]
            if let Some(window) = _app.get_webview_window("main") {
                window.open_devtools();
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod window_config_tests {
    #[test]
    fn window_config_disables_native_drag_drop_handler() {
        let raw = include_str!("../tauri.conf.json");
        let config: tauri::utils::config::Config =
            serde_json::from_str(raw).expect("tauri.conf.json 必须能被 Tauri 解析");
        let main = config
            .app
            .windows
            .iter()
            .find(|window| window.label == "main")
            .expect("缺少 main 窗口配置");
        assert!(
            !main.drag_drop_enabled,
            "main 窗口必须 dragDropEnabled: false；否则 Windows 上 wry 会接管 WebView2 拖放，\
             HTML5 的 dragover / drop 收不到，文档转换区域无法拖入文件"
        );
    }
}
