use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::redirect::Policy;
use reqwest::{Client, Method, Url};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::State;

const DEFAULT_REQUEST_TIMEOUT_MS: u64 = 60_000;
const MIN_REQUEST_TIMEOUT_MS: u64 = 1_000;
const MAX_REQUEST_TIMEOUT_MS: u64 = 180_000;
const CONNECT_TIMEOUT_SECS: u64 = 30;
const MAX_REDIRECTS: usize = 10;

#[derive(Default)]
pub struct NativeHttpState {
  client: Mutex<Option<Client>>,
  streams: Arc<Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>>,
  next_stream_id: AtomicU64,
  install_in_progress: Arc<AtomicBool>,
  downloaded_installer: Mutex<Option<(String, std::path::PathBuf)>>,
}

struct InstallLockGuard(Arc<AtomicBool>);

impl Drop for InstallLockGuard {
  fn drop(&mut self) {
    self.0.store(false, Ordering::SeqCst);
  }
}

impl NativeHttpState {
  fn get_client(&self) -> Result<Client, String> {
    let mut guard = self
      .client
      .lock()
      .map_err(|_| "Native HTTP state is poisoned".to_owned())?;
    if let Some(existing) = guard.as_ref() {
      return Ok(existing.clone());
    }
    let client = Client::builder()
      .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
      .redirect(Policy::custom(|attempt| {
        if attempt.previous().len() >= MAX_REDIRECTS {
          attempt.stop()
        } else if is_allowed_url(attempt.url()) {
          attempt.follow()
        } else {
          attempt.error("Blocked redirect to disallowed URL scheme or host")
        }
      }))
      .build()
      .map_err(|error| format!("Failed to initialize native HTTP client: {error}"))?;
    *guard = Some(client.clone());
    Ok(client)
  }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeHttpRequest {
  pub url: String,
  pub method: String,
  #[serde(default)]
  pub headers: HashMap<String, String>,
  pub body: Option<String>,
  pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeHttpResponse {
  pub status: u16,
  pub ok: bool,
  pub headers: HashMap<String, String>,
  pub body: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum NativeHttpStreamEvent {
  Headers {
    status: u16,
    ok: bool,
    headers: HashMap<String, String>,
  },
  Chunk {
    text: String,
  },
  Done,
  Error {
    message: String,
  },
}

fn is_allowed_url(url: &Url) -> bool {
  if !url.username().is_empty() || url.password().is_some() {
    return false;
  }
  match url.scheme() {
    "https" => true,
    "http" => match url.host_str() {
      Some(host) => {
        let lower = host.trim_end_matches('.').to_ascii_lowercase();
        lower == "localhost"
          || lower == "127.0.0.1"
          || lower == "::1"
          || lower == "[::1]"
          || lower.ends_with(".localhost")
      }
      None => false,
    },
    _ => false,
  }
}

fn parse_allowed_url(raw: &str) -> Result<Url, String> {
  let trimmed = raw.trim();
  let url = Url::parse(trimmed).map_err(|error| format!("Invalid URL: {error}"))?;
  if !is_allowed_url(&url) {
    return Err("Only HTTPS URLs or loopback HTTP URLs are allowed.".to_owned());
  }
  Ok(url)
}

fn parse_allowed_method(raw: &str) -> Result<Method, String> {
  let upper = raw.trim().to_ascii_uppercase();
  match upper.as_str() {
    "GET" => Ok(Method::GET),
    "POST" => Ok(Method::POST),
    other => Err(format!("Unsupported HTTP method: {other}")),
  }
}

fn build_request_headers(raw_headers: &HashMap<String, String>) -> HeaderMap {
  let mut out = HeaderMap::new();
  for (name, value) in raw_headers {
    let lower = name.trim().to_ascii_lowercase();
    if lower.is_empty()
      || lower == "host"
      || lower == "content-length"
      || lower == "connection"
      || lower == "transfer-encoding"
      || lower == "accept-encoding"
    {
      continue;
    }
    if let (Ok(header_name), Ok(header_value)) = (
      HeaderName::from_str(&lower),
      HeaderValue::from_str(value.trim()),
    ) {
      out.insert(header_name, header_value);
    }
  }
  out
}

fn collect_response_headers(headers: &HeaderMap) -> HashMap<String, String> {
  let mut out = HashMap::new();
  for (name, value) in headers {
    if let Ok(text) = value.to_str() {
      out.insert(name.as_str().to_ascii_lowercase(), text.to_owned());
    }
  }
  out
}

fn drain_valid_utf8(pending: &mut Vec<u8>) -> String {
  if pending.is_empty() {
    return String::new();
  }
  match std::str::from_utf8(pending) {
    Ok(valid) => {
      let out = valid.to_owned();
      pending.clear();
      out
    }
    Err(err) => {
      let valid_up_to = err.valid_up_to();
      let mut out = if valid_up_to > 0 {
        String::from_utf8_lossy(&pending[..valid_up_to]).into_owned()
      } else {
        String::new()
      };
      match err.error_len() {
        None => {
          pending.drain(..valid_up_to);
          out
        }
        Some(invalid_len) => {
          pending.drain(..valid_up_to + invalid_len);
          out.push('\u{FFFD}');
          out
        }
      }
    }
  }
}

#[tauri::command]
pub async fn native_http_request(
  state: State<'_, NativeHttpState>,
  request: NativeHttpRequest,
) -> Result<NativeHttpResponse, String> {
  let url = parse_allowed_url(&request.url)?;
  let method = parse_allowed_method(&request.method)?;
  let headers = build_request_headers(&request.headers);
  let timeout_ms = request
    .timeout_ms
    .unwrap_or(DEFAULT_REQUEST_TIMEOUT_MS)
    .clamp(MIN_REQUEST_TIMEOUT_MS, MAX_REQUEST_TIMEOUT_MS);

  let client = state.get_client()?;
  let mut builder = client
    .request(method, url)
    .headers(headers)
    .timeout(Duration::from_millis(timeout_ms));
  if let Some(body) = request.body {
    builder = builder.body(body);
  }

  let response = builder
    .send()
    .await
    .map_err(|error| format!("Network request failed: {error}"))?;
  let status = response.status().as_u16();
  let ok = response.status().is_success();
  let resp_headers = collect_response_headers(response.headers());
  let body = response
    .text()
    .await
    .map_err(|error| format!("Failed to read HTTP response body: {error}"))?;

  Ok(NativeHttpResponse {
    status,
    ok,
    headers: resp_headers,
    body,
  })
}

#[tauri::command]
pub async fn native_http_stream_start(
  state: State<'_, NativeHttpState>,
  request: NativeHttpRequest,
  on_event: Channel<NativeHttpStreamEvent>,
) -> Result<String, String> {
  let url = parse_allowed_url(&request.url)?;
  let method = parse_allowed_method(&request.method)?;
  let headers = build_request_headers(&request.headers);
  let client = state.get_client()?;

  let request_id = format!(
    "native-http-{}",
    state.next_stream_id.fetch_add(1, Ordering::Relaxed)
  );
  let task_id = request_id.clone();
  let streams = Arc::clone(&state.streams);
  let body_opt = request.body;

  let handle = tauri::async_runtime::spawn(async move {
    let mut builder = client.request(method, url).headers(headers);
    if let Some(body) = body_opt {
      builder = builder.body(body);
    }

    match builder.send().await {
      Ok(response) => {
        let status = response.status().as_u16();
        let ok = response.status().is_success();
        let resp_headers = collect_response_headers(response.headers());
        let _ = on_event.send(NativeHttpStreamEvent::Headers {
          status,
          ok,
          headers: resp_headers,
        });

        let mut stream = response.bytes_stream();
        let mut pending: Vec<u8> = Vec::new();
        let mut finished_cleanly = true;
        while let Some(item) = stream.next().await {
          match item {
            Ok(bytes) => {
              pending.extend_from_slice(&bytes);
              let text = drain_valid_utf8(&mut pending);
              if !text.is_empty() && on_event.send(NativeHttpStreamEvent::Chunk { text }).is_err() {
                finished_cleanly = false;
                break;
              }
            }
            Err(error) => {
              finished_cleanly = false;
              let _ = on_event.send(NativeHttpStreamEvent::Error {
                message: format!("Stream interrupted: {error}"),
              });
              break;
            }
          }
        }
        if finished_cleanly {
          if !pending.is_empty() {
            let tail = String::from_utf8_lossy(&pending).into_owned();
            if !tail.is_empty() {
              let _ = on_event.send(NativeHttpStreamEvent::Chunk { text: tail });
            }
          }
          let _ = on_event.send(NativeHttpStreamEvent::Done);
        }
      }
      Err(error) => {
        let _ = on_event.send(NativeHttpStreamEvent::Error {
          message: format!("Network request failed: {error}"),
        });
      }
    }

    if let Ok(mut map) = streams.lock() {
      map.remove(&task_id);
    }
  });

  if let Ok(mut map) = state.streams.lock() {
    map.insert(request_id.clone(), handle);
  }
  Ok(request_id)
}

#[tauri::command]
pub fn native_http_stream_abort(
  state: State<'_, NativeHttpState>,
  request_id: String,
) -> Result<(), String> {
  if let Ok(mut map) = state.streams.lock() {
    if let Some(handle) = map.remove(&request_id) {
      handle.abort();
    }
  }
  Ok(())
}

const MAX_UPDATE_INSTALLER_BYTES: u64 = 512 * 1024 * 1024;
const PROGRESS_EMIT_INTERVAL_BYTES: u64 = 256 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum NativeUpdateDownloadEvent {
  Progress {
    downloaded: u64,
    total: Option<u64>,
  },
  Launching,
}

fn is_allowed_update_url(url: &Url) -> bool {
  if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
    return false;
  }
  let Some(host) = url.host_str() else {
    return false;
  };
  let lower = host.trim_end_matches('.').to_ascii_lowercase();
  lower == "github.com"
    || lower == "api.github.com"
    || lower.ends_with(".githubusercontent.com")
}

fn sanitize_installer_file_name(raw: &str) -> Result<String, String> {
  let segment = raw.trim().rsplit(['/', '\\']).next().unwrap_or("").trim();
  let cleaned: String = segment
    .chars()
    .map(|ch| {
      if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' || ch == ' ' {
        ch
      } else {
        '_'
      }
    })
    .collect();
  let trimmed = cleaned.trim().trim_start_matches('.');
  if trimmed.is_empty() || trimmed.len() > 140 || !trimmed.to_ascii_lowercase().ends_with(".exe") {
    return Err("Update installer file name must be a valid .exe name".to_owned());
  }
  Ok(trimmed.to_owned())
}

const UPDATE_TEMP_PREFIX: &str = "ecocore-update-";
const STALE_UPDATE_MIN_AGE_SECS: u64 = 60 * 60;

fn is_stale_update_file_name(name: &str) -> bool {
  if !name.starts_with(UPDATE_TEMP_PREFIX) {
    return false;
  }
  let lower = name.to_ascii_lowercase();
  lower.ends_with(".exe") || lower.ends_with(".exe.part")
}

fn cleanup_stale_update_files(temp_dir: &std::path::Path, min_age: Duration) -> u32 {
  let Ok(entries) = std::fs::read_dir(temp_dir) else {
    return 0;
  };
  let now = std::time::SystemTime::now();
  let mut removed: u32 = 0;

  for entry in entries.flatten() {
    let name_os = entry.file_name();
    let Some(name) = name_os.to_str() else {
      continue;
    };
    if !is_stale_update_file_name(name) {
      continue;
    }
    let Ok(meta) = entry.metadata() else {
      continue;
    };
    if !meta.is_file() {
      continue;
    }
    let is_old = meta
      .modified()
      .ok()
      .and_then(|modified| now.duration_since(modified).ok())
      .is_some_and(|age| age >= min_age);
    if !is_old {
      continue;
    }
    // Locked or currently running installers simply return Err and are skipped.
    if std::fs::remove_file(entry.path()).is_ok() {
      removed = removed.saturating_add(1);
    }
  }
  removed
}

/// Removes stale EcoCore installer downloads left in the OS temp directory.
#[tauri::command]
pub fn native_cleanup_update_temp() -> u32 {
  cleanup_stale_update_files(
    &std::env::temp_dir(),
    Duration::from_secs(STALE_UPDATE_MIN_AGE_SECS),
  )
}

/// Downloads a Windows NSIS installer from GitHub Releases into the OS temp
/// directory (streaming progress over a Tauri channel) and launches it.
#[tauri::command]
pub async fn native_download_and_launch_installer(
  state: State<'_, NativeHttpState>,
  url: String,
  file_name: String,
  on_event: Channel<NativeUpdateDownloadEvent>,
) -> Result<(), String> {
  let lock_flag = Arc::clone(&state.install_in_progress);
  if lock_flag
    .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
    .is_err()
  {
    return Err("An update download is already in progress.".to_owned());
  }
  let _install_guard = InstallLockGuard(lock_flag);

  let parsed = Url::parse(url.trim()).map_err(|error| format!("Invalid update URL: {error}"))?;
  if !is_allowed_update_url(&parsed) {
    return Err("Updates may only be downloaded over HTTPS from GitHub Releases.".to_owned());
  }
  let safe_name = sanitize_installer_file_name(&file_name)?;
  let client = state.get_client()?;

  let response = client
    .get(parsed)
    .header(reqwest::header::USER_AGENT, "EcoCore-Design-Studio")
    .header(reqwest::header::ACCEPT, "application/octet-stream")
    .timeout(Duration::from_secs(300))
    .send()
    .await
    .map_err(|error| format!("Failed to download update: {error}"))?;

  if !response.status().is_success() {
    return Err(format!(
      "Update download failed with HTTP {}",
      response.status().as_u16()
    ));
  }

  let total = response.content_length();
  if let Some(len) = total {
    if len == 0 || len > MAX_UPDATE_INSTALLER_BYTES {
      return Err("Update installer size is outside allowed bounds.".to_owned());
    }
  }

  let _ = on_event.send(NativeUpdateDownloadEvent::Progress {
    downloaded: 0,
    total,
  });

  let temp_dir = std::env::temp_dir();
  let _ = cleanup_stale_update_files(&temp_dir, Duration::from_secs(STALE_UPDATE_MIN_AGE_SECS));
  let unique_suffix = format!(
    "{}-{}",
    std::process::id(),
    std::time::SystemTime::now()
      .duration_since(std::time::UNIX_EPOCH)
      .map(|d| d.as_millis())
      .unwrap_or(0)
  );
  let final_path = temp_dir.join(format!("ecocore-update-{unique_suffix}-{safe_name}"));
  let part_path = temp_dir.join(format!("ecocore-update-{unique_suffix}-{safe_name}.part"));

  let mut file = std::fs::File::create(&part_path)
    .map_err(|error| format!("Could not create temp update file: {error}"))?;

  let mut stream = response.bytes_stream();
  let mut downloaded: u64 = 0;
  let mut last_emitted: u64 = 0;

  while let Some(item) = stream.next().await {
    let chunk = match item {
      Ok(bytes) => bytes,
      Err(error) => {
        drop(file);
        let _ = std::fs::remove_file(&part_path);
        return Err(format!("Update download interrupted: {error}"));
      }
    };
    downloaded = downloaded.saturating_add(chunk.len() as u64);
    if downloaded > MAX_UPDATE_INSTALLER_BYTES {
      drop(file);
      let _ = std::fs::remove_file(&part_path);
      return Err("Update installer exceeded maximum allowed size.".to_owned());
    }
    if let Err(error) = std::io::Write::write_all(&mut file, &chunk) {
      drop(file);
      let _ = std::fs::remove_file(&part_path);
      return Err(format!("Could not write update file: {error}"));
    }
    if downloaded.saturating_sub(last_emitted) >= PROGRESS_EMIT_INTERVAL_BYTES
      || total.is_some_and(|expected| downloaded >= expected)
    {
      last_emitted = downloaded;
      let _ = on_event.send(NativeUpdateDownloadEvent::Progress { downloaded, total });
    }
  }

  if downloaded == 0 {
    drop(file);
    let _ = std::fs::remove_file(&part_path);
    return Err("Downloaded update installer was empty.".to_owned());
  }

  let flush_result = std::io::Write::flush(&mut file);
  drop(file);
  if let Err(error) = flush_result {
    let _ = std::fs::remove_file(&part_path);
    return Err(format!("Could not flush update file: {error}"));
  }

  if final_path.exists() {
    let _ = std::fs::remove_file(&final_path);
  }
  if let Err(error) = std::fs::rename(&part_path, &final_path) {
    let _ = std::fs::remove_file(&part_path);
    return Err(format!("Could not finalize update file: {error}"));
  }

  if let Ok(mut guard) = state.downloaded_installer.lock() {
    *guard = Some((safe_name.clone(), final_path.clone()));
  }

  let _ = on_event.send(NativeUpdateDownloadEvent::Launching);
  spawn_installer(&final_path)
}

fn spawn_installer(path: &std::path::Path) -> Result<(), String> {
  #[cfg(windows)]
  {
    match std::process::Command::new(path).spawn() {
      Ok(_) => Ok(()),
      Err(direct_error) => std::process::Command::new("explorer.exe")
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|fallback_error| {
          format!("Could not launch installer: {direct_error} (fallback: {fallback_error})")
        }),
    }
  }
  #[cfg(not(windows))]
  {
    let _ = path;
    Err("Automatic installer launch is currently implemented for Windows only.".to_owned())
  }
}

