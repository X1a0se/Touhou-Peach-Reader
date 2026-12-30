//! 应用内程序更新执行器。
//!
//! 仅允许执行位于 `$APPDATA/updates/` 内、扩展名为 `.exe` 的已下载文件（由前端与
//! `network_download_to_file` 完成 SHA-256 校验后传入）。
//! - `installed`：拉起新版 NSIS 安装包并退出当前进程。
//! - `portable`：生成短生命周期 PowerShell 替换脚本，等待当前 PID 退出后备份旧 exe、
//!   原地覆盖并重启新 exe，最后自清理临时文件。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::{AppHandle, Manager};

fn updates_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("EIO: 无法定位 app data 目录：{e}"))?;
    let dir = data_dir.join("updates");
    fs::create_dir_all(&dir).map_err(|e| format!("EIO: 无法创建更新目录：{e}"))?;
    dir.canonicalize()
        .map_err(|e| format!("EIO: 无法规范化更新目录：{e}"))
}

fn validate_update_binary(updates_root: &Path, candidate: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(candidate);
    if !path.is_file() {
        return Err("ENOENT: 更新安装包不存在".to_string());
    }
    let resolved = path
        .canonicalize()
        .map_err(|e| format!("EIO: 无法定位更新文件：{e}"))?;
    if !resolved.starts_with(updates_root) {
        return Err("EACCES: 仅允许执行 updates 目录内的已下载更新包".to_string());
    }
    let is_exe = resolved
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"));
    if !is_exe {
        return Err("EINVAL: 更新包必须是 .exe 文件".to_string());
    }
    Ok(resolved)
}

fn ps_single_quoted(path: &Path) -> String {
    let text = path.to_string_lossy();
    let stripped = text
        .strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .or_else(|| text.strip_prefix(r"\\?\").map(|rest| rest.to_string()))
        .unwrap_or_else(|| text.into_owned());
    format!("'{}'", stripped.replace('\'', "''"))
}

fn build_portable_replace_script(
    pid: u32,
    downloaded_exe: &Path,
    target_exe: &Path,
    script_path: &Path,
) -> String {
    let src = ps_single_quoted(downloaded_exe);
    let dst = ps_single_quoted(target_exe);
    let bak = ps_single_quoted(&target_exe.with_extension("exe.old.bak"));
    let self_ps1 = ps_single_quoted(script_path);
    [
        "$ErrorActionPreference = 'Stop'",
        &format!("$pidToWait = {pid}"),
        &format!("$src = {src}"),
        &format!("$dst = {dst}"),
        &format!("$bak = {bak}"),
        &format!("$self = {self_ps1}"),
        "for ($i = 0; $i -lt 60; $i++) {",
        "  if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) { break }",
        "  Start-Sleep -Milliseconds 500",
        "}",
        "for ($attempt = 0; $attempt -lt 20; $attempt++) {",
        "  try {",
        "    if (Test-Path -LiteralPath $dst) {",
        "      Copy-Item -LiteralPath $dst -Destination $bak -Force",
        "    }",
        "    Copy-Item -LiteralPath $src -Destination $dst -Force",
        "    Remove-Item -LiteralPath $src -Force -ErrorAction SilentlyContinue",
        "    Remove-Item -LiteralPath $bak -Force -ErrorAction SilentlyContinue",
        "    Start-Process -FilePath $dst",
        "    break",
        "  } catch {",
        "    Start-Sleep -Milliseconds 500",
        "  }",
        "}",
        "Remove-Item -LiteralPath $self -Force -ErrorAction SilentlyContinue",
    ]
    .join("\r\n")
}

#[tauri::command]
pub async fn apply_app_update(
    app: AppHandle,
    downloaded_path: String,
    mode: String,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (app, downloaded_path, mode);
        return Err("ENOT_IMPLEMENTED: 当前平台暂不支持应用内自动更新".to_string());
    }

    #[cfg(windows)]
    {
        let updates_root = updates_dir(&app)?;
        let binary = validate_update_binary(&updates_root, &downloaded_path)?;
        match mode.as_str() {
            "installed" => {
                Command::new(&binary)
                    .spawn()
                    .map_err(|e| format!("EIO: 启动新版安装程序失败：{e}"))?;
                app.exit(0);
                Ok(())
            }
            "portable" => {
                let current_exe = std::env::current_exe()
                    .map_err(|e| format!("EIO: 无法定位当前程序路径：{e}"))?;
                let pid = std::process::id();
                let script_path = updates_root.join(format!("apply-portable-{pid}.ps1"));
                let script = build_portable_replace_script(pid, &binary, &current_exe, &script_path);
                fs::write(&script_path, script.as_bytes())
                    .map_err(|e| format!("EIO: 写入更新替换脚本失败：{e}"))?;
                Command::new("powershell.exe")
                    .args([
                        "-NoProfile",
                        "-ExecutionPolicy",
                        "Bypass",
                        "-WindowStyle",
                        "Hidden",
                        "-File",
                    ])
                    .arg(&script_path)
                    .spawn()
                    .map_err(|e| format!("EIO: 启动免安装版替换脚本失败：{e}"))?;
                app.exit(0);
                Ok(())
            }
            other => Err(format!("EINVAL: 未知的更新模式：{other}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_only_exe_inside_updates_dir() {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join("tpr-updater-test");
        let _ = fs::remove_dir_all(&base);
        let updates = base.join("updates");
        fs::create_dir_all(&updates).unwrap();
        let updates_canon = updates.canonicalize().unwrap();

        let good = updates.join("setup.exe");
        fs::write(&good, b"MZ").unwrap();
        assert!(validate_update_binary(&updates_canon, &good.to_string_lossy()).is_ok());

        let wrong_ext = updates.join("setup.bat");
        fs::write(&wrong_ext, b"echo hi").unwrap();
        assert!(validate_update_binary(&updates_canon, &wrong_ext.to_string_lossy()).is_err());

        let outside = base.join("outside.exe");
        fs::write(&outside, b"MZ").unwrap();
        assert!(validate_update_binary(&updates_canon, &outside.to_string_lossy()).is_err());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn generates_portable_replace_script_with_escaped_quotes() {
        let script = build_portable_replace_script(
            4242,
            Path::new(r"\\?\C:\Users\O'Brien\updates\new.exe"),
            Path::new(r"D:\Peach's Reader\东方桃图吧大书库.exe"),
            Path::new(r"C:\Users\O'Brien\updates\apply.ps1"),
        );
        assert!(script.contains("$pidToWait = 4242"));
        assert!(script.contains(r"'C:\Users\O''Brien\updates\new.exe'"));
        assert!(script.contains(r"'D:\Peach''s Reader\东方桃图吧大书库.exe'"));
    }
}
