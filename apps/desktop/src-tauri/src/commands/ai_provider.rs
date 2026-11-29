//! 模型供应商的原生侧：校验 API 根地址，按「目标 + 认证方式」保管 Key。
//!
//! 设计约束（计划 Global Constraints）：
//! - Key 只活在这个进程的内存里，从不落盘、不返回给前端；
//! - 前端只能问「这个目标有没有 Key」，拿不到内容；
//! - 切换目标地址或认证方式，旧 Key 立刻失效，必须重新输入；
//! - 云端只允许 HTTPS，仅本机回环地址可以用 HTTP；
//! - 地址里不允许出现用户名、密码、查询串或片段。

use std::sync::Mutex;

use tauri::State;

#[derive(Clone, Debug, PartialEq, Eq)]
struct StoredKey {
    destination: String,
    key: String,
}

/// 校验并归一化用户在设置页填写的 API 根地址。
pub fn validate_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("EINVAL: 请填写供应商的 API 地址".to_string());
    }
    let Some((scheme, rest)) = trimmed.split_once("://") else {
        return Err("EINVAL: API 地址必须以 https:// 开头".to_string());
    };
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "https" && scheme != "http" {
        return Err("EINVAL: API 地址必须以 https:// 开头".to_string());
    }
    if rest.is_empty() {
        return Err("EINVAL: API 地址缺少主机名".to_string());
    }
    if rest.contains('?') || rest.contains('#') {
        return Err("EINVAL: API 地址不要带查询参数或片段".to_string());
    }
    let (authority, _path) = match rest.find('/') {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, ""),
    };
    if authority.contains('@') {
        return Err("EINVAL: API 地址不要带用户名或密码，密钥请单独填写".to_string());
    }
    let host = host_of(authority);
    if host.is_empty() {
        return Err("EINVAL: API 地址缺少主机名".to_string());
    }
    if scheme == "http" && !is_loopback(host) {
        return Err("EINVAL: 云端供应商必须用 https://，只有本机地址可以用 http://".to_string());
    }
    Ok(trimmed.trim_end_matches('/').to_string())
}

fn host_of(authority: &str) -> &str {
    if let Some((host, port)) = authority.rsplit_once(':') {
        if !port.is_empty() && port.chars().all(|ch| ch.is_ascii_digit()) {
            return host;
        }
    }
    authority
}

fn is_loopback(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    matches!(lower.as_str(), "localhost" | "127.0.0.1" | "[::1]" | "::1")
}

/// 目标签名：地址 + 认证方式。任何一项变化都要求重新输入 Key。
pub fn destination_signature(base_url: &str, auth: &str) -> Result<String, String> {
    let base = validate_base_url(base_url)?;
    let auth = auth.trim().to_ascii_lowercase();
    if auth != "bearer" && auth != "none" {
        return Err("EINVAL: 认证方式只能是 bearer 或 none".to_string());
    }
    Ok(format!("{}|{}", base.to_ascii_lowercase(), auth))
}

/// 单槽 Key 存储：同一时刻只保留一个目标的 Key。
///
/// 换目录地址就整槽替换，所以旧目标再问状态会得到 false——这正是
/// 「切换目标后必须重新输入」的实现方式。
#[derive(Default)]
struct KeySlot {
    current: Mutex<Option<StoredKey>>,
}

impl KeySlot {
    fn store(&self, destination: String, key: String) -> Result<(), String> {
        let trimmed = key.trim();
        if trimmed.is_empty() {
            return Err("EINVAL: API Key 不能为空".to_string());
        }
        if trimmed.len() > 200 {
            return Err("EINVAL: API Key 过长".to_string());
        }
        let mut guard = self
            .current
            .lock()
            .map_err(|_| "EIO: 密钥状态锁失效，请重启应用".to_string())?;
        *guard = Some(StoredKey {
            destination,
            key: trimmed.to_string(),
        });
        Ok(())
    }

    fn status(&self, destination: &str) -> Result<bool, String> {
        let guard = self
            .current
            .lock()
            .map_err(|_| "EIO: 密钥状态锁失效，请重启应用".to_string())?;
        Ok(guard
            .as_ref()
            .is_some_and(|stored| stored.destination == destination))
    }

