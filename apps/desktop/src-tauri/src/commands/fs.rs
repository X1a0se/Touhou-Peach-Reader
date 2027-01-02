//! 文件系统命令（design §14.4）。
//!
//! 大部分命令先过 `ensure_within(&app_data_dir, ...)`：JS 只能碰 app data 目录内的路径。
//! `stage_import` 是显式例外：只读用户拖入/选中的外部 `.tpr`，复制进 app data 后再处理。
//! 错误统一成 `"ECODE: 可读信息"` 字符串，TS 侧 `mapNativeError()` 只看 ECODE 前缀。

use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

fn app_data(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("EIO: 无法定位 app data 目录：{e}"))
}

fn normalize_root(root: &Path) -> Result<PathBuf, String> {
    if root.exists() {
        root.canonicalize().map_err(|e| format!("EIO: {e}"))
    } else {
        fs::create_dir_all(root).map_err(|e| format!("EIO: {e}"))?;
        root.canonicalize().map_err(|e| format!("EIO: {e}"))
    }
}

/// 允许目标不存在（写入场景）：此时对父目录做 canonicalize 再拼接文件名。
fn ensure_within(root: &Path, candidate: &str, allow_missing: bool) -> Result<PathBuf, String> {
    let root = normalize_root(root)?;
    let candidate = Path::new(candidate);
    let resolved = if candidate.exists() {
        candidate
            .canonicalize()
            .map_err(|e| format!("EIO: {e}"))?
    } else if allow_missing {
        let parent = candidate
            .parent()
            .ok_or_else(|| "EINVAL: 路径没有父目录".to_string())?;
        let name = candidate
            .file_name()
            .ok_or_else(|| "EINVAL: 路径没有文件名".to_string())?;
        let parent = if parent.as_os_str().is_empty() {
            root.clone()
        } else if parent.exists() {
            parent.canonicalize().map_err(|e| format!("ENOENT: {e}"))?
        } else {
            fs::create_dir_all(parent).map_err(|e| format!("EIO: {e}"))?;
            parent.canonicalize().map_err(|e| format!("ENOENT: {e}"))?
        };
        parent.join(name)
    } else {
        return Err(format!("ENOENT: 路径不存在：{}", candidate.display()));
    };

    if !resolved.starts_with(&root) {
        return Err(format!(
            "EACCES: 路径越界（只允许 app data 目录）：{}",
            resolved.display()
        ));
    }
    Ok(resolved)
}

pub(crate) fn resolve(app: &AppHandle, path: &str) -> Result<PathBuf, String> {
    ensure_within(&app_data(app)?, path, false)
}

pub(crate) fn resolve_for_write(app: &AppHandle, path: &str) -> Result<PathBuf, String> {
    ensure_within(&app_data(app)?, path, true)
}

/// 解析用于关闭/驱逐 SQLite 连接的路径：校验位于 app data 目录内，但绝不创建缺失目录。
pub(crate) fn resolve_without_creating(app: &AppHandle, path: &str) -> Result<PathBuf, String> {
    let root = normalize_root(&app_data(app)?)?;
    let candidate = Path::new(path);
    if candidate.exists() {
        let resolved = candidate.canonicalize().map_err(|e| format!("EIO: {e}"))?;
        if !resolved.starts_with(&root) {
            return Err(format!(
                "EACCES: 路径越界（只允许 app data 目录）：{}",
                resolved.display()
            ));
        }
        return Ok(resolved);
    }

    let mut missing_segments = Vec::new();
    let mut current = candidate;
    while !current.exists() {
        let Some(name) = current.file_name() else {
            return Err(format!("ENOENT: 路径不存在：{}", candidate.display()));
        };
        missing_segments.push(name.to_os_string());
        let Some(parent) = current.parent() else {
            return Err(format!("ENOENT: 路径不存在：{}", candidate.display()));
        };
        if parent.as_os_str().is_empty() {
            current = &root;
            break;
        }
        current = parent;
    }

    let mut resolved = current.canonicalize().map_err(|e| format!("EIO: {e}"))?;
    if !resolved.starts_with(&root) {
        return Err(format!(
            "EACCES: 路径越界（只允许 app data 目录）：{}",
            resolved.display()
        ));
    }
    for segment in missing_segments.into_iter().rev() {
        resolved.push(segment);
    }
    if !resolved.starts_with(&root) {
        return Err(format!(
            "EACCES: 路径越界（只允许 app data 目录）：{}",
            resolved.display()
        ));
    }
    Ok(resolved)
}

fn io_err(e: std::io::Error) -> String {
    let code = match e.kind() {
        std::io::ErrorKind::NotFound => "ENOENT",
        std::io::ErrorKind::PermissionDenied => "EACCES",
        std::io::ErrorKind::AlreadyExists => "EEXIST",
        _ => "EIO",
    };
    format!("{code}: {e}")
}

