//! 原生网络请求与流式下载（统一代理、流式落盘、SHA-256 校验与取消控制）。
//!
//! - `network_fetch_text`：用于拉取静态更新清单（`app.json` / `db.json`）或 GitHub API，
//!   统一走 Rust 的系统代理与 TLS 配置，避免 WebView 与 Rust 代理行为分裂。
//! - `network_download_to_file`：流式写入 `$APPDATA` 下的临时文件，边写边算 SHA-256，
//!   不把几十 MB 的文件经 JS 内存和 Base64 往返；支持通过 `network_cancel_download` 取消。
//! - `network_download`：保留兼容旧接口（内存返回 `Response`）。

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Url};
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
use ureq::Agent;

use super::fs::resolve_for_write;

/// 与 core 的 DEFAULT_MAX_BYTES 保持一致。
const MAX_BYTES: u64 = 256 * 1024 * 1024;
/// 静态清单/JSON 文本拉取上限（4 MB）。
const MAX_TEXT_BYTES: u64 = 4 * 1024 * 1024;
const READ_CHUNK: usize = 64 * 1024;
const PROGRESS_STEP: u64 = 256 * 1024;

/// 通过 Tauri Channel 发给前端的进度。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub received: u64,
    pub total: Option<u64>,
}

/// 流式落盘下载结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadFileResult {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

type DownloadRegistry = Mutex<HashMap<String, Arc<AtomicBool>>>;

fn active_downloads() -> &'static DownloadRegistry {
    static REGISTRY: OnceLock<DownloadRegistry> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

struct DownloadRegistration {
    id: String,
}

impl Drop for DownloadRegistration {
    fn drop(&mut self) {
        if let Ok(mut guard) = active_downloads().lock() {
            guard.remove(&self.id);
        }
    }
}

fn register_download(id: &str) -> (Arc<AtomicBool>, DownloadRegistration) {
    let flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut guard) = active_downloads().lock() {
        guard.insert(id.to_string(), Arc::clone(&flag));
    }
    (flag, DownloadRegistration { id: id.to_string() })
}

/// GitHub 官方域名白名单。
fn allowed_github_host(host: &str) -> bool {
    host.eq_ignore_ascii_case("github.com")
        || host.eq_ignore_ascii_case("www.github.com")
        || host.eq_ignore_ascii_case("api.github.com")
        || host.eq_ignore_ascii_case("raw.githubusercontent.com")
        || host.eq_ignore_ascii_case("objects.githubusercontent.com")
        || host
            .to_ascii_lowercase()
            .ends_with(".githubusercontent.com")
}

/// 阻止内网/环回/保留主机名，防止自定义镜像或静态源被滥用为内网 SSRF。
fn is_private_or_local_host(host: &str) -> bool {
    let lower = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if lower.is_empty()
        || lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower.ends_with(".internal")
    {
        return true;
    }
    let ip_candidate = lower.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = ip_candidate.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => {
                v4.is_private()
                    || v4.is_loopback()
                    || v4.is_link_local()
                    || v4.is_broadcast()
                    || v4.is_documentation()
                    || v4.is_unspecified()
                    || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
            }
            IpAddr::V6(v6) => {
                v6.is_loopback()
                    || v6.is_unspecified()
                    || v6.is_unique_local()
                    || v6.is_unicast_link_local()
            }
        };
    }
    false
}

