//! AI 智能导入：按配置的 Route 发 chat / 视觉 chat / DeepSeek OCR 请求。
//!
//! 安全边界：
//! - 地址只从本机设置来，进入前再校验一遍（云端 HTTPS、仅回环可用 HTTP、拒绝用户信息与查询串）；
//! - Key 由 ai_provider::ProviderKeyState 按「地址 + 认证方式」保管，这里只借用、不落盘；
//! - 不跟随重定向：Authorization 头不该被带到确认之外的主机；
//! - 错误信息只带供应商返回的 message（截断），不含请求体、Key 或图片字节；
//! - OCR 只读取 app data 内的暂存文件（与 fs 命令同一套路径校验），上传后由前端清理。

use std::io::Read;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, State};
use ureq::Agent;

use super::ai_provider::{destination_signature, validate_base_url, ProviderKeyState};
use super::network::{system_proxy, tls_config};

const CHAT_PATH: &str = "/chat/completions";
const OCR_PATH: &str = "/v1/tools/ocr";
const CHAT_TIMEOUT_SECS: u64 = 120;
const OCR_TIMEOUT_SECS: u64 = 180;
const MAX_RESPONSE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_OCR_BYTES: u64 = 100 * 1024 * 1024;
const MAX_ERROR_CHARS: usize = 300;
const MAX_MODEL_CHARS: usize = 100;

const ALLOWED_METHODS: [&str; 3] = ["chat", "vision-chat", "deepseek-ocr"];
const ALLOWED_PURPOSES: [&str; 2] = ["text_recognition", "rich_layout_recognition"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: String,
    /// 纯文本，或 OpenAI 兼容的多段内容（视觉请求）
    pub content: Value,
}

/// 一次请求要去的目标；由前端配置展开，原生侧再校验。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteRequest {
    pub base_url: String,
    pub auth: String,
    pub model: String,
    pub method: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPayload {
    pub route: RouteRequest,
    pub messages: Vec<ChatMessage>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub temperature: Option<f32>,
    #[serde(default)]
    pub json: Option<bool>,
    #[serde(default)]
    pub thinking: Option<bool>,
}

/// 校验目标：地址、认证方式、模型名与方法名。
fn checked_route(route: &RouteRequest) -> Result<(String, String), String> {
    let base = validate_base_url(&route.base_url)?;
    let auth = route.auth.trim().to_ascii_lowercase();
    if auth != "bearer" && auth != "none" {
        return Err("EINVAL: 认证方式只能是 bearer 或 none".to_string());
    }
    let model = route.model.trim();
    if model.is_empty() {
        return Err("EINVAL: 请填写模型 ID".to_string());
    }
    if model.chars().count() > MAX_MODEL_CHARS || model.contains(char::is_whitespace) {
        return Err("EINVAL: 模型 ID 不合法".to_string());
    }
    if !ALLOWED_METHODS.contains(&route.method.as_str()) {
        return Err("EINVAL: 不支持的调用方式".to_string());
    }
    Ok((base, auth))
}

fn purpose_allowed(purpose: &str) -> bool {
    ALLOWED_PURPOSES.contains(&purpose)
}

/// 取这次目标的 Key；无认证的兼容端点（如本机 Ollama）不需要 Key。
fn key_for(state: &State<'_, ProviderKeyState>, base: &str, auth: &str) -> Result<Option<String>, String> {
    if auth == "none" {
        return Ok(None);
    }
    let destination = destination_signature(base, auth)?;
    let key = state.key_for(&destination)?;
    key.map(Some)
        .ok_or_else(|| "AI_NO_KEY: 还没有为这个供应商填写 API Key".to_string())
}

/// 兼容端点按配置的根路径追加 chat/completions，保留部署前缀。
pub(crate) fn chat_url(base: &str) -> String {
    format!("{base}{CHAT_PATH}")
}

/// DeepSeek 专用 OCR 固定走 /v1/tools/ocr。
pub(crate) fn ocr_url(base: &str) -> String {
    format!("{base}{OCR_PATH}")
}

fn agent_for(timeout_secs: u64) -> Agent {
    let config = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(30)))
        .timeout_global(Some(Duration::from_secs(timeout_secs)))
        // 不跟随重定向：Authorization 头不该被带到别的主机
        .max_redirects(0)
        // 非 2xx 也要读响应体，才能把供应商的 message 转成可读错误
        .http_status_as_error(false)
        .user_agent(format!("TouhouPeachReader/{}", env!("CARGO_PKG_VERSION")))
        .proxy(system_proxy())
        .tls_config(tls_config())
        .build();
    ureq::Agent::new_with_config(config)
}

fn clip(text: &str) -> String {
    text.chars().take(MAX_ERROR_CHARS).collect()
}

