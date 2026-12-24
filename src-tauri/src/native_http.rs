use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::redirect::Policy;
use reqwest::{Client, Method, Url};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::State;

const DEFAULT_REQUEST_TIMEOUT_MS: u64 = 60_000;
const MIN_REQUEST_TIMEOUT_MS: u64 = 1_000;
const MAX_REQUEST_TIMEOUT_MS: u64 = 180_000;
const CONNECT_TIMEOUT_SECS: u64 = 30;
const MAX_REDIRECTS: usize = 5;

#[derive(Default)]
pub struct NativeHttpState {
  client: Mutex<Option<Client>>,
  streams: Arc<Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>>,
  next_stream_id: AtomicU64,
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
