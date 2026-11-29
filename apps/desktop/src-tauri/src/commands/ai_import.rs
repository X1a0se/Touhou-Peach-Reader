//! AI 智能导入：DeepSeek 官方的窄命令（chat / ocr）与进程内密钥。
//!
//! 安全边界：
//! - 端点固定为 https://api.deepseek.com，模型与识别用途都有白名单，不接受任意 URL；
//! - API Key 只存在进程内存（Mutex<Option<String>>），不写文件、不进日志；
//! - 错误信息只带供应商返回的 message（截断），不含请求体、Key 或图片字节；
//! - OCR 只读取 app data 内的暂存文件（与 fs 命令同一套路径校验），上传后由前端清理。

use std::io::Read;
use std::sync::Mutex;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, State};
use ureq::Agent;

use super::network::{system_proxy, tls_config};

const BASE_URL: &str = "https://api.deepseek.com";
const CHAT_PATH: &str = "/chat/completions";
const OCR_PATH: &str = "/v1/tools/ocr";
const CHAT_TIMEOUT_SECS: u64 = 120;
const OCR_TIMEOUT_SECS: u64 = 180;
const MAX_RESPONSE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_OCR_BYTES: u64 = 100 * 1024 * 1024;
const MAX_ERROR_CHARS: usize = 300;

/// 只允许官方模型名；deepseek-flash 是标签建议用的非思考模型。
const ALLOWED_MODELS: [&str; 2] = ["deepseek-flash", "deepseek-v4-pro"];
const ALLOWED_PURPOSES: [&str; 2] = ["text_recognition", "rich_layout_recognition"];

/// 进程内密钥：应用退出即消失。
#[derive(Default)]
pub struct AiState {
    key: Mutex<Option<String>>,
}

#[derive(Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPayload {
    pub model: String,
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

fn require_key(state: &State<'_, AiState>) -> Result<String, String> {
    let guard = state
        .key
        .lock()
        .map_err(|_| "EIO: 密钥状态锁失效，请重启应用".to_string())?;
    guard
        .clone()
        .ok_or_else(|| "AI_NO_KEY: 还没有设置 DeepSeek API Key".to_string())
}

/// 只供测试与错误映射使用：模型白名单。
pub(crate) fn model_allowed(model: &str) -> bool {
    ALLOWED_MODELS.contains(&model)
}

fn purpose_allowed(purpose: &str) -> bool {
    ALLOWED_PURPOSES.contains(&purpose)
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
    format!("AI_{status}: {}", clip(&message))
}

fn transport_error(error: ureq::Error) -> String {
    match error {
        ureq::Error::Timeout(_) => "AI_TIMEOUT: DeepSeek 请求超时，请检查网络后重试".to_string(),
        ureq::Error::StatusCode(status) => format!("AI_{status}: DeepSeek 请求失败"),
        other => format!("AI_NETWORK: 无法连接 DeepSeek（{other}）"),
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
        .map_err(|error| format!("AI_NETWORK: 读取 DeepSeek 响应失败（{error}）"))?;

    if !(200..300).contains(&status) {
        return Err(http_error(status, &body));
    }
    serde_json::from_str(&body)
        .map_err(|_| "AI_BAD_RESPONSE: DeepSeek 返回了无法解析的结果".to_string())
}

fn build_chat_body(payload: &ChatPayload) -> Result<Value, String> {
    if !model_allowed(&payload.model) {
        return Err("EINVAL: 不支持的模型".to_string());
    }
    if payload.messages.is_empty() {
        return Err("EINVAL: 没有要发送的消息".to_string());
    }

    let mut body = json!({
        "model": payload.model,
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
        body["response_format"] = json!({ "type": "json_object" });
    }
    if payload.thinking == Some(false) {
        // DeepSeek 的非思考模式
        body["thinking"] = json!({ "type": "disabled" });
    }
    Ok(body)
}

fn send_chat(key: &str, body: Value) -> Result<Value, String> {
    let agent = agent_for(CHAT_TIMEOUT_SECS);
    let response = agent
        .post(&format!("{BASE_URL}{CHAT_PATH}"))
        .header("Authorization", &format!("Bearer {key}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .send(body.to_string())
        .map_err(transport_error)?;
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

fn send_ocr(key: &str, file_name: &str, bytes: Vec<u8>, purpose: &str) -> Result<Value, String> {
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
    let response = agent
        .post(&format!("{BASE_URL}{OCR_PATH}"))
        .header("Authorization", &format!("Bearer {key}"))
        .header("Content-Type", &format!("multipart/form-data; boundary={boundary}"))
        .header("Accept", "application/json")
        .send(body)
        .map_err(transport_error)?;
    read_json(response)
}

#[tauri::command]
pub fn ai_set_key(state: State<'_, AiState>, key: String) -> Result<(), String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err("EINVAL: API Key 不能为空".to_string());
    }
    if trimmed.len() > 200 {
        return Err("EINVAL: API Key 过长".to_string());
    }
    let mut guard = state
        .key
        .lock()
        .map_err(|_| "EIO: 密钥状态锁失效，请重启应用".to_string())?;
    *guard = Some(trimmed.to_string());
    Ok(())
}

#[tauri::command]
pub fn ai_clear_key(state: State<'_, AiState>) -> Result<(), String> {
    let mut guard = state
        .key
        .lock()
        .map_err(|_| "EIO: 密钥状态锁失效，请重启应用".to_string())?;
    *guard = None;
    Ok(())
}

#[tauri::command]
pub fn ai_key_status(state: State<'_, AiState>) -> Result<bool, String> {
    let guard = state
        .key
        .lock()
        .map_err(|_| "EIO: 密钥状态锁失效，请重启应用".to_string())?;
    Ok(guard.is_some())
}

#[tauri::command]
pub async fn ai_chat(
    app: AppHandle,
    state: State<'_, AiState>,
    request: ChatPayload,
) -> Result<Value, String> {
    let _ = app;
    let key = require_key(&state)?;
    let body = build_chat_body(&request)?;
    tauri::async_runtime::spawn_blocking(move || send_chat(&key, body))
        .await
        .map_err(|error| format!("EIO: {error}"))?
}

#[tauri::command]
pub async fn ai_ocr(
    app: AppHandle,
    state: State<'_, AiState>,
    path: String,
    purpose: String,
) -> Result<Value, String> {
    let key = require_key(&state)?;
    if !purpose_allowed(&purpose) {
        return Err("EINVAL: 不支持的识别用途".to_string());
    }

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

    tauri::async_runtime::spawn_blocking(move || send_ocr(&key, &file_name, bytes, &purpose))
        .await
        .map_err(|error| format!("EIO: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unknown_model_and_purpose() {
        assert!(model_allowed("deepseek-flash"));
        assert!(!model_allowed("deepseek-reasoner"));
        assert!(purpose_allowed("text_recognition"));
        assert!(!purpose_allowed("anything_else"));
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
}