/// 把 HTTP 状态和响应体换成不含敏感信息的错误串（前端按 AI_<status> 前缀映射文案）
fn http_error(status: u16, body: &str) -> String {
    let message = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|value| {
            value
                .get("error")
                .and_then(|error| error.get("message"))
                .and_then(|message| message.as_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "请求失败".to_string());
    let lower = message.to_ascii_lowercase();
    if status == 400 && (lower.contains("response_format") || lower.contains("json_object")) {
        // 明确不支持结构化输出：前端允许同配置回退一次
        return format!("AI_JSON_UNSUPPORTED: {}", clip(&message));
    }
    if status == 404 && (lower.contains("model") || lower.contains("does not exist")) {
        return format!("AI_MODEL_UNAVAILABLE: {}", clip(&message));
    }
    format!("AI_{status}: {}", clip(&message))
}

fn transport_error(error: ureq::Error) -> String {
    match error {
        ureq::Error::Timeout(_) => "AI_TIMEOUT: 请求超时，请检查网络后重试".to_string(),
        ureq::Error::StatusCode(status) => format!("AI_{status}: 请求失败"),
        other => format!("AI_NETWORK: 无法连接模型服务（{other}）"),
    }
}

fn read_json(response: ureq::http::Response<ureq::Body>) -> Result<Value, String> {
    let status = response.status().as_u16();
    let mut body = String::new();
    response
        .into_body()
        .into_reader()
        .take(MAX_RESPONSE_BYTES)
        .read_to_string(&mut body)
        .map_err(|error| format!("AI_NETWORK: 读取响应失败（{error}）"))?;

    if !(200..300).contains(&status) {
        return Err(http_error(status, &body));
    }
    serde_json::from_str(&body).map_err(|_| "AI_BAD_RESPONSE: 模型服务返回了无法解析的结果".to_string())
}

fn build_chat_body(payload: &ChatPayload) -> Result<Value, String> {
    if payload.messages.is_empty() {
        return Err("EINVAL: 没有要发送的消息".to_string());
    }

    let mut body = json!({
        "model": payload.route.model.trim(),
        "messages": payload
            .messages
            .iter()
            .map(|message| json!({ "role": message.role, "content": message.content }))
            .collect::<Vec<_>>(),
        "stream": false,
        "max_tokens": payload.max_tokens.unwrap_or(800),
        "temperature": payload.temperature.unwrap_or(0.0),
    });

    if payload.json == Some(true) {
        // 结构化输出是普遍支持的扩展字段；不认它的供应商返回 400 后由前端回退一次
        body["response_format"] = json!({ "type": "json_object" });
    }
    if payload.thinking == Some(false) {
        // DeepSeek 的非思考模式；其他兼容端点会忽略不认识的字段
        body["thinking"] = json!({ "type": "disabled" });
    }
    Ok(body)
}

fn send_chat(base: &str, key: Option<&str>, body: Value) -> Result<Value, String> {
    let agent = agent_for(CHAT_TIMEOUT_SECS);
    let mut request = agent
        .post(&chat_url(base))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json");
    if let Some(key) = key {
        request = request.header("Authorization", &format!("Bearer {key}"));
    }
    let response = request.send(body.to_string()).map_err(transport_error)?;
    read_json(response)
}

fn mime_of(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".bmp") {
        "image/bmp"
    } else if lower.ends_with(".tif") || lower.ends_with(".tiff") {
        "image/tiff"
    } else if lower.ends_with(".pdf") {
        "application/pdf"
    } else {
        "image/jpeg"
    }
}

/// multipart/form-data 的正文字节；抽取成纯函数方便单测
fn multipart_body(boundary: &str, file_name: &str, mime: &str, bytes: &[u8], purpose: &str) -> Vec<u8> {
    let mut body = Vec::with_capacity(bytes.len() + 512);
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!("Content-Disposition: form-data; name=\"file\"; filename=\"{file_name}\"\r\n").as_bytes(),
    );
    body.extend_from_slice(format!("Content-Type: {mime}\r\n\r\n").as_bytes());
    body.extend_from_slice(bytes);
    body.extend_from_slice(b"\r\n");
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(b"Content-Disposition: form-data; name=\"purpose\"\r\n\r\n");
    body.extend_from_slice(purpose.as_bytes());
    body.extend_from_slice(b"\r\n");
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    body
}

fn send_ocr(base: &str, key: Option<&str>, file_name: &str, bytes: Vec<u8>, purpose: &str) -> Result<Value, String> {
    let boundary = format!(
        "tpr-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_millis())
            .unwrap_or(0)
    );
    let mime = mime_of(file_name);
    let body = multipart_body(&boundary, file_name, mime, &bytes, purpose);

    let agent = agent_for(OCR_TIMEOUT_SECS);
    let mut request = agent
        .post(&ocr_url(base))
        .header("Content-Type", &format!("multipart/form-data; boundary={boundary}"))
        .header("Accept", "application/json");
    if let Some(key) = key {
        request = request.header("Authorization", &format!("Bearer {key}"));
    }
    let response = request.send(body).map_err(transport_error)?;
    read_json(response)
}

