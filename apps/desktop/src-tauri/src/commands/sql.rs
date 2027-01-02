//! SQLite 命令与图片协议（本地数据库）。
//!
//! 所有路径都先过 `fs::resolve*`，与文件命令一样限制在 app data 目录内。
//! SQL 查询只返回 null/整数/浮点/文本；图片 BLOB 走专用二进制命令与自定义协议。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use rusqlite::types::ValueRef;
use rusqlite::{params_from_iter, Connection};
use serde::{Deserialize, Serialize};
use tauri::http::header::{CACHE_CONTROL, CONTENT_LENGTH, CONTENT_TYPE};
use tauri::http::StatusCode;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

use super::zip::EntryProgress;

use super::fs::{resolve, resolve_for_write, resolve_without_creating};

#[derive(Deserialize)]
pub struct SqlStatement {
    sql: String,
    #[serde(default)]
    params: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlFileSource {
    file: String,
    #[serde(default)]
    kind: Option<String>,
}

#[derive(Deserialize)]
pub struct SqlBulkStatement {
    sql: String,
    #[serde(default)]
    params: Vec<serde_json::Value>,
    #[serde(default)]
    source: Option<SqlFileSource>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SqlBulkResult {
    statements: u64,
    text_count: u64,
    text_bytes: u64,
    blob_count: u64,
    blob_bytes: u64,
}

#[derive(Serialize)]
#[serde(untagged)]
enum SqlCell {
    Null,
    Integer(i64),
    Real(f64),
    Text(String),
}

fn sql_err(error: rusqlite::Error) -> String {
    format!("EIO: SQLite 操作失败：{error}")
}

/// SQLite 的 Windows VFS 不接受 Rust canonicalize 产生的 \\?\ 前缀，传给 SQLite 前先还原成普通路径。
fn sqlite_path(path: &Path) -> PathBuf {
    let text = path.as_os_str().to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

const MAX_CACHED_CONNECTIONS: usize = 8;

type ConnectionPool = Mutex<HashMap<PathBuf, Arc<Mutex<Connection>>>>;

fn pool() -> &'static ConnectionPool {
    static POOL: OnceLock<ConnectionPool> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn open_connection(path: &Path, create: bool) -> Result<Connection, String> {
    let path = sqlite_path(path);
    if !create && !path.exists() {
        return Err(format!("ENOENT: 数据库不存在：{}", path.display()));
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("EIO: {e}"))?;
    }
    let connection = Connection::open(&path).map_err(sql_err)?;
    connection
        .busy_timeout(Duration::from_secs(5))
        .map_err(sql_err)?;
    // WAL 模式提升并发读写安全性；只读/特殊文件系统下忽略失败不阻塞打开。
    let _ = connection.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    Ok(connection)
}

/// 复用同路径的 SQLite 连接并保留预编译语句缓存；不改动表结构与 `user_version`。
fn with_connection<T>(
    path: &Path,
    create: bool,
    run: impl FnOnce(&mut Connection) -> Result<T, String>,
) -> Result<T, String> {
    let key = sqlite_path(path);
    if !create && !key.exists() {
        evict_connections_under(&key);
        return Err(format!("ENOENT: 数据库不存在：{}", key.display()));
    }

    let handle = {
        let mut guard = pool()
            .lock()
            .map_err(|_| "EIO: SQLite 连接池锁已损坏".to_string())?;
        if let Some(existing) = guard.get(&key) {
            Arc::clone(existing)
        } else {
            if guard.len() >= MAX_CACHED_CONNECTIONS {
                let idle_key = guard
                    .iter()
                    .find(|(_, conn)| Arc::strong_count(conn) == 1)
                    .map(|(k, _)| k.clone());
                if let Some(evict) = idle_key {
                    guard.remove(&evict);
                }
            }
            let conn = Arc::new(Mutex::new(open_connection(&key, create)?));
            guard.insert(key, Arc::clone(&conn));
            conn
        }
    };

    let mut conn = handle
        .lock()
        .map_err(|_| "EIO: SQLite 连接锁已损坏".to_string())?;
    run(&mut conn)
}

/// 若路径指向 SQLite 伴生文件（`-wal` / `-shm` / `-journal`），返回其对应的主库路径。
fn sqlite_companion_main_path(path: &Path) -> Option<PathBuf> {
    let file_name = path.file_name()?.to_str()?;
    let lower = file_name.to_ascii_lowercase();
    for suffix in ["-wal", "-shm", "-journal"] {
        if lower.ends_with(suffix) && file_name.len() > suffix.len() {
            let main_name = &file_name[..file_name.len() - suffix.len()];
            return Some(path.with_file_name(main_name));
        }
    }
    None
}

fn normalized_for_match(path: &Path) -> PathBuf {
    let plain = sqlite_path(path);
    #[cfg(windows)]
    {
        PathBuf::from(plain.to_string_lossy().to_ascii_lowercase())
    }
    #[cfg(not(windows))]
    {
        plain
    }
}

fn should_evict_cached(cached: &Path, target: &Path, companion_main: Option<&Path>) -> bool {
    let cached_norm = normalized_for_match(cached);
    let target_norm = normalized_for_match(target);
    if cached_norm == target_norm || cached_norm.starts_with(&target_norm) {
        return true;
    }
    if let Some(main) = companion_main {
        let main_norm = normalized_for_match(main);
        if cached_norm == main_norm {
            return true;
        }
    }
    false
}

/// 在删除或重命名文件/目录前关闭该路径下所有已缓存的 SQLite 连接，
/// 避免 Windows 因文件句柄未释放而触发共享冲突。
/// 同时识别 `-wal` / `-shm` / `-journal` 伴生文件，自动驱逐对应主库连接。
pub fn evict_connections_under(path: &Path) {
    let target = sqlite_path(path);
    let companion_main = sqlite_companion_main_path(&target);
    let evicted: Vec<Arc<Mutex<Connection>>> = {
        let Ok(mut guard) = pool().lock() else {
            return;
        };
        let keys: Vec<PathBuf> = guard
            .keys()
            .filter(|cached| should_evict_cached(cached, &target, companion_main.as_deref()))
            .cloned()
            .collect();
        keys.into_iter()
            .filter_map(|key| guard.remove(&key))
            .collect()
    };
    // 等正在执行中的查询释放锁，并把 WAL 刷回主库后再 drop，确保 Windows 下无句柄与 -wal/-shm 残留。
    for handle in evicted {
        if let Ok(conn) = handle.lock() {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
    }
}

/// 显式关闭单个 SQLite 文件或整个目录下的全部缓存连接，并执行 WAL checkpoint(TRUNCATE)。
#[tauri::command]
pub async fn sql_close(app: AppHandle, path: String) -> Result<(), String> {
    let path = resolve_without_creating(&app, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        evict_connections_under(&path);
    })
    .await
    .map_err(|e| format!("EIO: {e}"))?;
    Ok(())
}

fn bind_value(value: &serde_json::Value) -> Result<rusqlite::types::Value, String> {
    match value {
        serde_json::Value::Null => Ok(rusqlite::types::Value::Null),
        serde_json::Value::Bool(flag) => Ok(rusqlite::types::Value::Integer(if *flag { 1 } else { 0 })),
        serde_json::Value::Number(number) => {
            if let Some(integer) = number.as_i64() {
                Ok(rusqlite::types::Value::Integer(integer))
            } else if let Some(real) = number.as_f64() {
                Ok(rusqlite::types::Value::Real(real))
            } else {
                Err(format!("EINVAL: 不支持的 SQL 数字参数：{number}"))
            }
        }
        serde_json::Value::String(text) => Ok(rusqlite::types::Value::Text(text.clone())),
        other => Err(format!("EINVAL: 不支持的 SQL 参数类型：{other}")),
    }
}

fn bind_params(params: &[serde_json::Value]) -> Result<Vec<rusqlite::types::Value>, String> {
    params.iter().map(bind_value).collect()
}

fn cell_of(value: ValueRef<'_>) -> Result<SqlCell, String> {
    match value {
        ValueRef::Null => Ok(SqlCell::Null),
        ValueRef::Integer(integer) => Ok(SqlCell::Integer(integer)),
        ValueRef::Real(real) => Ok(SqlCell::Real(real)),
        ValueRef::Text(bytes) => std::str::from_utf8(bytes)
            .map(|text| SqlCell::Text(text.to_string()))
            .map_err(|e| format!("EIO: SQL 文本不是合法 UTF-8：{e}")),
        ValueRef::Blob(_) => Err("EIO: SQL 查询不能返回 BLOB".to_string()),
    }
}

/// 读取第 0 列的 BLOB；SQLite NULL 也映射为 None，而不是让 rusqlite 抛类型错误。
fn optional_blob_bytes(row: &rusqlite::Row<'_>) -> rusqlite::Result<Option<Vec<u8>>> {
    row.get::<_, Option<Vec<u8>>>(0)
}

/// 普通查询：结果只允许 null / 整数 / 浮点 / 文本。
#[tauri::command]
pub async fn sql_query(
    app: AppHandle,
    path: String,
    sql: String,
    params: Vec<serde_json::Value>,
) -> Result<Vec<serde_json::Map<String, serde_json::Value>>, String> {
    let path = resolve(&app, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        with_connection(&path, false, |connection| {
            let mut statement = connection.prepare_cached(&sql).map_err(sql_err)?;
            let names: Vec<String> = statement
                .column_names()
                .into_iter()
                .map(|name| name.to_string())
                .collect();
            let values = bind_params(&params)?;
            let mut rows = statement.query(params_from_iter(values)).map_err(sql_err)?;
            let mut out = Vec::new();
            while let Some(row) = rows.next().map_err(sql_err)? {
                let mut record = serde_json::Map::with_capacity(names.len());
                for (index, name) in names.iter().enumerate() {
                    let value = row.get_ref(index).map_err(sql_err)?;
                    let cell = cell_of(value)?;
                    let json = serde_json::to_value(cell).map_err(|e| format!("EIO: {e}"))?;
                    record.insert(name.clone(), json);
                }
                out.push(record);
            }
            Ok(out)
        })
    })
    .await
    .map_err(|e| format!("EIO: {e}"))?
}

/// 批量写入：所有语句在同一个事务里执行。
#[tauri::command]
pub async fn sql_batch(
    app: AppHandle,
    path: String,
    statements: Vec<SqlStatement>,
) -> Result<(), String> {
    let path = resolve_for_write(&app, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        with_connection(&path, true, |connection| {
            let transaction = connection.transaction().map_err(sql_err)?;
            for statement in statements {
                let values = bind_params(&statement.params)?;
                let mut prepared = transaction.prepare_cached(&statement.sql).map_err(sql_err)?;
                prepared
                    .execute(params_from_iter(values))
                    .map_err(sql_err)?;
            }
            transaction.commit().map_err(sql_err)
        })
    })
    .await
    .map_err(|e| format!("EIO: {e}"))?
}