/// Relaunches a previously downloaded installer from the OS temp directory
/// without re-downloading it. Returns `Ok(false)` if no valid cached file exists.
#[tauri::command]
pub fn native_launch_downloaded_installer(
  state: State<'_, NativeHttpState>,
  file_name: String,
) -> Result<bool, String> {
  let safe_name = sanitize_installer_file_name(&file_name)?;
  let cached_path = {
    let guard = state
      .downloaded_installer
      .lock()
      .map_err(|_| "Native HTTP state is poisoned".to_owned())?;
    match guard.as_ref() {
      Some((name, path)) if name == &safe_name => path.clone(),
      _ => return Ok(false),
    }
  };
  let temp_dir = std::env::temp_dir();
  if !cached_path.starts_with(&temp_dir) || !cached_path.is_file() {
    return Ok(false);
  }
  let size = std::fs::metadata(&cached_path).map(|m| m.len()).unwrap_or(0);
  if size == 0 {
    return Ok(false);
  }
  spawn_installer(&cached_path)?;
  Ok(true)
}

/// Opens a trusted HTTPS GitHub URL in the user's default browser.
#[tauri::command]
pub fn native_open_url(url: String) -> Result<(), String> {
  let parsed = Url::parse(url.trim()).map_err(|error| format!("Invalid URL: {error}"))?;
  if !is_allowed_update_url(&parsed) {
    return Err("Only HTTPS GitHub URLs may be opened directly.".to_owned());
  }
  let target = parsed.as_str().to_owned();
  #[cfg(windows)]
  {
    std::process::Command::new("rundll32.exe")
      .args(["url.dll,FileProtocolHandler", &target])
      .spawn()
      .map_err(|error| format!("Could not open browser: {error}"))?;
    Ok(())
  }
  #[cfg(not(windows))]
  {
    let _ = target;
    Err("Opening URLs natively is currently implemented for Windows only.".to_owned())
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn update_url_allows_only_github_https() {
    assert!(is_allowed_update_url(
      &Url::parse("https://github.com/owner/repo/releases/download/v0.2.0/setup.exe").unwrap()
    ));
    assert!(is_allowed_update_url(
      &Url::parse("https://objects.githubusercontent.com/abc/setup.exe").unwrap()
    ));
    assert!(!is_allowed_update_url(
      &Url::parse("http://github.com/owner/repo/releases/download/v0.2.0/setup.exe").unwrap()
    ));
    assert!(!is_allowed_update_url(
      &Url::parse("https://evil.example/setup.exe").unwrap()
    ));
  }

  #[test]
  fn sanitizer_keeps_only_valid_exe_name() {
    assert_eq!(
      sanitize_installer_file_name("EcoCore Design Studio_0.2.0_x64-setup.exe").unwrap(),
      "EcoCore Design Studio_0.2.0_x64-setup.exe"
    );
    assert_eq!(
      sanitize_installer_file_name("..\\..\\evil\\setup.exe").unwrap(),
      "setup.exe"
    );
    assert!(sanitize_installer_file_name("setup.zip").is_err());
    assert!(sanitize_installer_file_name("").is_err());
  }

  #[test]
  fn stale_cleanup_matches_only_ecocore_update_files() {
    assert!(is_stale_update_file_name("ecocore-update-123-EcoCore_0.2.0_x64-setup.exe"));
    assert!(is_stale_update_file_name("ecocore-update-123-setup.exe.part"));
    assert!(!is_stale_update_file_name("other-app-setup.exe"));
    assert!(!is_stale_update_file_name("ecocore-update-notes.txt"));
    assert!(!is_stale_update_file_name("ecocore-project.studio"));
  }
}
