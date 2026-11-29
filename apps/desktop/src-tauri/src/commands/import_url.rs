//! 公开网页导入：把博客/文章页抓成正文与图片。
//!
//! 安全边界（design §14.3 的 SSRF 要求）：
//! - 只允许 http / https，且逐跳（含重定向）校验目标地址；
//! - 解析出的每个 IP 都必须是公网地址，本机 / 私网 / 链路本地 / 保留段一律拒绝；
//! - 最多 3 次跳转，正文 HTML 上限 5 MiB，单张图片上限 20 MiB；
//! - 图片子请求走同一套校验，避免用 import-url 当成任意内网探测代理。
//!
//! 已知限制：先在 DNS 里校验地址、再由 ureq 自己解析一次，理论上存在
//! DNS rebinding 的时间窗；这里不引入自定义连接器，因为导入只面向用户自己
//! 主动输入的公开文章地址。

use std::io::Read;
use std::net::{IpAddr, Ipv4Addr, ToSocketAddrs};
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Response;
use tauri::Url;
use ureq::Agent;

use super::network::{system_proxy, tls_config};

const MAX_REDIRECTS: usize = 3;
const MAX_HTML_BYTES: u64 = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
const READ_CHUNK: usize = 64 * 1024;
const TIMEOUT_SECS: u64 = 30;

/// 抓到的网页：bytes 用 base64 传，前端按 charset 解码，避免 GBK 站点乱码。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UrlPage {
    pub url: String,
    pub content_type: String,
    pub base64: String,
}

fn is_public_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    !(ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_multicast()
        || ip.is_broadcast()
        || ip.is_documentation()
        || a == 0
        || (a == 100 && (64..=127).contains(&b))
        || (a == 198 && (b == 18 || b == 19))
        || (a == 192 && b == 0)
        || a >= 240)
}

fn is_public_ipv6(ip: std::net::Ipv6Addr) -> bool {
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_public_ipv4(mapped);
    }
    let first = ip.segments()[0];
    !(ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (first & 0xfe00) == 0xfc00
        || (first & 0xffc0) == 0xfe80
        || (first == 0x2001 && ip.segments()[1] == 0x0db8))
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_ipv4(v4),
        IpAddr::V6(v6) => is_public_ipv6(v6),
    }
}

/// 逐跳校验：协议、凭据、主机解析结果都必须是公网。
fn ensure_public(url: &Url) -> Result<(), String> {
    match url.scheme() {
        "http" | "https" => {}
        _ => return Err("EINVAL: 只支持 http 或 https 地址".into()),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("EINVAL: 地址里不能带账号密码".into());
    }
    let host = url
        .host_str()
        .ok_or_else(|| "EINVAL: 地址缺少主机名".to_string())?;
    let port = url.port_or_known_default().unwrap_or(80);
    let addrs: Vec<_> = (host, port)
        .to_socket_addrs()
        .map_err(|_| format!("ENET: 无法解析域名 {host}"))?
        .collect();
    if addrs.is_empty() {
        return Err(format!("ENET: 无法解析域名 {host}"));
    }
    for addr in &addrs {
        if !is_public_ip(addr.ip()) {
            return Err(format!(
                "EBLOCKED: 不允许访问内网或本机地址（{host} → {}）",
                addr.ip()
            ));
        }
    }
    Ok(())
}

fn agent() -> Agent {
    let config = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_global(Some(Duration::from_secs(TIMEOUT_SECS)))
        // 自己跟进重定向，才能逐跳校验
        .max_redirects(0)
        .http_status_as_error(false)
        .user_agent(format!("TouhouPeachReader/{}", env!("CARGO_PKG_VERSION")))
        .proxy(system_proxy())
        .tls_config(tls_config())
        .build();
    Agent::new_with_config(config)
}

fn read_limited(mut reader: impl Read, limit: u64, too_big: &str) -> Result<Vec<u8>, String> {
    let mut data = Vec::new();
    let mut buffer = [0u8; READ_CHUNK];
    loop {
        let read = reader
            .read(&mut buffer)
            .map_err(|error| format!("ENET: 读取失败：{error}"))?;
        if read == 0 {
            break;
        }
        if data.len() as u64 + read as u64 > limit {
            return Err(too_big.to_string());
        }
        data.extend_from_slice(&buffer[..read]);
    }
    Ok(data)
}