/// 批量写入的大导入路径：上万条语句只走一次 IPC、一个事务、一份预编译缓存。
///
/// 语句可以带 source 字段，由 Rust 直接从磁盘读取文件绑定最后一个占位符（文本或 BLOB），
/// 正文与图片字节因此不必穿过 JS 内存与 JSON 序列化。返回的字节量供调用方做写回校验。
#[tauri::command]
pub async fn sql_bulk_write(
    app: AppHandle,
    path: String,
    statements: Vec<SqlBulkStatement>,
    on_progress: Channel<EntryProgress>,
) -> Result<SqlBulkResult, String> {
    let path = resolve_for_write(&app, &path)?;
    let mut prepared_sources: Vec<Option<(PathBuf, bool)>> = Vec::with_capacity(statements.len());
    for statement in &statements {
        match &statement.source {
            None => prepared_sources.push(None),
            Some(source) => {
                let resolved = resolve(&app, &source.file)?;
                let is_text = match source.kind.as_deref() {
                    None | Some("blob") => false,
                    Some("text") => true,
                    Some(other) => {
                        return Err(format!("EINVAL: 不支持的文件来源类型：{other}"));
                    }
                };
                prepared_sources.push(Some((resolved, is_text)));
            }
        }
    }

    tauri::async_runtime::spawn_blocking(move || {
        let report = move |done: u64, total: u64| {
            let _ = on_progress.send(EntryProgress { done, total });
        };
        bulk_write_blocking(path, statements, prepared_sources, Some(&report))
    })
    .await
    .map_err(|e| format!("EIO: {e}"))?
}