fn allowed_url(url: &Url, allow_custom_https: bool) -> bool {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if !matches!(url.port(), None | Some(443)) {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    if is_private_or_local_host(host) {
        return false;
    }
    if allow_custom_https {
        true
    } else {
        allowed_github_host(host)
    }
}

/// 读 Windows 系统代理。环境变量优先，其次 HKCU 的 Internet Settings。
pub(crate) fn system_proxy() -> Option<ureq::Proxy> {
    if let Some(proxy) = ureq::Proxy::try_from_env() {
        return Some(proxy);
    }

    #[cfg(windows)]
    {
        windows_proxy()
    }

    #[cfg(not(windows))]
    {
        None
    }
}

#[cfg(windows)]
fn parse_windows_proxy_server(server: &str) -> Vec<String> {
    let server = server.trim();
    if server.is_empty() {
        return Vec::new();
    }
    let mut candidates = Vec::new();
    if server.contains('=') {
        for prefix in ["https=", "http=", "socks="] {
            if let Some(part) = server
                .split(';')
                .find_map(|item| item.trim().strip_prefix(prefix))
            {
                let trimmed = part.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if trimmed.contains("://") {
                    candidates.push(trimmed.to_string());
                } else if prefix == "socks=" {
                    candidates.push(format!("socks5://{trimmed}"));
                } else {
                    candidates.push(format!("http://{trimmed}"));
                }
            }
        }
    } else if server.contains("://") {
        candidates.push(server.to_string());
    } else {
        candidates.push(format!("http://{server}"));
    }
    candidates
}

#[cfg(windows)]
fn windows_proxy() -> Option<ureq::Proxy> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
        .ok()?;
    let enabled: u32 = key.get_value("ProxyEnable").ok()?;
    if enabled == 0 {
        return None;
    }

    let server: String = key.get_value("ProxyServer").ok()?;
    for uri in parse_windows_proxy_server(&server) {
        if let Ok(proxy) = ureq::Proxy::new(&uri) {
            return Some(proxy);
        }
    }
    None
}

/// AI 命令同样需要系统 TLS；单独抽出避免把下载的时间/重定向策略一起带过去。
pub(crate) fn tls_config() -> TlsConfig {
    // ureq 的默认 TLS provider 是 rustls，但本项目只启用了 native-tls 特性。
    // 必须显式切到 NativeTls，并使用系统根证书（Windows 下是 SChannel）。
    TlsConfig::builder()
        .provider(TlsProvider::NativeTls)
        .root_certs(RootCerts::PlatformVerifier)
        .build()
}

fn build_agent(timeout_secs: u64) -> Agent {
    let tls = tls_config();
    let config = Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_global(Some(Duration::from_secs(timeout_secs)))
        .max_redirects(10)
        .user_agent(format!("TouhouPeachReader/{}", env!("CARGO_PKG_VERSION")))
        .proxy(system_proxy())
        .tls_config(tls)
        .build();
    Agent::new_with_config(config)
}

fn map_ureq_error(error: ureq::Error) -> String {
    match error {
        ureq::Error::StatusCode(code) => format!("EIO: 请求失败（HTTP {code}）"),
        other => format!("EIO: 网络请求失败：{other}"),
    }
}

fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

fn fetch_text_blocking(
    url: &str,
    headers: Option<HashMap<String, String>>,
    allow_custom_https: bool,
) -> Result<String, String> {
    let parsed = Url::parse(url).map_err(|_| "EINVAL: 无效的 https 地址".to_string())?;
    if !allowed_url(&parsed, allow_custom_https) {
        return Err("EINVAL: 不允许请求该地址（仅支持公开 https 地址）".into());
    }

    let mut request = build_agent(30).get(parsed.as_str());
    if let Some(map) = headers {
        for (name, value) in map {
            if !name.trim().is_empty() {
                request = request.header(&name, &value);
            }
        }
    }

    let response = request.call().map_err(map_ureq_error)?;
    let total = response.body().content_length();
    if total.is_some_and(|size| size > MAX_TEXT_BYTES) {
        return Err("E_TOO_LARGE: 响应内容过大".into());
    }

    let mut reader = response.into_body().into_reader();
    let mut data = Vec::with_capacity(total.unwrap_or(4096).min(MAX_TEXT_BYTES) as usize);
    let mut buffer = [0u8; 16 * 1024];
    loop {
        let read = reader
            .read(&mut buffer)
            .map_err(|error| format!("EIO: 读取响应失败：{error}"))?;
        if read == 0 {
            break;
        }
        if (data.len() + read) as u64 > MAX_TEXT_BYTES {
            return Err("E_TOO_LARGE: 响应内容超过 4 MB 上限".into());
        }
        data.extend_from_slice(&buffer[..read]);
    }
    String::from_utf8(data).map_err(|error| format!("EIO: 响应不是合法 UTF-8：{error}"))
}