#[tauri::command]
pub async fn ai_chat(
    app: AppHandle,
    state: State<'_, ProviderKeyState>,
    request: ChatPayload,
) -> Result<Value, String> {
    let _ = app;
    let (base, auth) = checked_route(&request.route)?;
    let key = key_for(&state, &base, &auth)?;
    let body = build_chat_body(&request)?;
    tauri::async_runtime::spawn_blocking(move || send_chat(&base, key.as_deref(), body))
        .await
        .map_err(|error| format!("EIO: {error}"))?
}

#[tauri::command]
pub async fn ai_ocr(
    app: AppHandle,
    state: State<'_, ProviderKeyState>,
    path: String,
    purpose: String,
    route: RouteRequest,
) -> Result<Value, String> {
    let (base, auth) = checked_route(&route)?;
    if !purpose_allowed(&purpose) {
        return Err("EINVAL: 不支持的识别用途".to_string());
    }
    let key = key_for(&state, &base, &auth)?;

    let resolved = super::fs::resolve(&app, &path)?;
    let meta = std::fs::metadata(&resolved).map_err(|error| format!("EIO: {error}"))?;
    if !meta.is_file() {
        return Err("EINVAL: 识别文件不存在".to_string());
    }
    if meta.len() > MAX_OCR_BYTES {
        return Err("E_TOO_LARGE: 单次识别文件不能超过 100 MB".to_string());
    }
    let file_name = resolved
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("image.png")
        .to_string();
    let bytes = std::fs::read(&resolved).map_err(|error| format!("EIO: {error}"))?;

    tauri::async_runtime::spawn_blocking(move || send_ocr(&base, key.as_deref(), &file_name, bytes, &purpose))
        .await
        .map_err(|error| format!("EIO: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn route(method: &str, base: &str, auth: &str) -> RouteRequest {
        RouteRequest {
            base_url: base.to_string(),
            auth: auth.to_string(),
            model: "some-model".to_string(),
            method: method.to_string(),
        }
    }

    #[test]
    fn rejects_unknown_method_and_purpose() {
        assert!(checked_route(&route("chat", "https://api.deepseek.com", "bearer")).is_ok());
        assert!(checked_route(&route("vision-chat", "https://openrouter.ai/api/v1", "bearer")).is_ok());
        assert!(checked_route(&route("grpc", "https://api.deepseek.com", "bearer")).is_err());
        assert!(checked_route(&route("chat", "http://api.example.com/v1", "bearer")).is_err());
        assert!(checked_route(&route("chat", "https://api.deepseek.com/v1?key=1", "bearer")).is_err());
        assert!(purpose_allowed("text_recognition"));
        assert!(!purpose_allowed("anything_else"));
    }

    #[test]
    fn appends_paths_under_configured_base() {
        assert_eq!(chat_url("https://api.deepseek.com"), "https://api.deepseek.com/chat/completions");
        assert_eq!(
            chat_url("https://openrouter.ai/api/v1"),
            "https://openrouter.ai/api/v1/chat/completions"
        );
        assert_eq!(
            chat_url("http://localhost:11434/v1"),
            "http://localhost:11434/v1/chat/completions"
        );
        assert_eq!(ocr_url("https://api.deepseek.com"), "https://api.deepseek.com/v1/tools/ocr");
    }

    #[test]
    fn multipart_contains_file_and_purpose() {
        let body = multipart_body("BOUND", "page-1.png", "image/png", &[1, 2, 3], "text_recognition");
        let text = String::from_utf8_lossy(&body);
        assert!(text.contains("name=\"file\"; filename=\"page-1.png\""));
        assert!(text.contains("Content-Type: image/png"));
        assert!(text.contains("name=\"purpose\""));
        assert!(text.contains("text_recognition"));
        assert!(text.ends_with("--BOUND--\r\n"));
    }

    #[test]
    fn http_error_keeps_provider_message_only() {
        let message = http_error(402, r#"{"error":{"message":"Insufficient Balance"}}"#);
        assert_eq!(message, "AI_402: Insufficient Balance");
        assert!(!message.contains("sk-"));
    }

    #[test]
    fn marks_json_mode_and_missing_model() {
        assert!(http_error(400, r#"{"error":{"message":"response_format is not supported"}}"#)
            .starts_with("AI_JSON_UNSUPPORTED"));
        assert!(http_error(404, r#"{"error":{"message":"model not found"}}"#)
            .starts_with("AI_MODEL_UNAVAILABLE"));
    }
}