/// 一个事务、一份预编译缓存地把整批语句写完。
/// 拆成独立函数是为了能直接测：事务、参数绑定、文件来源与计数都不需要 AppHandle。
fn bulk_write_blocking(
    path: PathBuf,
    statements: Vec<SqlBulkStatement>,
    prepared_sources: Vec<Option<(PathBuf, bool)>>,
    on_progress: Option<&dyn Fn(u64, u64)>,
) -> Result<SqlBulkResult, String> {
    evict_connections_under(&path);
    let mut connection = open_connection(&path, true)?;
    let transaction = connection.transaction().map_err(sql_err)?;
    let mut result = SqlBulkResult::default();
    let total_statements = statements.len() as u64;
    // 每 ~1% 回推一次：上万条语句也只产生一百来次 IPC。
    let step = (total_statements / 100).max(1);
    for (index, (statement, source)) in statements.into_iter().zip(prepared_sources).enumerate() {
        if index as u64 % step == 0 {
            if let Some(callback) = on_progress {
                callback(index as u64, total_statements);
            }
        }
        let mut values = bind_params(&statement.params)?;
        match source {
            None => {}
            Some((file, is_text)) => {
                let bytes = std::fs::read(&file)
                    .map_err(|error| format!("EIO: 读取 {} 失败：{error}", file.display()))?;
                let length = bytes.len() as u64;
                if is_text {
                    let text = String::from_utf8(bytes).map_err(|error| {
                        format!("EIO: {} 不是合法 UTF-8：{error}", file.display())
                    })?;
                    values.push(rusqlite::types::Value::Text(text));
                    result.text_count += 1;
                    result.text_bytes += length;
                } else {
                    values.push(rusqlite::types::Value::Blob(bytes));
                    result.blob_count += 1;
                    result.blob_bytes += length;
                }
            }
        }
        let mut handle = transaction.prepare_cached(&statement.sql).map_err(sql_err)?;
        handle.execute(params_from_iter(values)).map_err(sql_err)?;
        result.statements += 1;
    }
    transaction.commit().map_err(sql_err)?;
    let _ = connection.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    if let Some(callback) = on_progress {
        callback(total_statements, total_statements);
    }
    Ok(result)
}