/// 同步下载核心；不依赖 Tauri Channel，方便单测。
fn download_bytes(
    url: &str,
    mut on_progress: impl FnMut(DownloadProgress) -> bool,
) -> Result<Vec<u8>, String> {
    let parsed =
        Url::parse(url).map_err(|_| "EINVAL: 只支持 GitHub 的 https 下载地址".to_string())?;
    if !allowed_url(&parsed, false) {
        return Err("EINVAL: 只支持 GitHub 的 https 下载地址".into());
    }

    let response = build_agent(300)
        .get(parsed.as_str())
        .header("Accept", "application/octet-stream")
        .call()
        .map_err(map_ureq_error)?;

    let total = response.body().content_length();
    if total.is_some_and(|size| size > MAX_BYTES) {
        return Err("E_TOO_LARGE: 数据库包超过 256 MB 上限".into());
    }
    if !on_progress(DownloadProgress { received: 0, total }) {
        return Err("ECANCELLED: 下载已取消".into());
    }

    let mut reader = response.into_body().into_reader();
    let mut data = Vec::with_capacity(total.unwrap_or(0).min(MAX_BYTES) as usize);
    let mut buffer = [0u8; READ_CHUNK];
    let mut received: u64 = 0;
    let mut reported: u64 = 0;

    loop {
        let read = reader
            .read(&mut buffer)
            .map_err(|error| format!("EIO: 下载失败：{error}"))?;
        if read == 0 {
            break;
        }
        received += read as u64;
        if received > MAX_BYTES {
            return Err("E_TOO_LARGE: 数据库包超过 256 MB 上限".into());
        }
        data.extend_from_slice(&buffer[..read]);

        if received - reported >= PROGRESS_STEP {
            if !on_progress(DownloadProgress { received, total }) {
                return Err("ECANCELLED: 下载已取消".into());
            }
            reported = received;
        }
    }

    if received != reported {
        if !on_progress(DownloadProgress { received, total }) {
            return Err("ECANCELLED: 下载已取消".into());
        }
    }

    Ok(data)
}

fn temp_part_path(dest: &Path) -> PathBuf {
    let file_name = dest
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("download");
    dest.with_file_name(format!("{file_name}.part"))
}

fn stream_to_file(
    mut reader: impl Read,
    dest: &Path,
    total: Option<u64>,
    max_bytes: u64,
    expected_sha256: Option<&str>,
    cancelled: &AtomicBool,
    mut on_progress: impl FnMut(DownloadProgress) -> bool,
) -> Result<DownloadFileResult, String> {
    if total.is_some_and(|size| size > max_bytes) {
        return Err(format!(
            "E_TOO_LARGE: 文件体积超过 {} MB 上限",
            max_bytes / (1024 * 1024)
        ));
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("EIO: 创建下载目录失败：{error}"))?;
    }
    let part = temp_part_path(dest);
    let _ = fs::remove_file(&part);

    let result = (|| -> Result<DownloadFileResult, String> {
        let mut file =
            File::create(&part).map_err(|error| format!("EIO: 创建临时文件失败：{error}"))?;
        let mut hasher = Sha256::new();
        let mut buffer = [0u8; READ_CHUNK];
        let mut received: u64 = 0;
        let mut reported: u64 = 0;

        if cancelled.load(Ordering::Relaxed) || !on_progress(DownloadProgress { received: 0, total })
        {
            return Err("ECANCELLED: 下载已取消".into());
        }

        loop {
            if cancelled.load(Ordering::Relaxed) {
                return Err("ECANCELLED: 下载已取消".into());
            }
            let read = reader
                .read(&mut buffer)
                .map_err(|error| format!("EIO: 下载失败：{error}"))?;
            if read == 0 {
                break;
            }
            received += read as u64;
            if received > max_bytes {
                return Err(format!(
                    "E_TOO_LARGE: 文件体积超过 {} MB 上限",
                    max_bytes / (1024 * 1024)
                ));
            }
            file.write_all(&buffer[..read])
                .map_err(|error| format!("EIO: 写入下载文件失败：{error}"))?;
            hasher.update(&buffer[..read]);

            if received - reported >= PROGRESS_STEP {
                if cancelled.load(Ordering::Relaxed)
                    || !on_progress(DownloadProgress { received, total })
                {
                    return Err("ECANCELLED: 下载已取消".into());
                }
                reported = received;
            }
        }

        file.flush()
            .map_err(|error| format!("EIO: 刷新下载文件失败：{error}"))?;
        drop(file);

        if received != reported && !on_progress(DownloadProgress { received, total }) {
            return Err("ECANCELLED: 下载已取消".into());
        }

        let sha256 = hex_lower(&hasher.finalize());
        if let Some(expected) = expected_sha256 {
            let normalized = expected.trim().to_ascii_lowercase();
            if !normalized.is_empty() && sha256 != normalized {
                return Err("E_CHECKSUM: 下载文件完整性校验失败（SHA-256 不匹配）".into());
            }
        }

        if dest.exists() {
            let _ = fs::remove_file(dest);
        }
        fs::rename(&part, dest).map_err(|error| format!("EIO: 保存下载文件失败：{error}"))?;
        Ok(DownloadFileResult {
            path: dest.to_string_lossy().to_string(),
            size: received,
            sha256,
        })
    })();

    if result.is_err() {
        let _ = fs::remove_file(&part);
    }
    result
}