#[tauri::command]
pub async fn fs_read_text(app: AppHandle, path: String) -> Result<String, String> {
    let path = resolve(&app, &path)?;
    tauri::async_runtime::spawn_blocking(move || fs::read_to_string(&path).map_err(io_err))
        .await
        .map_err(|e| format!("EIO: {e}"))?
}

#[tauri::command]
pub async fn fs_read_bytes(
    app: AppHandle,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let path = resolve(&app, &path)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(&path).map_err(io_err))
        .await
        .map_err(|e| format!("EIO: {e}"))??;
    // 直接回二进制响应：几十 MB 的文件不必先变成 JSON 数字数组再在 JS 里转回 Uint8Array。
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn fs_write_text(app: AppHandle, path: String, text: String) -> Result<(), String> {
    let path = resolve_for_write(&app, &path)?;
    tauri::async_runtime::spawn_blocking(move || write_atomic(&path, text.as_bytes()))
        .await
        .map_err(|e| format!("EIO: {e}"))?
}

#[tauri::command]
pub async fn fs_write_bytes(app: AppHandle, path: String, base64: String) -> Result<(), String> {
    let path = resolve_for_write(&app, &path)?;
    // 字节走 base64 而不是 JSON 数字数组：44MB 的包实测从 ~2s 的序列化降到毫秒级。
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD
            .decode(base64.as_bytes())
            .map_err(|error| format!("EINVAL: 字节内容不是合法 base64：{error}"))
    })
    .await
    .map_err(|e| format!("EIO: {e}"))??;
    tauri::async_runtime::spawn_blocking(move || write_atomic(&path, &bytes))
        .await
        .map_err(|e| format!("EIO: {e}"))?
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(io_err)?;
    }
    let tmp = path.with_extension(format!(
        "{}.tmp",
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| format!("{e}."))
            .unwrap_or_default()
    ));
    fs::write(&tmp, bytes).map_err(io_err)?;
    if path.exists() {
        fs::remove_file(path).map_err(io_err)?;
    }
    fs::rename(&tmp, path).map_err(io_err)
}

#[tauri::command]
pub async fn fs_exists(app: AppHandle, path: String) -> Result<bool, String> {
    let path = resolve_for_write(&app, &path)?;
    Ok(path.exists())
}

#[tauri::command]
pub async fn fs_stat(app: AppHandle, path: String) -> Result<serde_json::Value, String> {
    let path = resolve(&app, &path)?;
    let meta = fs::metadata(&path).map_err(io_err)?;
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok(serde_json::json!({
        "size": meta.len(),
        "mtimeMs": mtime_ms,
        "isFile": meta.is_file(),
        "isDirectory": meta.is_dir(),
    }))
}

#[tauri::command]
pub async fn fs_list_dir(app: AppHandle, path: String) -> Result<Vec<serde_json::Value>, String> {
    let path = resolve(&app, &path)?;
    let mut out = Vec::new();
    for entry in fs::read_dir(&path).map_err(io_err)? {
        let entry = entry.map_err(io_err)?;
        let file_type = entry.file_type().map_err(io_err)?;
        let child = entry.path();
        out.push(serde_json::json!({
            "name": entry.file_name().to_string_lossy(),
            "path": child.to_string_lossy(),
            "isDirectory": file_type.is_dir(),
        }));
    }
    out.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Ok(out)
}

#[tauri::command]
pub async fn fs_mkdir(app: AppHandle, path: String) -> Result<(), String> {
    let path = resolve_for_write(&app, &path)?;
    fs::create_dir_all(&path).map_err(io_err)
}

#[tauri::command]
pub async fn fs_remove(app: AppHandle, path: String, recursive: bool) -> Result<(), String> {
    let path = resolve(&app, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        super::sql::evict_connections_under(&path);
        let meta = fs::symlink_metadata(&path).map_err(io_err)?;
        if meta.is_dir() {
            if recursive {
                fs::remove_dir_all(&path).map_err(io_err)
            } else {
                fs::remove_dir(&path).map_err(io_err)
            }
        } else {
            fs::remove_file(&path).map_err(io_err)
        }
    })
    .await
    .map_err(|e| format!("EIO: {e}"))?
}

#[tauri::command]
pub async fn fs_rename(app: AppHandle, from: String, to: String) -> Result<(), String> {
    let from = resolve(&app, &from)?;
    let to = resolve_for_write(&app, &to)?;
    tauri::async_runtime::spawn_blocking(move || {
        super::sql::evict_connections_under(&from);
        super::sql::evict_connections_under(&to);
        if to.exists() {
            let meta = fs::symlink_metadata(&to).map_err(io_err)?;
            if meta.is_dir() {
                fs::remove_dir_all(&to).map_err(io_err)?;
            } else {
                fs::remove_file(&to).map_err(io_err)?;
            }
        }
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent).map_err(io_err)?;
        }
        fs::rename(&from, &to).map_err(io_err)
    })
    .await
    .map_err(|e| format!("EIO: {e}"))?
}