/// 读取单张图片的 BLOB；没有匹配行时返回空字节，TS 侧映射为 null。
#[tauri::command]
pub async fn sql_read_blob(
    app: AppHandle,
    path: String,
    sql: String,
    params: Vec<serde_json::Value>,
) -> Result<tauri::ipc::Response, String> {
    let path = resolve(&app, &path)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        with_connection(&path, false, |connection| {
            let mut statement = connection.prepare_cached(&sql).map_err(sql_err)?;
            let values = bind_params(&params)?;
            let mut rows = statement.query(params_from_iter(values)).map_err(sql_err)?;
            match rows.next().map_err(sql_err)? {
                Some(row) => Ok(optional_blob_bytes(row).map_err(sql_err)?.unwrap_or_default()),
                None => Ok(Vec::new()),
            }
        })
    })
    .await
    .map_err(|e| format!("EIO: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// 把 BLOB 直接写到目标文件（导出时避免图片字节穿过 JS）。
#[tauri::command]
pub async fn sql_read_blob_to_file(
    app: AppHandle,
    path: String,
    sql: String,
    params: Vec<serde_json::Value>,
    target_path: String,
) -> Result<bool, String> {
    let path = resolve(&app, &path)?;
    let target = resolve_for_write(&app, &target_path)?;
    tauri::async_runtime::spawn_blocking(move || -> Result<bool, String> {
        with_connection(&path, false, |connection| {
            let mut statement = connection.prepare_cached(&sql).map_err(sql_err)?;
            let values = bind_params(&params)?;
            let mut rows = statement.query(params_from_iter(values)).map_err(sql_err)?;
            let Some(row) = rows.next().map_err(sql_err)? else {
                return Ok(false);
            };
            let Some(bytes) = optional_blob_bytes(row).map_err(sql_err)? else {
                return Ok(false);
            };
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent).map_err(|e| format!("EIO: {e}"))?;
            }
            std::fs::write(&target, bytes).map_err(|e| format!("EIO: {e}"))?;
            Ok(true)
        })
    })
    .await
    .map_err(|e| format!("EIO: {e}"))?
}

/// 把字节或 app data 内的文件作为最后一个占位符绑定为 BLOB。
#[tauri::command]
pub async fn sql_write_blob(
    app: AppHandle,
    path: String,
    sql: String,
    params: Vec<serde_json::Value>,
    base64: Option<String>,
    source_path: Option<String>,
) -> Result<(), String> {
    let path = resolve_for_write(&app, &path)?;
    let source = match (base64, source_path) {
        (Some(base64), _) => {
            use base64::Engine as _;
            Some(
                base64::engine::general_purpose::STANDARD
                    .decode(base64.as_bytes())
                    .map_err(|error| format!("EINVAL: 字节内容不是合法 base64：{error}"))?,
            )
        }
        (None, Some(source_path)) => {
            let source = resolve(&app, &source_path)?;
            Some(std::fs::read(&source).map_err(|e| format!("EIO: {e}"))?)
        }
        (None, None) => None,
    };
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        with_connection(&path, true, |connection| {
            let transaction = connection.transaction().map_err(sql_err)?;
            let values = bind_params(&params)?;
            let mut prepared = transaction.prepare_cached(&sql).map_err(sql_err)?;
            match source {
                Some(bytes) => {
                    prepared
                        .execute(rusqlite::params_from_iter(
                            values.into_iter().chain(std::iter::once(
                                rusqlite::types::Value::Blob(bytes),
                            )),
                        ))
                        .map_err(sql_err)?;
                }
                None => {
                    return Err("EINVAL: 缺少 BLOB 来源（base64 或 sourcePath）".to_string());
                }
            }
            drop(prepared);
            transaction.commit().map_err(sql_err)
        })
    })
    .await
    .map_err(|e| format!("EIO: {e}"))?
}