/// 统一走 Rust 代理与 TLS 拉取 UTF-8 文本/JSON（用于读取静态更新清单与 API）。
#[tauri::command]
pub async fn network_fetch_text(
    url: String,
    headers: Option<HashMap<String, String>>,
    allow_custom_https: Option<bool>,
) -> Result<String, String> {
    let allow_custom = allow_custom_https.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || fetch_text_blocking(&url, headers, allow_custom))
        .await
        .map_err(|error| format!("EIO: 请求任务失败：{error}"))?
}

/// 下载 GitHub Release 资产并返回原始字节（兼容旧调用方）。
#[tauri::command]
pub async fn network_download(
    url: String,
    progress: Channel<DownloadProgress>,
) -> Result<Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        download_bytes(&url, |update| progress.send(update).is_ok())
    })
    .await
    .map_err(|error| format!("EIO: 下载任务失败：{error}"))??;

    Ok(Response::new(bytes))
}

/// 流式下载到 `$APPDATA` 下的目标文件，边写边算 SHA-256，支持取消与镜像源。
#[tauri::command]
pub async fn network_download_to_file(
    app: AppHandle,
    download_id: String,
    url: String,
    dest_path: String,
    expected_sha256: Option<String>,
    max_bytes: Option<u64>,
    allow_custom_https: Option<bool>,
    progress: Channel<DownloadProgress>,
) -> Result<DownloadFileResult, String> {
    if download_id.trim().is_empty() {
        return Err("EINVAL: 缺少 downloadId".into());
    }
    let dest = resolve_for_write(&app, &dest_path)?;
    let allow_custom = allow_custom_https.unwrap_or(false);
    let parsed = Url::parse(&url).map_err(|_| "EINVAL: 无效的 https 下载地址".to_string())?;
    if !allowed_url(&parsed, allow_custom) {
        return Err("EINVAL: 不允许从该地址下载（仅支持公开 https 地址）".into());
    }
    let limit = max_bytes.unwrap_or(MAX_BYTES).min(1024 * 1024 * 1024);

    tauri::async_runtime::spawn_blocking(move || {
        let (cancelled, _guard) = register_download(&download_id);
        let response = build_agent(600)
            .get(parsed.as_str())
            .header("Accept", "application/octet-stream")
            .call()
            .map_err(map_ureq_error)?;
        let total = response.body().content_length();
        let reader = response.into_body().into_reader();
        stream_to_file(
            reader,
            &dest,
            total,
            limit,
            expected_sha256.as_deref(),
            &cancelled,
            |update| progress.send(update).is_ok(),
        )
    })
    .await
    .map_err(|error| format!("EIO: 下载任务失败：{error}"))?
}