/// 抓一个地址：最多 3 次跳转，返回最终地址、类型与字节。
fn fetch(url: &str, accept: &str, limit: u64, too_big: &str) -> Result<(Url, String, Vec<u8>), String> {
    let mut current =
        Url::parse(url).map_err(|_| "EINVAL: 这个地址看起来不像链接".to_string())?;

    for _ in 0..=MAX_REDIRECTS {
        ensure_public(&current)?;
        let response = agent()
            .get(current.as_str())
            .header("Accept", accept)
            .call()
            .map_err(|error| format!("ENET: 访问失败：{error}"))?;
        let status = response.status().as_u16();

        if (300..400).contains(&status) {
            let location = response
                .headers()
                .get("location")
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| "EHTTP: 站点返回了跳转但没有给出目标地址".to_string())?;
            current = current
                .join(location)
                .map_err(|_| "EHTTP: 跳转地址无法解析".to_string())?;
            continue;
        }

        if status == 401 || status == 403 {
            return Err("EACCESS: 这个页面需要登录或不允许抓取，请保存成文件后再导入".into());
        }
        if status == 404 || status == 410 {
            return Err("ENOENT: 页面不存在或已删除".into());
        }
        if !(200..300).contains(&status) {
            return Err(format!("EHTTP: 站点返回 HTTP {status}，请稍后再试"));
        }

        let content_type = response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .to_string();
        let declared = response.body().content_length();
        if declared.is_some_and(|size| size > limit) {
            return Err(too_big.to_string());
        }
        let data = read_limited(response.into_body().into_reader(), limit, too_big)?;
        return Ok((current, content_type, data));
    }

    Err("EHTTP: 跳转次数太多（超过 3 次），请直接使用最终地址".into())
}

fn base64(data: &[u8]) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.encode(data)
}

fn looks_like_html(content_type: &str) -> bool {
    let lower = content_type.to_ascii_lowercase();
    lower.starts_with("text/html") || lower.starts_with("application/xhtml")
}

/// 抓网页正文 HTML（base64 编码，前端按 charset 解码）。
#[tauri::command]
pub async fn import_url_page(url: String) -> Result<UrlPage, String> {
    let (final_url, content_type, data) = tauri::async_runtime::spawn_blocking(move || {
        fetch(
            &url,
            "text/html,application/xhtml+xml",
            MAX_HTML_BYTES,
            "E2BIG: 这个页面超过 5 MB，请保存成文件后再导入",
        )
    })
    .await
    .map_err(|error| format!("EIO: 抓取任务失败：{error}"))??;

    if !content_type.is_empty() && !looks_like_html(&content_type) {
        return Err(format!(
            "EINVAL: 这个地址不是网页（{content_type}），请保存成文件后再导入"
        ));
    }
    if data.is_empty() {
        return Err("ENOENT: 页面内容为空，请保存成文件后再导入".into());
    }

    Ok(UrlPage {
        url: final_url.to_string(),
        content_type,
        base64: base64(&data),
    })
}

/// 抓图片原始字节；前端在同一个校验过的来源下调用。
#[tauri::command]
pub async fn import_url_image(url: String) -> Result<Response, String> {
    let (_, content_type, data) = tauri::async_runtime::spawn_blocking(move || {
        fetch(
            &url,
            "image/*",
            MAX_IMAGE_BYTES,
            "E2BIG: 单张图片超过 20 MB，请保存成文件后再导入",
        )
    })
    .await
    .map_err(|error| format!("EIO: 抓取任务失败：{error}"))??;

    if !content_type.is_empty() && !content_type.to_ascii_lowercase().starts_with("image/") {
        return Err(format!("EINVAL: 这个地址不是图片（{content_type}）"));
    }
    if data.is_empty() {
        return Err("ENOENT: 图片内容为空".into());
    }

    Ok(Response::new(data))
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_loopback_and_private_targets() {
        for url in [
            "http://127.0.0.1/",
            "http://localhost:8080/x",
            "http://10.1.2.3/",
            "http://192.168.1.1/",
            "http://169.254.169.254/latest/meta-data/",
            "http://100.64.0.1/",
            "http://[::1]/",
            "http://[fd00::1]/",
            "http://0.0.0.0/",
        ] {
            let parsed = Url::parse(url).expect(url);
            let error = ensure_public(&parsed).expect_err(url);
            assert!(
                error.starts_with("EBLOCKED") || error.starts_with("EINVAL"),
                "{url} → {error}"
            );
        }
    }

    #[test]
    fn rejects_non_http_schemes_and_credentials() {
        for url in [
            "file:///C:/Windows/win.ini",
            "ftp://example.com/a",
            "https://user:pass@example.com/",
        ] {
            let parsed = Url::parse(url).expect(url);
            assert!(ensure_public(&parsed).is_err(), "{url}");
        }
    }

    #[test]
    fn accepts_public_ipv4_and_ipv6() {
        assert!(is_public_ip("1.1.1.1".parse().unwrap()));
        assert!(is_public_ip("2606:4700:4700::1111".parse().unwrap()));
        assert!(!is_public_ip("198.18.0.1".parse().unwrap()));
        assert!(!is_public_ip("240.0.0.1".parse().unwrap()));
        assert!(!is_public_ip("::ffff:10.0.0.1".parse().unwrap()));
    }

    #[test]
    fn recognises_html_content_types() {
        assert!(looks_like_html("text/html; charset=utf-8"));
        assert!(looks_like_html("application/xhtml+xml"));
        assert!(!looks_like_html("image/png"));
        assert!(!looks_like_html(""));
    }
}