fn safe_segment(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn find_database<R: tauri::Runtime>(app: &AppHandle<R>, database_id: &str) -> Result<PathBuf, String> {
    if !safe_segment(database_id) {
        return Err("EINVAL: 非法的数据库 id".to_string());
    }
    let data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("EIO: 无法定位 app data 目录：{e}"))?;
    let root = data.join("workspace");
    let db = root.join(database_id).join("database.sqlite");
    let db = db
        .canonicalize()
        .map_err(|_| "ENOENT: 数据库不存在".to_string())?;
    let root = root.canonicalize().map_err(|e| format!("EIO: {e}"))?;
    if !db.starts_with(&root) {
        return Err("EACCES: 数据库路径越界".to_string());
    }
    Ok(db)
}

fn mime_of(value: Option<String>) -> String {
    match value {
        Some(mime)
            if mime.starts_with("image/")
                && mime.len() <= 100
                && mime.chars().all(|c| c.is_ascii_graphic()) =>
        {
            mime
        }
        _ => "application/octet-stream".to_string(),
    }
}

fn protocol_error(status: StatusCode, message: &str) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(CACHE_CONTROL, "no-store")
        .body(message.as_bytes().to_vec())
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

/// 自定义协议：`/image/{databaseId}/{imageId}` 从 database.sqlite 读取图片 BLOB。
pub fn image_response<R: tauri::Runtime>(
    app: &AppHandle<R>,
    uri: &tauri::http::Uri,
) -> tauri::http::Response<Vec<u8>> {
    let segments: Vec<&str> = uri.path().trim_matches('/').split('/').collect();
    if segments.len() != 3 || segments[0] != "image" {
        return protocol_error(StatusCode::BAD_REQUEST, "无效的图片地址");
    }
    let database_id = segments[1];
    let image_id = segments[2];
    if !safe_segment(database_id) || !safe_segment(image_id) {
        return protocol_error(StatusCode::BAD_REQUEST, "无效的图片地址");
    }

    let db = match find_database(app, database_id) {
        Ok(path) => sqlite_path(&path),
        Err(_) => return protocol_error(StatusCode::NOT_FOUND, "图片不存在"),
    };
    let result = with_connection(&db, false, |connection| -> Result<(Vec<u8>, String), String> {
        let mut statement = connection
            .prepare_cached("SELECT data, mime FROM images WHERE id = ?1 AND data IS NOT NULL")
            .map_err(sql_err)?;
        let mut rows = statement.query([image_id]).map_err(sql_err)?;
        let Some(row) = rows.next().map_err(sql_err)? else {
            return Err("ENOENT: 图片不存在".to_string());
        };
        let bytes = optional_blob_bytes(row)
            .map_err(sql_err)?
            .ok_or_else(|| "ENOENT: 图片不存在".to_string())?;
        let mime = mime_of(row.get::<_, Option<String>>(1).map_err(sql_err)?);
        Ok((bytes, mime))
    });

    match result {
        Ok((bytes, mime)) => tauri::http::Response::builder()
            .status(StatusCode::OK)
            .header(CONTENT_TYPE, mime)
            .header(CONTENT_LENGTH, bytes.len().to_string())
            .header(CACHE_CONTROL, "no-store")
            .body(bytes)
            .unwrap_or_else(|_| protocol_error(StatusCode::INTERNAL_SERVER_ERROR, "图片读取失败")),
        Err(_) => protocol_error(StatusCode::NOT_FOUND, "图片不存在"),
    }
}

#[cfg(test)]
mod sqlite_path_tests {
    use super::sqlite_path;
    use std::path::{Path, PathBuf};

