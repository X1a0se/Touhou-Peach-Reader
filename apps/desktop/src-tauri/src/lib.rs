//! Tauri 壳层。
//!
//! 设计文档 §14：前端只通过 `@tauri-apps/api` 与两个官方插件通信；
//! 文件系统与 ZIP 走自研命令（`commands/`），统一做 app data 目录校验。

mod commands;

/// 免安装版把 WebView2 的配置放在 exe 同目录，避免系统级 WebView2 配置损坏时无法启动。
///
/// 只有可写目录才启用；安装版（Program Files）创建失败时回退到 WebView2 默认目录。
fn configure_webview2_profile() {
    if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_some() {
        return;
    }
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(dir) = exe.parent() else {
        return;
    };
    let profile = dir.join("data").join("EBWebView");
    if std::fs::create_dir_all(&profile).is_ok() {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", profile);
    }
}

use std::io::Write as _;
use tauri::Manager as _;

/// 安装 Rust 侧 panic 钩子：发生未捕获 panic 时把位置与信息追加写入 `$APPDATA/logs/rust-panic.log`，
/// 方便用户重启程序后在设置页一键导出诊断日志。
fn install_panic_log_hook(log_dir: std::path::PathBuf) {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let _ = std::fs::create_dir_all(&log_dir);
        let path = log_dir.join("rust-panic.log");
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let location = info
            .location()
            .map(|loc| format!("{}:{}:{}", loc.file(), loc.line(), loc.column()))
            .unwrap_or_else(|| "unknown".to_string());
        let payload = info
            .payload()
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| info.payload().downcast_ref::<String>().map(String::as_str))
            .unwrap_or("non-string panic payload");
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
        {
            let _ = writeln!(file, "[unix:{secs}] panic at {location}: {payload}");
        }
        prev(info);
    }));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    configure_webview2_profile();
    tauri::Builder::default()
        .setup(|app| {
            if let Ok(data_dir) = app.path().app_data_dir() {
                install_panic_log_hook(data_dir.join("logs"));
            }
            Ok(())
        })
        .register_uri_scheme_protocol("peach", |context, request| {
            commands::sql::image_response(context.app_handle(), request.uri())
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::fs::fs_read_text,
            commands::fs::fs_read_bytes,
            commands::fs::fs_write_text,
            commands::fs::fs_write_bytes,
            commands::fs::fs_exists,
            commands::fs::fs_stat,
            commands::fs::fs_list_dir,
            commands::fs::fs_mkdir,
            commands::fs::fs_remove,
            commands::fs::fs_rename,
            commands::fs::fs_copy,
            commands::fs::export_log_text,
            commands::zip::zip_extract_all,
            commands::zip::zip_create_from_dir,
            commands::zip::zip_create_from_dir_to,
            commands::wallpaper::import_wallpaper,
            commands::fs::stage_import,
            commands::sql::sql_query,
            commands::sql::sql_batch,
            commands::sql::sql_bulk_write,
            commands::sql::sql_read_blob,
            commands::sql::sql_read_blob_to_file,
            commands::sql::sql_write_blob,
            commands::sql::sql_close,
            commands::app::app_info,
            commands::app::install_info,
            commands::network::network_download,
            commands::network::network_fetch_text,
            commands::network::network_download_to_file,
            commands::network::network_cancel_download,
            commands::updater::apply_app_update,
        ])
        .run(tauri::generate_context!())
        .expect("启动 Tauri 应用失败");
}