#[tauri::command]
pub async fn fs_copy(app: AppHandle, from: String, to: String) -> Result<(), String> {
    let from = resolve(&app, &from)?;
    let to = resolve_for_write(&app, &to)?;
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(io_err)?;
    }
    fs::copy(&from, &to).map(|_| ()).map_err(io_err)
}

/// 导入暂存：拖入 / 对话框选中的 `.tpr` 在 app data 之外，先复制进
/// `$APPDATA/imports/staged-{ms}-{safe}.tpr`，后续解压与合并只碰 app data 内的路径。
///
/// 这是“外部路径”例外之一：**只读**源文件，不往外部写；
/// 仍然限制 `.tpr` 后缀、绝对路径、常规文件与 1 GB 上限。
#[tauri::command]
pub async fn stage_import(app: AppHandle, source_path: String) -> Result<String, String> {
    let source = PathBuf::from(&source_path);
    if !source.is_absolute() {
        return Err("EINVAL: 需要绝对路径".to_string());
    }
    let has_tpr_ext = source
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("tpr"))
        .unwrap_or(false);
    if !has_tpr_ext {
        return Err("EINVAL: 只支持 .tpr 文件".to_string());
    }
    let meta = fs::metadata(&source).map_err(io_err)?;
    if !meta.is_file() {
        return Err("EINVAL: 不是常规文件".to_string());
    }
    if meta.len() > 1024 * 1024 * 1024 {
        return Err("E_TOO_LARGE: 数据库包超过 1 GB".to_string());
    }

    let imports = app_data(&app)?.join("imports");
    fs::create_dir_all(&imports).map_err(io_err)?;
    let stem = source.file_stem().and_then(|s| s.to_str()).unwrap_or("import");
    let safe: String = stem
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .take(40)
        .collect();
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dest = imports.join(format!("staged-{stamp}-{safe}.tpr"));

    tauri::async_runtime::spawn_blocking(move || fs::copy(&source, &dest).map(|_| dest))
        .await
        .map_err(|e| format!("EIO: {e}"))?
        .map(|path| path.to_string_lossy().to_string())
        .map_err(io_err)
}

const MAX_LOG_EXPORT_BYTES: usize = 10 * 1024 * 1024;

fn resolve_log_export_target(target_path: &str) -> Result<PathBuf, String> {
    let target = PathBuf::from(target_path);
    if !target.is_absolute() {
        return Err("EINVAL: 导出日志路径必须是绝对路径".to_string());
    }
    let has_log_ext = target
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("log") || e.eq_ignore_ascii_case("txt"))
        .unwrap_or(false);
    if !has_log_ext {
        return Err("EINVAL: 日志文件仅支持 .log 或 .txt 后缀".to_string());
    }
    let name = target
        .file_name()
        .ok_or_else(|| "EINVAL: 导出日志路径缺少文件名".to_string())?;
    let parent = target
        .parent()
        .ok_or_else(|| "EINVAL: 导出日志路径缺少父目录".to_string())?;
    if !parent.is_dir() {
        return Err(format!("ENOENT: 目标目录不存在：{}", parent.display()));
    }
    let canonical_parent = parent.canonicalize().map_err(io_err)?;
    let resolved = canonical_parent.join(name);
    if resolved.is_dir() {
        return Err("EINVAL: 目标路径是目录，无法覆盖写入".to_string());
    }
    Ok(resolved)
}

fn export_log_text_sync(target_path: &str, text: &str) -> Result<(), String> {
    if text.len() > MAX_LOG_EXPORT_BYTES {
        return Err("E_TOO_LARGE: 导出日志体积超过 10 MB 上限".to_string());
    }
    let resolved = resolve_log_export_target(target_path)?;
    write_atomic(&resolved, text.as_bytes())
}

/// 导出诊断日志到用户通过系统保存对话框选中的外部路径。
///
/// 显式白名单限制：必须是绝对路径、`.log` 或 `.txt` 后缀、父目录已存在、体积 ≤ 10 MB。
#[tauri::command]
pub async fn export_log_text(target_path: String, text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || export_log_text_sync(&target_path, &text))
        .await
        .map_err(|e| format!("EIO: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_base(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!("tpr-fs-{tag}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn export_log_text_writes_log_and_txt_atomically() {
        let base = temp_base("log-ok");
        let target = base.join("tpr-log-test.log");
        export_log_text_sync(&target.to_string_lossy(), "第一行\n第二行\n").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "第一行\n第二行\n");

        let txt_target = base.join("tpr-log-test.txt");
        export_log_text_sync(&txt_target.to_string_lossy(), "ok").unwrap();
        assert_eq!(fs::read_to_string(&txt_target).unwrap(), "ok");
        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn export_log_text_rejects_invalid_extension_and_missing_parent() {
        let base = temp_base("log-reject");
        assert!(export_log_text_sync(&base.join("bad.exe").to_string_lossy(), "hi").is_err());
        assert!(export_log_text_sync("relative.log", "hi").is_err());
        assert!(
            export_log_text_sync(&base.join("missing/out.log").to_string_lossy(), "hi").is_err()
        );
        fs::remove_dir_all(&base).ok();
    }
}