    #[test]
    fn strips_windows_verbatim_prefix() {
        assert_eq!(
            sqlite_path(Path::new(r"\\?\C:\Temp\a.sqlite")),
            PathBuf::from(r"C:\Temp\a.sqlite")
        );
        assert_eq!(
            sqlite_path(Path::new(r"\\?\UNC\server\share\a.sqlite")),
            PathBuf::from(r"\\server\share\a.sqlite")
        );
        assert_eq!(
            sqlite_path(Path::new(r"C:\Temp\a.sqlite")),
            PathBuf::from(r"C:\Temp\a.sqlite")
        );
    }
}

#[cfg(test)]
mod blob_tests {
    use super::optional_blob_bytes;
    use rusqlite::Connection;

    #[test]
    fn reads_null_blob_as_none_and_bytes_as_some() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE images(id TEXT PRIMARY KEY, data BLOB);
                 INSERT INTO images(id, data) VALUES ('null-row', NULL), ('blob-row', x'0102');",
            )
            .unwrap();
        let mut statement = connection
            .prepare("SELECT data FROM images WHERE id = ?1")
            .unwrap();
        let null_row = statement
            .query_row(["null-row"], |row| optional_blob_bytes(row))
            .unwrap();
        assert_eq!(null_row, None);
        let blob_row = statement
            .query_row(["blob-row"], |row| optional_blob_bytes(row))
            .unwrap();
        assert_eq!(blob_row, Some(vec![1, 2]));
    }
}

#[cfg(test)]
mod bulk_write_tests {
    use super::{bulk_write_blocking, SqlBulkStatement, SqlFileSource};
    use rusqlite::Connection;
    use std::path::{Path, PathBuf};