/// 取消指定 `download_id` 的流式下载。
#[tauri::command]
pub fn network_cancel_download(download_id: String) -> Result<bool, String> {
    let guard = active_downloads()
        .lock()
        .map_err(|_| "EIO: 下载注册表锁已损坏".to_string())?;
    if let Some(flag) = guard.get(&download_id) {
        flag.store(true, Ordering::Relaxed);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn parse(value: &str) -> Url {
        Url::parse(value).expect("测试 URL 应能解析")
    }

    #[test]
    fn allows_github_download_hosts() {
        assert!(allowed_url(
            &parse("https://github.com/X1a0se/Touhou-Peach-Reader/releases/download/v1.0.0/a.tpr"),
            false
        ));
        assert!(allowed_url(
            &parse("https://raw.githubusercontent.com/X1a0se/Touhou-Peach-Reader/updates/db.json"),
            false
        ));
        assert!(allowed_url(
            &parse("https://api.github.com/repos/X1a0se/Touhou-Peach-Reader/releases/latest"),
            false
        ));
        assert!(allowed_url(
            &parse("https://release-assets.githubusercontent.com/github-production-release-asset/a"),
            false
        ));
        assert!(allowed_url(&parse("https://github.com:443/a"), false));
    }

    #[test]
    fn rejects_unsafe_and_private_urls() {
        assert!(!allowed_url(&parse("http://github.com/a"), false));
        assert!(!allowed_url(&parse("https://evil.com/a"), false));
        assert!(!allowed_url(&parse("https://github.com.evil.com/a"), false));
        assert!(!allowed_url(&parse("https://user:pass@github.com/a"), false));
        assert!(!allowed_url(&parse("https://github.com:8443/a"), false));
        // 自定义 HTTPS 允许公开镜像，但仍拒绝内网/环回地址
        assert!(allowed_url(&parse("https://mirror.example.com/db.json"), true));
        assert!(!allowed_url(&parse("https://localhost/db.json"), true));
        assert!(!allowed_url(&parse("https://127.0.0.1/db.json"), true));
        assert!(!allowed_url(&parse("https://192.168.1.1/db.json"), true));
        assert!(!allowed_url(&parse("https://10.0.0.1/db.json"), true));
    }

    #[test]
    fn streams_to_file_verifies_sha256_and_handles_cancel() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join("tpr-network-stream");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let payload = b"touhou peach reader payload";
        let expected = hex_lower(&Sha256::digest(payload));
        let dest = dir.join("ok.tpr");
        let flag = AtomicBool::new(false);
        let result = stream_to_file(
            Cursor::new(payload),
            &dest,
            Some(payload.len() as u64),
            1024,
            Some(&expected),
            &flag,
            |_| true,
        )
        .expect("校验一致应成功");
        assert_eq!(result.size, payload.len() as u64);
        assert_eq!(result.sha256, expected);
        assert_eq!(fs::read(&dest).unwrap(), payload);

        let bad_dest = dir.join("bad.tpr");
        let err = stream_to_file(
            Cursor::new(payload),
            &bad_dest,
            Some(payload.len() as u64),
            1024,
            Some("0000000000000000000000000000000000000000000000000000000000000000"),
            &flag,
            |_| true,
        )
        .unwrap_err();
        assert!(err.starts_with("E_CHECKSUM:"));
        assert!(!bad_dest.exists());

        let cancel_dest = dir.join("cancel.tpr");
        flag.store(true, Ordering::Relaxed);
        let cancel_err = stream_to_file(
            Cursor::new(payload),
            &cancel_dest,
            Some(payload.len() as u64),
            1024,
            None,
            &flag,
            |_| true,
        )
        .unwrap_err();
        assert!(cancel_err.starts_with("ECANCELLED:"));
        assert!(!cancel_dest.exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