    fn key_for(&self, destination: &str) -> Result<Option<String>, String> {
        let guard = self
            .current
            .lock()
            .map_err(|_| "EIO: 密钥状态锁失效，请重启应用".to_string())?;
        Ok(guard
            .as_ref()
            .filter(|stored| stored.destination == destination)
            .map(|stored| stored.key.clone()))
    }

    fn clear(&self, destination: &str) -> Result<(), String> {
        let mut guard = self
            .current
            .lock()
            .map_err(|_| "EIO: 密钥状态锁失效，请重启应用".to_string())?;
        if guard
            .as_ref()
            .is_some_and(|stored| stored.destination == destination)
        {
            *guard = None;
        }
        Ok(())
    }
}

/// Tauri 托管状态。Key 没有派生 Debug/Serialize 的实现，避免误打印。
#[derive(Default)]
pub struct ProviderKeyState {
    slot: KeySlot,
}

impl ProviderKeyState {
    /// 只为本次目标取 Key：目标不同就问不到旧 Key。
    pub fn key_for(&self, destination: &str) -> Result<Option<String>, String> {
        self.slot.key_for(destination)
    }
}

#[tauri::command]
pub fn ai_provider_set_key(
    state: State<'_, ProviderKeyState>,
    base_url: String,
    auth: String,
    key: String,
) -> Result<(), String> {
    let destination = destination_signature(&base_url, &auth)?;
    state.slot.store(destination, key)
}

#[tauri::command]
pub fn ai_provider_clear_key(
    state: State<'_, ProviderKeyState>,
    base_url: String,
    auth: String,
) -> Result<(), String> {
    let destination = destination_signature(&base_url, &auth)?;
    state.slot.clear(&destination)
}

#[tauri::command]
pub fn ai_provider_key_status(
    state: State<'_, ProviderKeyState>,
    base_url: String,
    auth: String,
) -> Result<bool, String> {
    let destination = destination_signature(&base_url, &auth)?;
    state.slot.status(&destination)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_redirect_and_invalid_base_url() {
        assert_eq!(
            validate_base_url("https://api.deepseek.com").unwrap(),
            "https://api.deepseek.com"
        );
        assert_eq!(
            validate_base_url("https://openrouter.ai/api/v1/").unwrap(),
            "https://openrouter.ai/api/v1"
        );
        assert_eq!(
            validate_base_url("http://localhost:11434/v1").unwrap(),
            "http://localhost:11434/v1"
        );
        assert_eq!(
            validate_base_url("http://127.0.0.1:11434/v1").unwrap(),
            "http://127.0.0.1:11434/v1"
        );

        for bad in [
            "http://api.example.com/v1",
            "https://user:pass@api.example.com/v1",
            "https://api.example.com/v1?key=1",
            "https://api.example.com/v1#top",
            "ftp://api.example.com/v1",
            "api.example.com",
            "",
        ] {
            assert!(validate_base_url(bad).is_err(), "{bad} 应该被拒绝");
        }
    }

    #[test]
    fn clears_key_on_destination_change() {
        let slot = KeySlot::default();
        let first = destination_signature("https://api.deepseek.com", "bearer").unwrap();
        let second = destination_signature("https://openrouter.ai/api/v1", "bearer").unwrap();
        let same_host_other_auth =
            destination_signature("https://api.deepseek.com", "none").unwrap();

        slot.store(first.clone(), "sk-first".to_string()).unwrap();
        assert!(slot.status(&first).unwrap());
        assert!(!slot.status(&second).unwrap());

        slot.store(second.clone(), "sk-second".to_string()).unwrap();
        assert!(!slot.status(&first).unwrap(), "换目标后旧 Key 必须失效");
        assert!(slot.status(&second).unwrap());

        slot.store(first.clone(), "sk-third".to_string()).unwrap();
        assert!(!slot.status(&same_host_other_auth).unwrap());
        assert!(slot.status(&first).unwrap());

        slot.clear(&second).unwrap();
        assert!(slot.status(&first).unwrap(), "清别的目标不能误删当前 Key");
        slot.clear(&first).unwrap();
        assert!(!slot.status(&first).unwrap());
    }
}