    /// 临时目录放在 crates 自己的 target 下，避免写到系统 TEMP 之外的位置。
    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::current_dir()
            .unwrap()
            .join("target")
            .join("test-tmp")
            .join(format!("tpr-sqlbulk-{name}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn with_source(
        sql: &str,
        params: Vec<serde_json::Value>,
        source: Option<SqlFileSource>,
    ) -> SqlBulkStatement {
        SqlBulkStatement {
            sql: sql.to_string(),
            params,
            source,
        }
    }

    /// 模拟命令里的路径解析：文件来源在这里已经变成真实路径加文本标记。
    fn prepared(statements: &[SqlBulkStatement]) -> Vec<Option<(PathBuf, bool)>> {
        statements
            .iter()
            .map(|statement| {
                statement.source.as_ref().map(|source| {
                    let is_text = matches!(source.kind.as_deref(), Some("text"));
                    (PathBuf::from(&source.file), is_text)
                })
            })
            .collect()
    }

    fn count_tables(path: &Path) -> i64 {
        let connection = Connection::open(path).unwrap();
        connection
            .query_row("SELECT COUNT(*) FROM sqlite_master", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn writes_text_and_blob_sources_in_one_transaction() {
        let dir = temp_dir("roundtrip");
        let md_path = dir.join("a.md");
        let mut markdown = vec![0xEF, 0xBB, 0xBF];
        markdown.extend_from_slice("正文".as_bytes());
        std::fs::write(&md_path, &markdown).unwrap();
        let image_path = dir.join("b.png");
        std::fs::write(&image_path, [1u8, 2, 3, 4]).unwrap();

        let statements = vec![
            with_source(
                "CREATE TABLE contents(id TEXT PRIMARY KEY, body TEXT)",
                vec![],
                None,
            ),
            with_source(
                "CREATE TABLE images(id TEXT PRIMARY KEY, data BLOB)",
                vec![],
                None,
            ),
            with_source(
                "INSERT INTO contents(id, body) VALUES ('c1', ?1)",
                vec![],
                Some(SqlFileSource {
                    file: md_path.to_string_lossy().into_owned(),
                    kind: Some("text".to_string()),
                }),
            ),
            with_source(
                "INSERT INTO images(id, data) VALUES ('i1', ?1)",
                vec![],
                Some(SqlFileSource {
                    file: image_path.to_string_lossy().into_owned(),
                    kind: None,
                }),
            ),
        ];
        let db = dir.join("out.sqlite");
        let sources = prepared(&statements);
        let result = bulk_write_blocking(db.clone(), statements, sources, None).unwrap();
        assert_eq!(result.statements, 4);
        assert_eq!(result.text_count, 1);
        assert_eq!(result.text_bytes, markdown.len() as u64);
        assert_eq!(result.blob_count, 1);
        assert_eq!(result.blob_bytes, 4);

        let connection = Connection::open(&db).unwrap();
        let stored: Vec<u8> = connection
            .query_row("SELECT CAST(body AS BLOB) FROM contents WHERE id = 'c1'", [], |row| row.get(0))
            .unwrap();
        assert_eq!(stored, markdown, "正文应当原样写入（包含 BOM）");
        let blob: Vec<u8> = connection
            .query_row("SELECT data FROM images WHERE id = 'i1'", [], |row| row.get(0))
            .unwrap();
        assert_eq!(blob, vec![1u8, 2, 3, 4]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rolls_back_every_statement_when_one_fails() {
        let dir = temp_dir("rollback");
        let statements = vec![
            with_source("CREATE TABLE items(id INTEGER PRIMARY KEY)", vec![], None),
            with_source("INSERT INTO items(id) VALUES (1)", vec![], None),
            with_source("INSERT INTO items(id) VALUES (1)", vec![], None),
        ];
        let db = dir.join("out.sqlite");
        let sources = prepared(&statements);
        assert!(bulk_write_blocking(db.clone(), statements, sources, None).is_err());
        assert_eq!(count_tables(&db), 0, "失败时建表语句也必须回滚");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_missing_file_and_invalid_utf8() {
        let dir = temp_dir("missing");
        let absent = dir.join("absent.md");
        let statements = vec![
            with_source("CREATE TABLE contents(id TEXT PRIMARY KEY, body TEXT)", vec![], None),
            with_source(
                "INSERT INTO contents(id, body) VALUES ('c1', ?1)",
                vec![],
                Some(SqlFileSource {
                    file: absent.to_string_lossy().into_owned(),
                    kind: Some("text".to_string()),
                }),
            ),
        ];
        let db = dir.join("out.sqlite");
        let sources = prepared(&statements);
        assert!(bulk_write_blocking(db.clone(), statements, sources, None).is_err());
        assert_eq!(count_tables(&db), 0);

        let broken = dir.join("broken.md");
        std::fs::write(&broken, [0xFFu8, 0xFE]).unwrap();
        let statements = vec![
            with_source("CREATE TABLE contents(id TEXT PRIMARY KEY, body TEXT)", vec![], None),
            with_source(
                "INSERT INTO contents(id, body) VALUES ('c1', ?1)",
                vec![],
                Some(SqlFileSource {
                    file: broken.to_string_lossy().into_owned(),
                    kind: Some("text".to_string()),
                }),
            ),
        ];
        let broken_db = dir.join("broken.sqlite");
        let sources = prepared(&statements);
        assert!(bulk_write_blocking(broken_db.clone(), statements, sources, None).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reuses_cached_connection_and_evicts_before_directory_removal() {
        let dir = temp_dir("pool-evict");
        let db = dir.join("cached.sqlite");

        super::with_connection(&db, true, |conn| {
            conn.execute_batch(
                "CREATE TABLE items(id INTEGER PRIMARY KEY, val TEXT);
                 INSERT INTO items(id, val) VALUES (1, 'ok');",
            )
            .map_err(super::sql_err)
        })
        .unwrap();

        let value: String = super::with_connection(&db, false, |conn| {
            let mut stmt = conn
                .prepare_cached("SELECT val FROM items WHERE id = ?1")
                .map_err(super::sql_err)?;
            stmt.query_row([1], |row| row.get(0))
                .map_err(super::sql_err)
        })
        .unwrap();
        assert_eq!(value, "ok");

        // 驱逐父目录后，Windows 上可直接删除整个目录而不触发文件占用错误。
        super::evict_connections_under(&dir);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn wal_close_flushes_and_allows_staging_cleanup_and_rename() {
        let root = temp_dir("wal-staging-commit");
        let staging = root.join("imports").join("1001");
        let target = root.join("workspace").join("db_test");
        std::fs::create_dir_all(staging.join("articles")).unwrap();
        std::fs::create_dir_all(root.join("workspace")).unwrap();
        std::fs::write(staging.join("manifest.json"), "{}").unwrap();
        std::fs::write(staging.join("articles").join("a1.md"), "hello").unwrap();

        let db = staging.join("database.sqlite");
        super::with_connection(&db, true, |conn| {
            conn.execute_batch(
                "CREATE TABLE items(id INTEGER PRIMARY KEY, val TEXT);
                 INSERT INTO items(id, val) VALUES (1, 'from-wal');",
            )
            .map_err(super::sql_err)
        })
        .unwrap();

        // 模拟读回校验：连接保持在池中，WAL 模式下会产生 -wal / -shm。
        let mode: String = super::with_connection(&db, false, |conn| {
            conn.query_row("PRAGMA journal_mode", [], |row| row.get(0))
                .map_err(super::sql_err)
        })
        .unwrap();
        assert_eq!(mode.to_ascii_lowercase(), "wal");
        assert!(
            staging.join("database.sqlite-wal").exists()
                || staging.join("database.sqlite-shm").exists(),
            "WAL 模式下打开连接时应当生成 -wal/-shm 伴生文件"
        );

        // 显式关闭（等同 sql_close）后，清理其他解压文件并 rename 整个 staging 目录均不应撞锁。
        super::evict_connections_under(&db);
        std::fs::remove_file(staging.join("manifest.json")).unwrap();
        std::fs::remove_dir_all(staging.join("articles")).unwrap();
        std::fs::rename(&staging, &target).unwrap();

        // 读回校验目标库数据完整无丢失。
        let target_db = target.join("database.sqlite");
        let val: String = super::with_connection(&target_db, false, |conn| {
            conn.query_row("SELECT val FROM items WHERE id = 1", [], |row| row.get(0))
                .map_err(super::sql_err)
        })
        .unwrap();
        assert_eq!(val, "from-wal");

        super::evict_connections_under(&root);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn evict_companion_wal_shm_path_releases_parent_connection() {
        let dir = temp_dir("wal-companion-evict");
        let db = dir.join("database.sqlite");
        super::with_connection(&db, true, |conn| {
            conn.execute_batch(
                "CREATE TABLE items(id INTEGER PRIMARY KEY, val TEXT);
                 INSERT INTO items(id, val) VALUES (1, 'locked');",
            )
            .map_err(super::sql_err)
        })
        .unwrap();

        // 直接对 -shm 路径调用 evict（模拟 fs_remove 清理伴生文件），应能自动驱逐主库连接。
        let shm = dir.join("database.sqlite-shm");
        super::evict_connections_under(&shm);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn overwrite_workspace_replace_with_open_wal_connections() {
        let root = temp_dir("wal-overwrite-replace");
        let old_dir = root.join("workspace").join("db_a");
        let bak_dir = root.join("workspace").join("db_a.bak-1");
        let new_dir = root.join("imports").join("2002");
        std::fs::create_dir_all(&old_dir).unwrap();
        std::fs::create_dir_all(&new_dir).unwrap();

        let old_db = old_dir.join("database.sqlite");
        let new_db = new_dir.join("database.sqlite");

        super::with_connection(&old_db, true, |conn| {
            conn.execute_batch(
                "CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT);
                 INSERT INTO meta(k, v) VALUES ('ver', 'v1');",
            )
            .map_err(super::sql_err)
        })
        .unwrap();
        super::with_connection(&new_db, true, |conn| {
            conn.execute_batch(
                "CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT);
                 INSERT INTO meta(k, v) VALUES ('ver', 'v2');",
            )
            .map_err(super::sql_err)
        })
        .unwrap();

        // 模拟同 databaseId 覆盖导入：驱逐新旧连接 -> 旧目录改名 .bak -> 新目录就位 -> 删除 .bak。
        super::evict_connections_under(&new_db);
        super::evict_connections_under(&old_db);
        std::fs::rename(&old_dir, &bak_dir).unwrap();
        std::fs::rename(&new_dir, &old_dir).unwrap();
        std::fs::remove_dir_all(&bak_dir).unwrap();

        // 重新打开 workspace/db_a 必须读到新库 v2，不能命中指向旧路径的僵尸连接。
        let version: String = super::with_connection(&old_db, false, |conn| {
            conn.query_row("SELECT v FROM meta WHERE k = 'ver'", [], |row| row.get(0))
                .map_err(super::sql_err)
        })
        .unwrap();
        assert_eq!(version, "v2");

        super::evict_connections_under(&root);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn migrating_sqlite_wal_close_then_rename_preserves_data() {
        let dir = temp_dir("wal-migrating-rename");
        let migrating = dir.join("database.sqlite.migrating");
        let final_db = dir.join("database.sqlite");

        super::with_connection(&migrating, true, |conn| {
            conn.execute_batch(
                "CREATE TABLE docs(id INTEGER PRIMARY KEY, body TEXT);
                 INSERT INTO docs(id, body) VALUES (1, 'migrated-content');",
            )
            .map_err(super::sql_err)
        })
        .unwrap();

        super::evict_connections_under(&migrating);
        std::fs::rename(&migrating, &final_db).unwrap();

        let body: String = super::with_connection(&final_db, false, |conn| {
            conn.query_row("SELECT body FROM docs WHERE id = 1", [], |row| row.get(0))
                .map_err(super::sql_err)
        })
        .unwrap();
        assert_eq!(body, "migrated-content");

        super::evict_connections_under(&dir);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
