use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::HashMap;
use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};

#[cfg(windows)]
use rfd::FileDialog;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeProjectFileRef {
  pub token: String,
  pub file_name: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeSavedProjectResult {
  pub file: NativeProjectFileRef,
  pub file_name: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub native_write_ms: Option<f64>,
}

/**
 * v52.18: one streamed (chunked) project write.
 *
 * The single-shot `native_write_project` IPC body had to carry the WHOLE
 * container at once — with 600+ imported images that is a ~1 GB body which
 * the WebView had to materialize in its JS heap AND serialize into the IPC
 * request, on top of the renderer's existing texture budget. The measured
 * result was an OOM-killed renderer: a black window that ignores its Close
 * button. A streamed save flips the shape: the JS side ships bounded chunks
 * (see STREAMED_WRITE_CHUNK_BYTES), Rust appends them to the same
 * temp-sibling file `atomic_write` uses, and only the final commit performs
 * the flush + atomic replace — identical crash semantics, bounded memory.
 */
struct StreamedWriteSession {
  /// The registered file token the stream targets (returned by commit so the
  /// JS side can keep using its existing file-reference bookkeeping).
  file_token: String,
  target: PathBuf,
  temp_path: PathBuf,
  file: File,
  /// "create" (Save As) or "existing" (Save) — same contract as the
  /// single-shot write modes.
  mode: String,
  /// Total bytes the JS side declared at begin; the stream must land on
  /// exactly this many bytes or the commit refuses.
  final_size: u64,
  written: u64,
  trace_id: Option<String>,
  started: Instant,
}

#[derive(Default)]
pub struct NativeFileState {
  files: Mutex<HashMap<String, PathBuf>>,
  next_token: AtomicU64,
  streams: Mutex<HashMap<String, StreamedWriteSession>>,
  next_stream_token: AtomicU64,
  launch_project: Mutex<Option<PathBuf>>,
}

impl NativeFileState {
  /// Captures a `.studio` or `.json` file path passed on the process command
  /// line (for example, when Windows Explorer double-clicks a `.studio` file).
  pub fn seed_launch_project_from_args(&self) {
    if let Some(path) = find_launch_project_in_args(std::env::args_os()) {
      if let Ok(mut slot) = self.launch_project.lock() {
        *slot = Some(path);
      }
    }
  }
  fn register_path(&self, path: PathBuf) -> Result<NativeProjectFileRef, String> {
    let file_name = path
      .file_name()
      .map(|name| name.to_string_lossy().into_owned())
      .ok_or_else(|| format!("Native project path has no file name: {}", path.display()))?;
    let token = format!(
      "native-file-{}",
      self.next_token.fetch_add(1, Ordering::Relaxed)
    );
    self
      .files
      .lock()
      .map_err(|_| "Native project file state is poisoned".to_owned())?
      .insert(token.clone(), path);
    Ok(NativeProjectFileRef { token, file_name })
  }

  fn resolve_token(&self, token: &str) -> Result<PathBuf, String> {
    self
      .files
      .lock()
      .map_err(|_| "Native project file state is poisoned".to_owned())?
      .get(token)
      .cloned()
      .ok_or_else(|| "The native project file handle is no longer available".to_owned())
  }

  /// Retargets every registered token whose path matches `from` after a
  /// rename/move so an open file token keeps resolving to the same document.
  fn repath(&self, from: &Path, to: &Path) {
    if let Ok(mut files) = self.files.lock() {
      let from_key = recent_path_key(from);
      for path in files.values_mut() {
        if recent_path_key(path) == from_key {
          *path = to.to_path_buf();
        }
      }
    }
  }

  /// Drops tokens pointing at a deleted file so stale handles cannot resolve.
  fn unregister_path(&self, target: &Path) {
    if let Ok(mut files) = self.files.lock() {
      let target_key = recent_path_key(target);
      files.retain(|_, path| recent_path_key(path) != target_key);
    }
  }

  fn resolve(&self, file: &NativeProjectFileRef) -> Result<PathBuf, String> {
    self.resolve_token(&file.token)
  }
}

/**
 * Extracts the raw byte payload from an invoke request.
 *
 * Project bytes must travel as the raw IPC body. The former JSON number-array
 * transport measured ~42s of bridge overhead for a ~77MB payload on Windows,
 * so the raw body is mandatory here by design.
 */
fn raw_bytes<'r, 'a>(request: &'r Request<'a>) -> Result<Cow<'r, [u8]>, String> {
  match request.body() {
    InvokeBody::Raw(bytes) => Ok(Cow::Borrowed(bytes.as_slice())),
    InvokeBody::Json(value) => decode_json_bytes(value).map(Cow::Owned),
  }
}

/**
 * Fallback decoder for when WebView2 drops from the `http://ipc.localhost`
 * binary fetch path to JSON `postMessage` (`[u8, ...]` or `{"0": u8, ...}`).
 */
fn decode_json_bytes(value: &serde_json::Value) -> Result<Vec<u8>, String> {
  match value {
    serde_json::Value::Array(items) => {
      let mut out = Vec::with_capacity(items.len());
      for item in items {
        let byte = item
          .as_u64()
          .and_then(|n| u8::try_from(n).ok())
          .ok_or_else(|| {
            "Studio native project command received a non-byte value in JSON array".to_owned()
          })?;
        out.push(byte);
      }
      Ok(out)
    }
    serde_json::Value::Object(map) => {
      let mut out = Vec::with_capacity(map.len());
      for index in 0..map.len() {
        let key = index.to_string();
        let byte = map
          .get(&key)
          .and_then(|v| v.as_u64())
          .and_then(|n| u8::try_from(n).ok())
          .ok_or_else(|| {
            format!(
              "Studio native project commands require a raw byte payload (got JSON object with {} keys)",
              map.len()
            )
          })?;
        out.push(byte);
      }
      Ok(out)
    }
    other => {
      let kind = match other {
        serde_json::Value::Null => "null",
        serde_json::Value::Bool(_) => "boolean",
        serde_json::Value::Number(_) => "number",
        serde_json::Value::String(_) => "string",
        serde_json::Value::Array(_) | serde_json::Value::Object(_) => unreachable!(),
      };
      Err(format!(
        "Studio native project commands require a raw byte payload (got JSON {kind})"
      ))
    }
  }
}

const MAX_FRAMED_META_BYTES: usize = 64 * 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteProjectMeta {
  token: String,
  write_mode: String,
  trace_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteProjectTailMeta {
  token: String,
  start_position: u64,
  final_size: u64,
  expected_source_size: u64,
  trace_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteStreamedChunkMeta {
  session_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AutosaveTailMeta {
  start_position: u64,
  final_size: u64,
  expected_source_size: u64,
}

/**
 * Decodes a self-contained binary IPC frame: `[u32_le meta_len][json_utf8][payload]`.
 * Keeps metadata and raw payload together inside the invoke body so no custom
 * `x-studio-*` HTTP headers ever need to cross WebView2's IPC origin boundary.
 */
fn decode_framed_payload<'a, T: serde::de::DeserializeOwned>(
  bytes: &'a [u8],
) -> Result<(T, &'a [u8]), String> {
  if bytes.len() < 4 {
    return Err("Malformed framed IPC payload: missing metadata length prefix".to_owned());
  }
  let meta_len = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
  if meta_len > MAX_FRAMED_META_BYTES {
    return Err(format!(
      "Malformed framed IPC payload: metadata length {meta_len} exceeds limit"
    ));
  }
  let payload_start = 4usize
    .checked_add(meta_len)
    .ok_or_else(|| "Malformed framed IPC payload: metadata length overflow".to_owned())?;
  if bytes.len() < payload_start {
    return Err(format!(
      "Malformed framed IPC payload: expected {payload_start} header bytes, got {}",
      bytes.len()
    ));
  }
  let meta: T = serde_json::from_slice(&bytes[4..payload_start])
    .map_err(|error| format!("Malformed framed IPC metadata: {error}"))?;
  Ok((meta, &bytes[payload_start..]))
}

fn is_supported_launch_extension(path: &Path) -> bool {
  path
    .extension()
    .and_then(|ext| ext.to_str())
    .is_some_and(|ext| ext.eq_ignore_ascii_case("studio") || ext.eq_ignore_ascii_case("json"))
}

fn find_launch_project_in_args<I, S>(args: I) -> Option<PathBuf>
where
  I: IntoIterator<Item = S>,
  S: AsRef<OsStr>,
{
  for raw in args.into_iter().skip(1) {
    let os = raw.as_ref();
    if os.is_empty() {
      continue;
    }
    if os
      .to_str()
      .is_some_and(|s| s.starts_with('-'))
    {
      continue;
    }
    let path = PathBuf::from(os);
    if is_supported_launch_extension(&path) && path.is_file() {
      return Some(normalized_recent_path(&path));
    }
  }
  None
}

/// Returns and consumes a project file passed on the command line (e.g. from
/// double-clicking a `.studio` file in Windows Explorer). Consuming once keeps
/// reloads or returning to the Start Center from re-opening the file.
#[tauri::command]
pub fn native_take_launch_project(
  state: State<'_, NativeFileState>,
) -> Result<Option<NativeProjectFileRef>, String> {
  let path = state
    .launch_project
    .lock()
    .map_err(|_| "Native project file state is poisoned".to_owned())?
    .take();
  let Some(path) = path else {
    return Ok(None);
  };
  ensure_existing_target(&path).map_err(|error| io_message("open project", &path, error))?;
  let file = state.register_path(path)?;
  Ok(Some(file))
}

#[tauri::command]
pub fn native_open_project(
  state: State<'_, NativeFileState>,
) -> Result<Option<NativeProjectFileRef>, String> {
  let Some(path) = pick_open_path()? else {
    return Ok(None);
  };
  ensure_existing_target(&path).map_err(|error| io_message("open project", &path, error))?;
  let file = state.register_path(path)?;
  Ok(Some(file))
}

/// Returns the complete project bytes for a registered file reference through
/// the optimized binary response path (`tauri::ipc::Response`), never JSON.
///
/// v51.5: with a trace id, prints its own disk-read timing line into the
/// terminal — the JS-side OpenTrace read stage minus this line's time is the
/// IPC transfer + JS conversion overhead.
#[tauri::command]
pub fn native_read_project(
  state: State<'_, NativeFileState>,
  file: NativeProjectFileRef,
  trace_id: Option<String>,
) -> Result<Response, String> {
  let path = state.resolve(&file)?;
  let read_started = Instant::now();
  let bytes = fs::read(&path).map_err(|error| io_message("read project", &path, error))?;
  if let Some(trace_id) = trace_id.as_deref() {
    let read_ms = read_started.elapsed().as_secs_f64() * 1000.0;
    eprintln!(
      "[Studio][OpenTrace] id={trace_id} stage=native-read duration_ms={read_ms:.2} bytes={}",
      bytes.len()
    );
  }
  Ok(Response::new(bytes))
}

/// v51.6: byte length of a registered project file. The ranged open's first
/// call — with it the JS side reads only the container's directory + JSON
/// entries instead of pulling the whole file over the WebView IPC bridge.
#[tauri::command]
pub fn native_project_file_size(
  state: State<'_, NativeFileState>,
  file: NativeProjectFileRef,
) -> Result<u64, String> {
  let path = state.resolve(&file)?;
  project_file_size(&path).map_err(|error| io_message("stat project", &path, error))
}

/// Upper bound for one ranged read; a guard, not a quota — real reads are
/// directory/JSON-sized. Keeps a hostile argument from allocating blindly.
const MAX_READ_RANGE_LENGTH: u64 = 512 * 1024 * 1024;

/// v51.6: reads one byte range of a registered project file. The range is
/// clamped to the file length (an offset past EOF yields an empty payload) so
/// the JS reader never needs to pre-check the size it just stat'ed.
fn read_project_range_at(path: &Path, offset: u64, length: u64) -> io::Result<Vec<u8>> {
  let mut file = File::open(path)?;
  let size = file.metadata()?.len();
  let start = offset.min(size);
  let end = size.min(start.saturating_add(length.min(MAX_READ_RANGE_LENGTH)));
  let range_len = usize::try_from(end - start).unwrap_or(0);
  let mut bytes = vec![0u8; range_len];
  if range_len > 0 {
    file.seek(SeekFrom::Start(start))?;
    file.read_exact(&mut bytes)?;
  }
  Ok(bytes)
}

fn project_file_size(path: &Path) -> io::Result<u64> {
  Ok(fs::metadata(path)?.len())
}

/// v51.6: ships one byte range of the project through the raw binary IPC body
/// (same `tauri::ipc::Response` path as `native_read_project`). The ranged
/// open reads the container's central directory, document.json, and
/// manifest.json through this command — a few megabytes instead of the whole
/// multi-hundred-MB archive, which the WebView2 IPC bridge transfers at a
/// fraction of disk speed (v51.5 trace: 138.65 ms native disk read vs
/// 2126.5 ms JS read stage for a 206 MB project).
///
/// v51.8: async + `spawn_blocking`, and the pump's checksum hint rides along
/// as `expected_crc`. The hydration pump asks for ~200 MB of payload ranges
/// back-to-back; running the disk read (and now the CRC verification, see
/// `crc32`) inside the blocking pool keeps ALL of that off the WebView UI
/// thread, where the JS-side CRC pass used to block in multi-hundred-ms
/// bursts. A mismatch rejects the invoke with a checksum error — the same
/// contract the JS-side verifier had: the entry stays deferred for retry.
#[tauri::command]
pub async fn native_read_project_range(
  state: State<'_, NativeFileState>,
  file: NativeProjectFileRef,
  offset: u64,
  length: u32,
  trace_id: Option<String>,
  expected_crc: Option<u32>,
) -> Result<Response, String> {
  let path = state.resolve(&file)?;
  let read = tauri::async_runtime::spawn_blocking(move || -> Result<(Vec<u8>, f64), String> {
    let read_started = Instant::now();
    let bytes = read_project_range_at(&path, offset, length as u64)
      .map_err(|error| io_message("read project range", &path, error))?;
    let read_ms = read_started.elapsed().as_secs_f64() * 1000.0;
    Ok((bytes, read_ms))
  })
  .await
  .map_err(|error| format!("read project range task failed: {error}"))??;
  let (bytes, read_ms) = read;
  if let Some(expected) = expected_crc {
    let actual = crate::crc32::crc32_ieee(&bytes);
    if actual != expected {
      return Err(format!(
        "Asset payload failed its checksum after hydration: expected {expected:#010x}, got {actual:#010x}"
      ));
    }
  }
  if let Some(trace_id) = trace_id.as_deref() {
    eprintln!(
      "[Studio][OpenTrace] id={trace_id} stage=native-range offset={offset} bytes={} duration_ms={read_ms:.2}",
      bytes.len()
    );
  }
  Ok(Response::new(bytes))
}

/**
 * v51.5: single-line terminal echo of the JS-side trace reports.
 *
 * The frontend traces print with console.info — visible only in the WebView
 * DevTools console — while the Rust traces use eprintln! and land in the
 * launcher terminal. The UI forwards every report here so the terminal shows
 * both. Diagnostics only: this must never fail the traced path.
 */
#[tauri::command]
pub fn native_log(line: String) -> Result<(), String> {
  eprintln!("{}", single_line(&line));
  Ok(())
}

/** Flattens a trace report to one terminal-safe line (newlines become spaces). */
fn single_line(line: &str) -> String {
  line
    .chars()
    .map(|c| if c == '\n' || c == '\r' { ' ' } else { c })
    .collect()
}

/// Shows the Save As dialog and registers the picked path. The bytes are
/// written separately through `native_write_project` (raw body IPC).
#[tauri::command]
pub fn native_begin_save_as(
  state: State<'_, NativeFileState>,
  suggested_name: String,
) -> Result<Option<NativeProjectFileRef>, String> {
  let Some(path) = pick_save_path(&suggested_name)? else {
    return Ok(None);
  };
  let file = state.register_path(path)?;
  Ok(Some(file))
}

/**
 * Atomically writes raw project bytes for a registered file reference.
 *
 * The payload arrives as a framed raw invoke body containing JSON metadata
 * followed by the raw project bytes (no custom IPC headers). `create` writes
 * a fresh Save As target, `existing` refuses to resurrect a deleted file.
 */
#[tauri::command]
pub async fn native_write_project(
  request: Request<'_>,
  state: State<'_, NativeFileState>,
) -> Result<NativeSavedProjectResult, String> {
  let (token, trace_id, mode, bytes) = {
    let raw = raw_bytes(&request)?;
    let (meta, bytes_slice): (WriteProjectMeta, &[u8]) = decode_framed_payload(raw.as_ref())?;
    (meta.token, meta.trace_id, meta.write_mode, bytes_slice.to_vec())
  };
  let path = state.resolve_token(&token)?;

  tauri::async_runtime::spawn_blocking(move || -> Result<NativeSavedProjectResult, String> {
    let write_started = Instant::now();
    let write_result = match mode.as_str() {
      "create" => atomic_write(&path, &bytes),
      "existing" => atomic_write_existing(&path, &bytes),
      other => Err(io::Error::new(
        io::ErrorKind::InvalidInput,
        format!("unsupported native project write mode: {other}"),
      )),
    };
    let native_write_ms = write_started.elapsed().as_secs_f64() * 1000.0;
    if let Some(trace_id) = trace_id.as_deref() {
      eprintln!(
        "[Studio][SaveTrace] id={trace_id} stage=native-write duration_ms={native_write_ms:.2}"
      );
    }
    write_result.map_err(|error| io_message("save project", &path, error))?;
    Ok(saved_project_result(
      &path,
      token,
      trace_id.map(|_| native_write_ms),
    ))
  })
  .await
  .map_err(|error| format!("save project task failed: {error}"))?
}

#[cfg(windows)]
fn pick_open_path() -> Result<Option<PathBuf>, String> {
  Ok(FileDialog::new()
    .add_filter("Studio project", &["studio"])
    .add_filter("Studio JSON", &["json"])
    .pick_file())
}

/**
 * v51 — incremental tail write for an existing `.studio` container.
 *
 * The container format keeps every asset byte before the mutable tail
 * (document.json + manifest.json + central directory), so a save whose asset
 * set did not shrink only needs to rewrite that tail. Shipping just the tail
 * through IPC (kilobytes instead of a full multi-hundred-MB archive) and
 * letting Rust copy the untouched prefix keeps the write's full cost off the
 * WebView main thread — and the atomic temp+replace contract is preserved:
 * the new file is assembled in a temporary sibling, flushed, and only then
 * replaces the target, exactly like `atomic_write`.
 *
 * `expected_source_size` guards against the file having changed underneath
 * the app since the layout was recorded (external edit, sync tool): any
 * mismatch aborts the write so the caller falls back to a full rewrite.
 */
fn tail_write(
  target: &Path,
  start_position: u64,
  final_size: u64,
  expected_source_size: u64,
  tail: &[u8],
) -> io::Result<()> {
  ensure_existing_target(target)?;
  if final_size < start_position {
    return Err(io::Error::new(
      io::ErrorKind::InvalidInput,
      "tail write final size is smaller than its start position",
    ));
  }
  let source_size = fs::metadata(target)?.len();
  if source_size != expected_source_size {
    return Err(io::Error::new(
      io::ErrorKind::InvalidData,
      format!(
        "container changed on disk since the last layout: expected {expected_source_size} bytes, found {source_size}"
      ),
    ));
  }

  let (temp_path, mut temp_file) = create_temp_file(target)?;
  let mut source = File::open(target)?;
  let preparation = (|| {
    // Prefix copy in 1 MiB chunks — bounded memory for multi-GB containers.
    // v51.2: the chunk buffer MUST live on the heap. As a stack array it was
    // about the whole Windows main-thread stack reserve (sync commands — this
    // entire call chain — execute on that thread, and the default reserve is
    // 1 MiB), so the first tail-only autosave or save of a large project
    // killed the process with STATUS_STACK_OVERFLOW (0xc00000fd).
    let mut buffer = vec![0u8; 1024 * 1024];
    let mut remaining = start_position;
    while remaining > 0 {
      let chunk = buffer.len().min(remaining as usize);
      source.read_exact(&mut buffer[..chunk])?;
      temp_file.write_all(&buffer[..chunk])?;
      remaining -= chunk as u64;
    }
    temp_file.write_all(tail)?;
    let written = start_position + tail.len() as u64;
    if written != final_size {
      return Err(io::Error::new(
        io::ErrorKind::InvalidData,
        format!("tail write produced {written} bytes, expected {final_size}"),
      ));
    }
    flush_file(&temp_file)
  })();
  // Close both handles before replacement: Windows refuses to replace a file
  // whose handles are still open.
  drop(source);
  drop(temp_file);

  if let Err(error) = preparation {
    let _ = fs::remove_file(&temp_path);
    return Err(error);
  }
  if let Err(error) = replace_path(&temp_path, target) {
    let _ = fs::remove_file(&temp_path);
    return Err(error);
  }
  Ok(())
}

fn saved_project_result(path: &Path, token: String, native_write_ms: Option<f64>) -> NativeSavedProjectResult {
  let file_name = path
    .file_name()
    .map(|name| name.to_string_lossy().into_owned())
    .unwrap_or_default();
  NativeSavedProjectResult {
    file: NativeProjectFileRef { token, file_name: file_name.clone() },
    file_name,
    native_write_ms,
  }
}

/**
 * Atomic tail-only update of a registered project file. The framed raw IPC
 * body carries the metadata prefix followed by the contiguous tail run (no
 * custom IPC headers). A failed guard (file missing, size mismatch, bad plan)
 * surfaces as an error so the caller rewrites in full.
 */
#[tauri::command]
pub async fn native_write_project_tail(
  request: Request<'_>,
  state: State<'_, NativeFileState>,
) -> Result<NativeSavedProjectResult, String> {
  let (token, trace_id, start_position, final_size, expected_source_size, tail) = {
    let raw = raw_bytes(&request)?;
    let (meta, tail_slice): (WriteProjectTailMeta, &[u8]) = decode_framed_payload(raw.as_ref())?;
    (
      meta.token,
      meta.trace_id,
      meta.start_position,
      meta.final_size,
      meta.expected_source_size,
      tail_slice.to_vec(),
    )
  };
  let path = state.resolve_token(&token)?;

  tauri::async_runtime::spawn_blocking(move || -> Result<NativeSavedProjectResult, String> {
    let write_started = Instant::now();
    let write_result = tail_write(&path, start_position, final_size, expected_source_size, &tail);
    let native_write_ms = write_started.elapsed().as_secs_f64() * 1000.0;
    if let Some(trace_id) = trace_id.as_deref() {
      eprintln!(
        "[Studio][SaveTrace] id={trace_id} stage=native-tail-write duration_ms={native_write_ms:.2}"
      );
    }
    write_result.map_err(|error| io_message("update project", &path, error))?;
    Ok(saved_project_result(
      &path,
      token,
      trace_id.map(|_| native_write_ms),
    ))
  })
  .await
  .map_err(|error| format!("update project task failed: {error}"))?
}

#[cfg(not(windows))]
fn pick_open_path() -> Result<Option<PathBuf>, String> {
  Err("The native Studio file picker is currently implemented for Windows only".to_owned())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeStreamedWriteBegin {
  pub session_id: String,
}

/**
 * v52.18: opens a streamed write session for a registered file reference.
 *
 * The JS side calls this right after the Save/Save-As dialog resolves, then
 * ships the container in bounded chunks through `native_write_streamed_chunk`
 * and finishes with `native_commit_streamed_write`. Everything rides in
 * headers (raw-body commands carry no named arguments): the file token, the
 * write mode (`create` = Save As, `existing` = Save to the open file), and
 * the declared final size the stream must land on exactly.
 */
#[tauri::command]
pub fn native_begin_streamed_write(
  state: State<'_, NativeFileState>,
  token: String,
  write_mode: String,
  final_size: u64,
  trace_id: Option<String>,
) -> Result<NativeStreamedWriteBegin, String> {
  if write_mode != "create" && write_mode != "existing" {
    return Err(format!("unsupported native streamed write mode: {write_mode}"));
  }
  if final_size == 0 {
    return Err("native streamed write declared an empty payload".to_owned());
  }

  let path = state.resolve_token(&token)?;
  if write_mode == "existing" {
    // Fail BEFORE any bytes ship: a Save into a deleted file must surface
    // immediately, not after a gigabyte of chunks.
    ensure_existing_target(&path).map_err(|error| io_message("save project", &path, error))?;
  }
  let (temp_path, file) =
    create_temp_file(&path).map_err(|error| io_message("save project", &path, error))?;
  let session_id = format!(
    "native-stream-{}",
    state.next_stream_token.fetch_add(1, Ordering::Relaxed)
  );
  let session = StreamedWriteSession {
    file_token: token,
    target: path,
    temp_path,
    file,
    mode: write_mode,
    final_size,
    written: 0,
    trace_id,
    started: Instant::now(),
  };
  state
    .streams
    .lock()
    .map_err(|_| "Native project file state is poisoned".to_owned())?
    .insert(session_id.clone(), session);
  Ok(NativeStreamedWriteBegin { session_id })
}

/**
 * v52.18: appends one bounded chunk to a streamed write session's temp file.
 * The framed raw invoke body carries `{ sessionId }` followed by the chunk
 * bytes (no custom IPC headers). A chunk that pushes the stream past its
 * declared final size rejects the invoke so a bookkeeping bug on the JS side
 * can never write a corrupt container.
 */
#[tauri::command]
pub async fn native_write_streamed_chunk(
  app: AppHandle,
  request: Request<'_>,
) -> Result<(), String> {
  let (session_id, bytes) = {
    let raw = raw_bytes(&request)?;
    let (meta, slice): (WriteStreamedChunkMeta, &[u8]) = decode_framed_payload(raw.as_ref())?;
    (meta.session_id, slice.to_vec())
  };

  tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
    let state = app.state::<NativeFileState>();
    let mut streams = state
      .streams
      .lock()
      .map_err(|_| "Native project file state is poisoned".to_owned())?;
    let session = streams
      .get_mut(&session_id)
      .ok_or_else(|| format!("Unknown native streamed write session: {session_id}"))?;
    let next_written = session
      .written
      .checked_add(bytes.len() as u64)
      .ok_or_else(|| "native streamed write byte counter overflowed".to_owned())?;
    if next_written > session.final_size {
      return Err(format!(
        "native streamed write exceeded its declared size: attempted {} of {} bytes",
        next_written, session.final_size
      ));
    }
    session
      .file
      .write_all(&bytes)
      .map_err(|error| io_message("write streamed project chunk", &session.temp_path, error))?;
    session.written = next_written;
    Ok(())
  })
  .await
  .map_err(|error| format!("write streamed chunk task failed: {error}"))?
}

/**
 * v52.18: finishes a streamed write — verifies the byte count, flushes the
 * temp sibling, and atomically replaces the target, exactly like the
 * single-shot `atomic_write`/`atomic_write_existing` contract.
 *
 * Runs the flush and atomic replace inside `spawn_blocking` (with the state
 * lock already released) so `FlushFileBuffers` never stalls the WebView2 UI
 * thread or other native file commands.
 */
#[tauri::command]
pub async fn native_commit_streamed_write(
  state: State<'_, NativeFileState>,
  session_id: String,
  final_size: u64,
) -> Result<NativeSavedProjectResult, String> {
  let commit_final_size = final_size;

  let session = {
    let mut streams = state
      .streams
      .lock()
      .map_err(|_| "Native project file state is poisoned".to_owned())?;
    streams
      .remove(&session_id)
      .ok_or_else(|| format!("Unknown native streamed write session: {session_id}"))?
  };

  tauri::async_runtime::spawn_blocking(move || -> Result<NativeSavedProjectResult, String> {
    let StreamedWriteSession {
      file_token,
      target,
      temp_path,
      file,
      mode,
      final_size: declared_size,
      written,
      trace_id,
      started,
    } = session;

    if commit_final_size != declared_size || written != declared_size {
      // Close the handle first: Windows refuses to remove a file that is
      // still open, even on the error path.
      drop(file);
      let _ = fs::remove_file(&temp_path);
      return Err(format!(
        "native streamed write finished at {written} bytes but declared {declared_size}"
      ));
    }
    let flush_result = flush_file(&file);
    drop(file);
    if let Err(error) = flush_result {
      let _ = fs::remove_file(&temp_path);
      return Err(io_message("flush streamed project", &temp_path, error));
    }
    if mode == "existing" {
      // Same never-resurrect-a-deleted-file guard as `atomic_write_existing`,
      // checked immediately before replacement so a mid-save deletion surfaces
      // as an error instead of silently recreating the file.
      if let Err(error) = ensure_existing_target(&target) {
        let _ = fs::remove_file(&temp_path);
        return Err(io_message("save project", &target, error));
      }
    }
    if let Err(error) = replace_path(&temp_path, &target) {
      let _ = fs::remove_file(&temp_path);
      return Err(io_message("save project", &target, error));
    }

    let native_write_ms = started.elapsed().as_secs_f64() * 1000.0;
    if let Some(trace_id) = trace_id.as_deref() {
      eprintln!(
        "[Studio][SaveTrace] id={trace_id} stage=native-streamed-write duration_ms={native_write_ms:.2} bytes={written}"
      );
    }
    Ok(saved_project_result(
      &target,
      file_token,
      trace_id.map(|_| native_write_ms),
    ))
  })
  .await
  .map_err(|error| format!("commit streamed write task failed: {error}"))?
}

/**
 * v52.18: discards a streamed write session and its temp file. Called by the
 * JS side whenever any chunk fails so a broken save leaves no `.tmp-` sibling
 * behind. Aborting an unknown or already-committed session is a no-op — abort
 * is cleanup, never control flow.
 */
#[tauri::command]
pub fn native_abort_streamed_write(
  state: State<'_, NativeFileState>,
  session_id: String,
) -> Result<(), String> {
  let session = state
    .streams
    .lock()
    .map_err(|_| "Native project file state is poisoned".to_owned())?
    .remove(&session_id);
  match session {
    None => Ok(()),
    Some(session) => {
      let StreamedWriteSession { temp_path, file, .. } = session;
      // Drop the handle before removal (Windows open-file semantics).
      drop(file);
      let _ = fs::remove_file(&temp_path);
      Ok(())
    }
  }
}

#[cfg(windows)]
fn pick_save_path(suggested_name: &str) -> Result<Option<PathBuf>, String> {
  Ok(FileDialog::new()
    .add_filter("Studio project", &["studio"])
    .set_file_name(suggested_name)
    .save_file())
}

/// Shows the native Save dialog for an export target (PNG/JPG/SVG/PDF) and
/// registers the picked path. The bytes are written separately through the
/// generic raw-body write command (`native_write_project`, mode `create`),
/// so the exporter reuses the same atomic-write machinery as Save As.
#[tauri::command]
pub fn native_begin_export_as(
  state: State<'_, NativeFileState>,
  suggested_name: String,
  format: String,
) -> Result<Option<NativeProjectFileRef>, String> {
  let Some(path) = pick_export_path(&suggested_name, &format)? else {
    return Ok(None);
  };
  let file = state.register_path(path)?;
  Ok(Some(file))
}

#[cfg(windows)]
fn pick_export_path(suggested_name: &str, format: &str) -> Result<Option<PathBuf>, String> {
  let mut dialog = FileDialog::new().set_file_name(suggested_name);
  match format.as_bytes() {
    b"png" => dialog = dialog.add_filter("PNG image", &["png"]),
    b"jpeg" => dialog = dialog.add_filter("JPEG image", &["jpg", "jpeg"]),
    b"svg" => dialog = dialog.add_filter("SVG vector image", &["svg"]),
    b"pdf" => dialog = dialog.add_filter("PDF document", &["pdf"]),
    _ => {}
  }
  Ok(dialog.save_file())
}

#[cfg(not(windows))]
fn pick_export_path(_suggested_name: &str, _format: &str) -> Result<Option<PathBuf>, String> {
  Err("The native Studio file picker is currently implemented for Windows only".to_owned())
}

#[cfg(not(windows))]
fn pick_save_path(_suggested_name: &str) -> Result<Option<PathBuf>, String> {
  Err("The native Studio file picker is currently implemented for Windows only".to_owned())
}

/// Shows the native folder picker used by "Change Location" on a recent
/// project. `Ok(None)` means the user cancelled the dialog.
#[cfg(windows)]
fn pick_move_folder() -> Result<Option<PathBuf>, String> {
  Ok(FileDialog::new()
    .set_title("Choose a new folder for the project")
    .pick_folder())
}

#[cfg(not(windows))]
fn pick_move_folder() -> Result<Option<PathBuf>, String> {
  Err("The native Studio folder picker is currently implemented for Windows only".to_owned())
}

fn io_message(operation: &str, path: &Path, error: io::Error) -> String {
  format!("Could not {operation} '{}': {error}", path.display())
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

fn create_temp_file(target: &Path) -> io::Result<(PathBuf, File)> {
  let parent = target.parent().filter(|path| !path.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
  let file_name = target
    .file_name()
    .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "target path has no file name"))?
    .to_string_lossy();

  for _ in 0..128 {
    let sequence = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_path = parent.join(format!(".{file_name}.tmp-{}-{sequence}", std::process::id()));
    match OpenOptions::new()
      .write(true)
      .create_new(true)
      .open(&temp_path)
    {
      Ok(file) => return Ok((temp_path, file)),
      Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
      Err(error) => return Err(error),
    }
  }

  Err(io::Error::new(
    io::ErrorKind::AlreadyExists,
    "could not allocate a unique temporary sibling",
  ))
}

fn ensure_existing_target(target: &Path) -> io::Result<()> {
  let metadata = fs::metadata(target)?;
  if !metadata.is_file() {
    return Err(io::Error::new(
      io::ErrorKind::InvalidInput,
      "native project target is not a regular file",
    ));
  }
  Ok(())
}

fn atomic_write(target: &Path, bytes: &[u8]) -> io::Result<()> {
  atomic_write_with(
    target,
    bytes,
    create_temp_file,
    |file, payload| file.write_all(payload),
    flush_file,
    replace_path,
  )
}

/// Updates an existing opaque file reference but never turns a stale reference
/// into a new file. The second existence check runs after the temporary bytes
/// are flushed and immediately before replacement, so deletion is reported as
/// an error and the temporary sibling is cleaned up.
fn atomic_write_existing(target: &Path, bytes: &[u8]) -> io::Result<()> {
  ensure_existing_target(target)?;
  atomic_write_with(
    target,
    bytes,
    create_temp_file,
    |file, payload| file.write_all(payload),
    flush_file,
    |temp, destination| {
      ensure_existing_target(destination)?;
      replace_path(temp, destination)
    },
  )
}

fn atomic_write_with<Create, WriteTemp, Flush, Replace>(
  target: &Path,
  bytes: &[u8],
  create: Create,
  write_temp: WriteTemp,
  flush: Flush,
  replace: Replace,
) -> io::Result<()>
where
  Create: FnOnce(&Path) -> io::Result<(PathBuf, File)>,
  WriteTemp: FnOnce(&mut File, &[u8]) -> io::Result<()>,
  Flush: FnOnce(&File) -> io::Result<()>,
  Replace: FnOnce(&Path, &Path) -> io::Result<()>,
{
  let (temp_path, mut temp_file) = create(target)?;
  let preparation = (|| {
    write_temp(&mut temp_file, bytes)?;
    flush(&temp_file)
  })();
  // Close the handle before either cleanup or replacement. Windows may refuse
  // to remove or replace a file that is still open, even when the error path
  // is only cleaning up a sibling temporary file.
  drop(temp_file);

  if let Err(error) = preparation {
    let _ = fs::remove_file(&temp_path);
    return Err(error);
  }

  if let Err(error) = replace(&temp_path, target) {
    let _ = fs::remove_file(&temp_path);
    return Err(error);
  }
  Ok(())
}

#[cfg(windows)]
fn flush_file(file: &File) -> io::Result<()> {
  use std::os::windows::io::AsRawHandle;
  use windows_sys::Win32::Storage::FileSystem::FlushFileBuffers;

  let result = unsafe { FlushFileBuffers(file.as_raw_handle() as _) };
  if result == 0 {
    Err(io::Error::last_os_error())
  } else {
    Ok(())
  }
}

#[cfg(not(windows))]
fn flush_file(file: &File) -> io::Result<()> {
  file.sync_all()
}

#[cfg(windows)]
fn replace_path(temp: &Path, target: &Path) -> io::Result<()> {
  use std::os::windows::ffi::OsStrExt;
  use windows_sys::Win32::Storage::FileSystem::{
    MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
  };

  let source: Vec<u16> = temp
    .as_os_str()
    .encode_wide()
    .chain(std::iter::once(0))
    .collect();
  let destination: Vec<u16> = target
    .as_os_str()
    .encode_wide()
    .chain(std::iter::once(0))
    .collect();
  // OneDrive/Dropbox/Windows Defender can briefly hold a handle right after
  // FlushFileBuffers + close; retry transient sharing/lock/access errors.
  const MAX_ATTEMPTS: u32 = 5;
  for attempt in 0..MAX_ATTEMPTS {
    let result = unsafe {
      MoveFileExW(
        source.as_ptr(),
        destination.as_ptr(),
        MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
      )
    };
    if result != 0 {
      return Ok(());
    }
    let error = io::Error::last_os_error();
    let transient = matches!(error.raw_os_error(), Some(5 | 32 | 33));
    if !transient || attempt + 1 == MAX_ATTEMPTS {
      return Err(error);
    }
    std::thread::sleep(std::time::Duration::from_millis(25 * u64::from(attempt + 1)));
  }
  unreachable!()
}

#[cfg(not(windows))]
fn replace_path(temp: &Path, target: &Path) -> io::Result<()> {
  fs::rename(temp, target)
}

const RECENT_SCHEMA_VERSION: u32 = 1;
static RECENT_ID_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecentProjectEntry {
  record_id: String,
  display_name: String,
  file_name: String,
  path: PathBuf,
  last_opened_at: u64,
  last_saved_at: Option<u64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecentProjectIndex {
  schema_version: u32,
  projects: Vec<RecentProjectEntry>,
}

impl Default for RecentProjectIndex {
  fn default() -> Self {
    Self {
      schema_version: RECENT_SCHEMA_VERSION,
      projects: Vec::new(),
    }
  }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeRecentProject {
  pub record_id: String,
  pub display_name: String,
  pub file_name: String,
  pub last_opened_at: u64,
  pub last_saved_at: Option<u64>,
  pub state: String,
}

fn recent_now() -> u64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .unwrap_or_default()
    .as_millis()
    .min(u128::from(u64::MAX)) as u64
}

fn recent_app_dir(app: &AppHandle) -> Result<PathBuf, String> {
  let path = app
    .path()
    .app_data_dir()
    .map_err(|error| format!("Could not resolve Studio app data directory: {error}"))?;
  fs::create_dir_all(&path)
    .map_err(|error| io_message("create Studio app data directory", &path, error))?;
  Ok(path)
}

fn recent_index_path(app: &AppHandle) -> Result<PathBuf, String> {
  Ok(recent_app_dir(app)?.join("recent-projects.json"))
}

fn recent_backup_path(index_path: &Path) -> PathBuf {
  index_path.with_extension("json.bak")
}

fn read_recent_index(path: &Path) -> Result<RecentProjectIndex, String> {
  let bytes = fs::read(path).map_err(|error| io_message("read recent projects", path, error))?;
  let index: RecentProjectIndex = serde_json::from_slice(&bytes)
    .map_err(|error| format!("Recent projects metadata is invalid: {error}"))?;
  if index.schema_version != RECENT_SCHEMA_VERSION {
    return Err(format!(
      "Recent projects metadata schema {} is not supported by this Studio version",
      index.schema_version
    ));
  }
  Ok(index)
}

fn load_recent_index_at(path: &Path) -> Result<RecentProjectIndex, String> {
  if !path.exists() {
    return Ok(RecentProjectIndex::default());
  }
  let mut index = match read_recent_index(path) {
    Ok(index) => index,
    Err(primary_error) => {
      let backup = recent_backup_path(path);
      if backup.exists() {
        read_recent_index(&backup).map_err(|backup_error| {
          format!("{primary_error}; backup recovery also failed: {backup_error}")
        })?
      } else {
        return Err(primary_error);
      }
    }
  };
  sort_recent_projects(&mut index);
  Ok(index)
}

fn load_recent_index(app: &AppHandle) -> Result<RecentProjectIndex, String> {
  let path = recent_index_path(app)?;
  load_recent_index_at(&path)
}

/// Comparison key for recent-project paths. Verbatim (`\\?\`) and plain
/// forms of the same Windows location must collapse onto one key: metadata
/// written by older versions stores verbatim paths, so keying without the
/// strip would duplicate entries once new recordings use the plain form.
fn recent_path_key(path: &Path) -> String {
  let mut value = path.to_string_lossy().replace('\\', "/");
  if let Some(rest) = value.strip_prefix("//?/UNC/") {
    value = format!("//{rest}");
  } else if let Some(rest) = value.strip_prefix("//?/") {
    value = rest.to_owned();
  }
  #[cfg(windows)]
  {
    value.to_ascii_lowercase()
  }
  #[cfg(not(windows))]
  {
    value
  }
}

/// Canonicalizes a project path for the recent index. On Windows
/// `fs::canonicalize` answers with the verbatim `\\?\C:\…` form, while the
/// index, the Shell recycle-bin call and the UI all need the plain Win32
/// form — so the prefix is stripped before the path is stored.
fn normalized_recent_path(path: &Path) -> PathBuf {
  let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
  plain_windows_path(&canonical)
}

fn save_recent_index_at(path: &Path, index: &RecentProjectIndex) -> Result<(), String> {
  let backup = recent_backup_path(path);
  if path.exists() {
    fs::copy(path, &backup)
      .map_err(|error| io_message("backup recent projects", &backup, error))?;
  }
  let bytes = serde_json::to_vec_pretty(index)
    .map_err(|error| format!("Could not encode recent projects metadata: {error}"))?;
  atomic_write(path, &bytes).map_err(|error| io_message("write recent projects", path, error))
}

fn save_recent_index(app: &AppHandle, index: &RecentProjectIndex) -> Result<(), String> {
  let path = recent_index_path(app)?;
  save_recent_index_at(&path, index)
}

fn recent_view(entry: &RecentProjectEntry) -> NativeRecentProject {
  NativeRecentProject {
    record_id: entry.record_id.clone(),
    display_name: entry.display_name.clone(),
    file_name: entry.file_name.clone(),
    last_opened_at: entry.last_opened_at,
    last_saved_at: entry.last_saved_at,
    state: if entry.path.is_file() {
      "available".to_owned()
    } else {
      "missing".to_owned()
    },
  }
}

fn recent_views(index: &RecentProjectIndex) -> Vec<NativeRecentProject> {
  index.projects.iter().map(recent_view).collect()
}

fn forget_recent_project_at(path: &Path, record_id: &str) -> Result<RecentProjectIndex, String> {
  let mut index = load_recent_index_at(path)?;
  index.projects.retain(|entry| entry.record_id != record_id);
  save_recent_index_at(path, &index)?;
  Ok(index)
}

/// The recent list is intentionally uncapped: the newest project floats to
/// the top and every project ever saved stays reachable, no matter how many
/// accumulate.
fn sort_recent_projects(index: &mut RecentProjectIndex) {
  index
    .projects
    .sort_by(|left, right| right.last_opened_at.cmp(&left.last_opened_at));
}

fn find_recent_entry_mut<'a>(
  index: &'a mut RecentProjectIndex,
  record_id: &str,
) -> Result<&'a mut RecentProjectEntry, String> {
  index
    .projects
    .iter_mut()
    .find(|entry| entry.record_id == record_id)
    .ok_or_else(|| "Recent project was not found".to_owned())
}

/// Windows-forbidden filename characters become dashes so a renamed project
/// stays a valid file name on every platform Studio ships to. Trailing dots
/// and spaces are stripped (Windows ignores them and tools choke on them).
fn sanitize_project_name(raw: &str) -> Result<String, String> {
  let cleaned: String = raw
    .trim()
    .chars()
    .map(|character| match character {
      '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
      _ => character,
    })
    .collect();
  let cleaned = cleaned.trim().trim_end_matches(['.', ' ']).trim().to_owned();
  if cleaned.is_empty() {
    return Err("Project name cannot be empty".to_owned());
  }
  if cleaned.chars().count() > 120 {
    return Err("Project name is too long (120 characters max)".to_owned());
  }
  Ok(cleaned)
}

fn project_extension(file_name: &str) -> Option<String> {
  Path::new(file_name)
    .extension()
    .map(|extension| extension.to_string_lossy().into_owned())
}

/// Windows file-name rules for export outputs. Layer names come from the
/// document, so path separators are flattened to the final segment first,
/// the reserved `\/:*?"<>|` set becomes dashes, trailing dots/spaces are
/// stripped, and the base is capped at 150 chars while the extension
/// survives. Mirrors the JS-side sanitizer in `src/engine/export/plan.ts`
/// so the dialog's planned name and the written file agree.
fn sanitize_export_file_name(raw: &str) -> Result<String, String> {
  let trimmed = raw.trim();
  if trimmed.is_empty() {
    return Err("The export file name is empty".to_owned());
  }
  let segment = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed);
  let flattened: String = segment
    .chars()
    .map(|character| match character {
      '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
      other => other,
    })
    .collect();
  let collapsed = flattened.split_whitespace().collect::<Vec<&str>>().join(" ");
  let usable = collapsed.trim_end_matches(['.', ' ']);
  if usable.is_empty() || usable == "." {
    return Err("The export file name has no usable characters".to_owned());
  }
  let chars: Vec<char> = usable.chars().collect();
  if chars.len() <= 150 {
    return Ok(usable.to_owned());
  }
  // Cap the base but keep the extension; the dot itself is not counted when
  // it is the first character (".hidden" has no extension).
  let (base, extension): (String, String) = match chars.iter().rposition(|&c| c == '.') {
    Some(position) if position > 0 => (
      chars[..position].iter().collect(),
      chars[position..].iter().collect(),
    ),
    _ => (usable.to_owned(), String::new()),
  };
  let keep = 150usize.saturating_sub(extension.chars().count());
  let mut cut: String = base.chars().take(keep).collect();
  while cut.ends_with(' ') || cut.ends_with('.') {
    cut.pop();
  }
  if cut.is_empty() {
    return Err("The export file name has no usable characters".to_owned());
  }
  Ok(format!("{cut}{extension}"))
}

fn rename_recent_project_at(
  index_path: &Path,
  state: &NativeFileState,
  record_id: &str,
  raw_name: &str,
) -> Result<RecentProjectIndex, String> {
  let mut index = load_recent_index_at(index_path)?;
  let entry = find_recent_entry_mut(&mut index, record_id)?;
  let new_name = sanitize_project_name(raw_name)?;
  ensure_existing_target(&entry.path)
    .map_err(|error| io_message("open project for rename", &entry.path, error))?;
  let new_file_name = match project_extension(&entry.file_name) {
    Some(extension) => format!("{new_name}.{extension}"),
    None => new_name.clone(),
  };
  let new_path = entry.path.with_file_name(&new_file_name);
  // A case-only rename ("Landing" -> "landing") resolves to the same path on
  // Windows; the file system accepts it directly and the exists() guard below
  // would wrongly reject it.
  let same_target = recent_path_key(&new_path) == recent_path_key(&entry.path);
  if !same_target && new_path.exists() {
    return Err(format!("A file named {new_file_name} already exists in this folder"));
  }
  let old_path = entry.path.clone();
  if !same_target {
    fs::rename(&old_path, &new_path)
      .map_err(|error| io_message("rename project file", &new_path, error))?;
  }
  entry.display_name = new_name;
  entry.file_name = new_file_name;
  entry.path = normalized_recent_path(&new_path);
  let final_path = entry.path.clone();
  state.repath(&old_path, &final_path);
  sort_recent_projects(&mut index);
  save_recent_index_at(index_path, &index)?;
  Ok(index)
}

/// Moves a project file to `destination_dir`. A direct rename covers the
/// same-volume case; the copy+delete fallback covers cross-volume moves.
fn move_project_file(from: &Path, to: &Path) -> Result<(), String> {
  if fs::rename(from, to).is_ok() {
    return Ok(());
  }
  let bytes = fs::read(from).map_err(|error| io_message("read project for move", from, error))?;
  atomic_write(to, &bytes).map_err(|error| io_message("write project for move", to, error))?;
  fs::remove_file(from)
    .map_err(|error| io_message("remove original after move", from, error))
}

fn move_recent_project_to(
  index_path: &Path,
  state: &NativeFileState,
  record_id: &str,
  destination_dir: &Path,
) -> Result<RecentProjectIndex, String> {
  let mut index = load_recent_index_at(index_path)?;
  let entry = find_recent_entry_mut(&mut index, record_id)?;
  if !destination_dir.is_dir() {
    return Err("The selected location is not a folder".to_owned());
  }
  ensure_existing_target(&entry.path)
    .map_err(|error| io_message("open project for move", &entry.path, error))?;
  let new_path = destination_dir.join(&entry.file_name);
  if recent_path_key(&new_path) == recent_path_key(&entry.path) {
    return Err("The project is already in this folder".to_owned());
  }
  if new_path.exists() {
    return Err(format!(
      "A file named {} already exists in the selected folder",
      entry.file_name
    ));
  }
  let old_path = entry.path.clone();
  move_project_file(&old_path, &new_path)?;
  entry.path = normalized_recent_path(&new_path);
  let final_path = entry.path.clone();
  state.repath(&old_path, &final_path);
  sort_recent_projects(&mut index);
  save_recent_index_at(index_path, &index)?;
  Ok(index)
}

/// Converts a Rust canonicalized ("verbatim") path into the plain Win32 form
/// the Shell APIs and the recent index accept. `fs::canonicalize` returns
/// `\\?\C:\…` (and `\\?\UNC\server\share\…` for network paths) on Windows.
/// Two consumers need the plain form: `SHFileOperationW` — used to recycle
/// deleted projects — does NOT support extended-length `\\?\` paths and fails
/// on them (v36.8 fix: Start Center Delete reported "Could not delete
/// project" for every saved file), and the recent index must stay in the
/// plain form the rest of the app and the tests expect (v50 fix: Move stored
/// `\\?\…` in the metadata). std::fs calls accept both forms. The transform
/// is a no-op on non-Windows platforms, where such prefixes never occur.
fn plain_windows_path(path: &Path) -> PathBuf {
  let text = path.to_string_lossy();
  if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
    return PathBuf::from(format!(r"\\{rest}"));
  }
  if let Some(rest) = text.strip_prefix(r"\\?\") {
    return PathBuf::from(rest.to_owned());
  }
  path.to_path_buf()
}

#[cfg(windows)]
fn delete_project_file(path: &Path) -> Result<(), String> {
  use std::os::windows::ffi::OsStrExt;
  use windows_sys::Win32::UI::Shell::{
    FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE, SHFILEOPSTRUCTW,
    SHFileOperationW,
  };

  // SHFileOperationW expects a double-null-terminated wide path list, and a
  // plain (non-verbatim) path — see `plain_windows_path`.
  let shell_path = plain_windows_path(path);
  let mut source: Vec<u16> = shell_path.as_os_str().encode_wide().collect();
  source.push(0);
  source.push(0);

  // SAFETY: only the fields SHFileOperationW reads are written; the rest of
  // the operation struct stays zeroed (null owner window, null target list).
  // FOF_ALLOWUNDO routes the deletion to the Recycle Bin instead of erasing
  // the bytes, so a mistaken delete stays recoverable for the user.
  let mut operation: SHFILEOPSTRUCTW = unsafe { std::mem::zeroed() };
  operation.wFunc = FO_DELETE;
  operation.pFrom = source.as_ptr();
  // SHFILEOPSTRUCTW.fFlags is a FILEOP_FLAGS (WORD/u16) field while the FOF_*
  // constants are declared as u32, so the combined mask needs the explicit
  // narrowing cast.
  operation.fFlags = (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI) as u16;

  let result = unsafe { SHFileOperationW(&mut operation) };
  if result != 0 {
    return Err(format!(
      "Could not move the project file to the Recycle Bin (error {result})"
    ));
  }
  if operation.fAnyOperationsAborted != 0 {
    return Err("The deletion was aborted".to_owned());
  }
  Ok(())
}

#[cfg(not(windows))]
fn delete_project_file(path: &Path) -> Result<(), String> {
  fs::remove_file(path).map_err(|error| io_message("delete project file", path, error))
}

fn delete_recent_project_at(
  index_path: &Path,
  state: &NativeFileState,
  record_id: &str,
) -> Result<RecentProjectIndex, String> {
  let mut index = load_recent_index_at(index_path)?;
  let entry = find_recent_entry_mut(&mut index, record_id)?;
  // A stale entry whose file is already gone still gets forgotten; only a
  // present file needs the (recycle-bin) deletion first.
  if entry.path.is_file() {
    delete_project_file(&entry.path)?;
  }
  let path = entry.path.clone();
  state.unregister_path(&path);
  index.projects.retain(|entry| entry.record_id != record_id);
  save_recent_index_at(index_path, &index)?;
  Ok(index)
}

fn upsert_recent_project(
  index: &mut RecentProjectIndex,
  path: PathBuf,
  file_name: String,
  display_name: String,
  event: &str,
  now: u64,
) -> Result<(), String> {
  if event != "opened" && event != "saved" {
    return Err(format!("Unsupported recent project event: {event}"));
  }

  let path_key = recent_path_key(&path);
  if let Some(existing) = index
    .projects
    .iter_mut()
    .find(|entry| recent_path_key(&entry.path) == path_key)
  {
    existing.display_name = display_name;
    existing.file_name = file_name;
    existing.last_opened_at = now;
    if event == "saved" {
      existing.last_saved_at = Some(now);
    }
  } else {
    index.projects.push(RecentProjectEntry {
      record_id: format!(
        "recent-{}-{}",
        now,
        RECENT_ID_COUNTER.fetch_add(1, Ordering::Relaxed)
      ),
      display_name,
      file_name,
      path,
      last_opened_at: now,
      last_saved_at: (event == "saved").then_some(now),
    });
  }
  sort_recent_projects(index);
  Ok(())
}

#[tauri::command]
pub fn native_list_recent_projects(
  app: AppHandle,
) -> Result<Vec<NativeRecentProject>, String> {
  Ok(recent_views(&load_recent_index(&app)?))
}

#[tauri::command]
pub fn native_record_recent_project(
  app: AppHandle,
  state: State<'_, NativeFileState>,
  file: NativeProjectFileRef,
  display_name: String,
  event: String,
) -> Result<Vec<NativeRecentProject>, String> {
  let path = normalized_recent_path(&state.resolve(&file)?);
  ensure_existing_target(&path)
    .map_err(|error| io_message("record recent project", &path, error))?;
  let mut index = load_recent_index(&app)?;
  upsert_recent_project(
    &mut index,
    path,
    file.file_name.clone(),
    display_name,
    &event,
    recent_now(),
  )?;
  save_recent_index(&app, &index)?;
  Ok(recent_views(&index))
}

#[tauri::command]
pub fn native_open_recent_project(
  app: AppHandle,
  state: State<'_, NativeFileState>,
  record_id: String,
) -> Result<NativeProjectFileRef, String> {
  let mut index = load_recent_index(&app)?;
  let entry = index
    .projects
    .iter_mut()
    .find(|entry| entry.record_id == record_id)
    .ok_or_else(|| "Recent project was not found".to_owned())?;
  ensure_existing_target(&entry.path)
    .map_err(|error| io_message("open recent project", &entry.path, error))?;
  entry.last_opened_at = recent_now();
  let path = entry.path.clone();
  let file = state.register_path(path)?;
  sort_recent_projects(&mut index);
  save_recent_index(&app, &index)?;
  Ok(file)
}

#[tauri::command]
pub fn native_forget_recent_project(
  app: AppHandle,
  record_id: String,
) -> Result<Vec<NativeRecentProject>, String> {
  let path = recent_index_path(&app)?;
  let index = forget_recent_project_at(&path, &record_id)?;
  Ok(recent_views(&index))
}

#[tauri::command]
pub fn native_rename_recent_project(
  app: AppHandle,
  state: State<'_, NativeFileState>,
  record_id: String,
  new_name: String,
) -> Result<Vec<NativeRecentProject>, String> {
  let index_path = recent_index_path(&app)?;
  let index = rename_recent_project_at(&index_path, &state, &record_id, &new_name)?;
  Ok(recent_views(&index))
}

/// `Ok(None)` means the user cancelled the folder picker — nothing moved and
/// the caller keeps its current list.
#[tauri::command]
pub fn native_move_recent_project(
  app: AppHandle,
  state: State<'_, NativeFileState>,
  record_id: String,
) -> Result<Option<Vec<NativeRecentProject>>, String> {
  let destination = pick_move_folder()?;
  let Some(destination) = destination else {
    return Ok(None);
  };
  let index_path = recent_index_path(&app)?;
  let index = move_recent_project_to(&index_path, &state, &record_id, &destination)?;
  Ok(Some(recent_views(&index)))
}

#[tauri::command]
pub fn native_delete_recent_project(
  app: AppHandle,
  state: State<'_, NativeFileState>,
  record_id: String,
) -> Result<Vec<NativeRecentProject>, String> {
  let index_path = recent_index_path(&app)?;
  let index = delete_recent_project_at(&index_path, &state, &record_id)?;
  Ok(recent_views(&index))
}

/// Opens the native folder picker for a multi-file export batch and
/// registers the chosen directory. Every file of the batch is then staged
/// against this token, so one picker covers the whole run — the Figma
/// behavior for batch exports. `Ok(None)` means the user cancelled.
#[tauri::command]
pub fn native_begin_export_batch(
  state: State<'_, NativeFileState>,
) -> Result<Option<NativeProjectFileRef>, String> {
  let Some(directory) = pick_export_folder()? else {
    return Ok(None);
  };
  let batch = state.register_path(directory)?;
  Ok(Some(batch))
}

fn resolve_export_folder_path(raw: &str) -> Result<PathBuf, String> {
  let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
  if trimmed.is_empty() {
    return Err("Export folder path cannot be empty".to_owned());
  }
  let home_dir = std::env::var_os("USERPROFILE")
    .or_else(|| std::env::var_os("HOME"))
    .map(PathBuf::from);
  let lower = trimmed.to_ascii_lowercase();
  let candidate = if lower == "desktop" || lower.starts_with("desktop/") || lower.starts_with("desktop\\") {
    let base = home_dir
      .ok_or_else(|| "Could not determine user home folder for Desktop".to_owned())?
      .join("Desktop");
    let rest = trimmed[7..].trim_start_matches(['/', '\\']);
    if rest.is_empty() { base } else { base.join(rest) }
  } else if lower == "documents" || lower.starts_with("documents/") || lower.starts_with("documents\\") {
    let base = home_dir
      .ok_or_else(|| "Could not determine user home folder for Documents".to_owned())?
      .join("Documents");
    let rest = trimmed[9..].trim_start_matches(['/', '\\']);
    if rest.is_empty() { base } else { base.join(rest) }
  } else if lower == "downloads" || lower.starts_with("downloads/") || lower.starts_with("downloads\\") {
    let base = home_dir
      .ok_or_else(|| "Could not determine user home folder for Downloads".to_owned())?
      .join("Downloads");
    let rest = trimmed[9..].trim_start_matches(['/', '\\']);
    if rest.is_empty() { base } else { base.join(rest) }
  } else if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
    let base = home_dir
      .ok_or_else(|| "Could not determine user home folder".to_owned())?;
    base.join(rest)
  } else {
    PathBuf::from(trimmed)
  };

  if !candidate.is_absolute() {
    return Err("Export folder path must be absolute (or start with Desktop, Documents, Downloads, or ~/)".to_owned());
  }
  for comp in candidate.components() {
    if matches!(comp, std::path::Component::ParentDir) {
      return Err("Export folder path must not contain '..' traversal segments".to_owned());
    }
  }
  if candidate.parent().is_none() {
    return Err("Exporting directly to a filesystem root directory is not allowed".to_owned());
  }
  Ok(candidate)
}

/// Validates and registers a user-specified export directory (creating it if
/// missing) so automated exports (e.g. from EcoBot) reuse the same atomic
/// `native_stage_export_file` + `native_write_project` pipeline.
#[tauri::command]
pub fn native_begin_export_folder(
  state: State<'_, NativeFileState>,
  directory_path: String,
) -> Result<NativeProjectFileRef, String> {
  let directory = resolve_export_folder_path(&directory_path)?;
  if directory.exists() && !directory.is_dir() {
    return Err(format!("Path {} exists and is not a folder", directory.display()));
  }
  if !directory.exists() {
    fs::create_dir_all(&directory)
      .map_err(|err| format!("Could not create export folder {}: {err}", directory.display()))?;
  }
  state.register_path(directory)
}

#[cfg(windows)]
fn pick_export_folder() -> Result<Option<PathBuf>, String> {
  Ok(FileDialog::new()
    .set_title("Choose an export folder")
    .pick_folder())
}

#[cfg(not(windows))]
fn pick_export_folder() -> Result<Option<PathBuf>, String> {
  Err("The native Studio folder picker is currently implemented for Windows only".to_owned())
}

/// Registers `folder/<file_name>` for a later raw-body write through the
/// generic `native_write_project` command, so batch exports reuse the same
/// crash-safe atomic write as Save As. The name is sanitized here, which
/// makes the staged path and the file that lands on disk agree.
fn stage_export_file_in(
  state: &NativeFileState,
  batch: &NativeProjectFileRef,
  file_name: &str,
) -> Result<NativeProjectFileRef, String> {
  let directory = state.resolve(batch)?;
  if !directory.is_dir() {
    return Err("The export folder is no longer available".to_owned());
  }
  let safe_name = sanitize_export_file_name(file_name)?;
  let path = directory.join(&safe_name);
  if path.is_dir() {
    return Err(format!("A folder named {safe_name} is in the way"));
  }
  state.register_path(path)
}

#[tauri::command]
pub fn native_stage_export_file(
  state: State<'_, NativeFileState>,
  batch: NativeProjectFileRef,
  file_name: String,
) -> Result<NativeProjectFileRef, String> {
  stage_export_file_in(&state, &batch, &file_name)
}

const AUTOSAVE_SCHEMA_VERSION: u32 = 1;
const AUTOSAVE_DISPLAY_NAME_LIMIT: usize = 300;
const AUTOSAVE_PAYLOAD_FILE: &str = "autosave-project.studio";
const AUTOSAVE_META_FILE: &str = "autosave-meta.json";

/// Metadata for the crash-recovery autosave slot. It never carries project
/// bytes — the payload stays in `autosave-project.studio` and the meta file is
/// only the commit marker that makes a complete payload discoverable.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutosaveMeta {
  schema_version: u32,
  saved_at: u64,
  display_name: String,
}

fn autosave_paths(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
  let dir = recent_app_dir(app)?;
  Ok((dir.join(AUTOSAVE_PAYLOAD_FILE), dir.join(AUTOSAVE_META_FILE)))
}

fn validate_autosave_meta(meta: &AutosaveMeta) -> Result<(), String> {
  if meta.schema_version != AUTOSAVE_SCHEMA_VERSION {
    return Err(format!(
      "Autosave metadata schema {} is not supported by this Studio version",
      meta.schema_version
    ));
  }
  if meta.display_name.chars().count() > AUTOSAVE_DISPLAY_NAME_LIMIT {
    return Err("Autosave metadata display name is too long".to_owned());
  }
  Ok(())
}

fn parse_autosave_meta(bytes: &[u8]) -> Result<AutosaveMeta, String> {
  let meta: AutosaveMeta = serde_json::from_slice(bytes)
    .map_err(|error| format!("Autosave metadata is invalid: {error}"))?;
  validate_autosave_meta(&meta)?;
  Ok(meta)
}

fn autosave_read_meta_at(meta_path: &Path) -> Result<Option<AutosaveMeta>, String> {
  if !meta_path.exists() {
    return Ok(None);
  }
  let bytes = fs::read(meta_path)
    .map_err(|error| io_message("read autosave metadata", meta_path, error))?;
  parse_autosave_meta(&bytes).map(Some)
}

fn autosave_read_payload_at(payload_path: &Path) -> Result<Vec<u8>, String> {
  fs::read(payload_path).map_err(|error| io_message("read autosave payload", payload_path, error))
}

fn autosave_clear_at(meta_path: &Path) -> Result<(), String> {
  // v51: the clear removes ONLY the commit marker. The payload file stays on
  // disk as the warm base for the next tail-only autosave write (see
  // `tail_write`): a fresh chain starts from the project file via
  // `autosave_seed_from_project`, or the surviving payload serves as the
  // prefix directly when its layout is still tracked. A payload without a
  // marker is inert — the launcher only ever offers recovery when BOTH exist
  // (autosave_read_meta checks the payload; the launcher checks the marker).
  if meta_path.exists() {
    fs::remove_file(meta_path)
      .map_err(|error| io_message("remove autosave metadata", meta_path, error))?;
  }
  Ok(())
}

/// Stores the raw autosave payload (raw IPC body, same binary path as Save).
/// The app data directory (and therefore the autosave parent) is created by
/// `recent_app_dir`, so the atomic write always has a parent to write into.
#[tauri::command]
pub async fn autosave_write_payload(app: AppHandle, request: Request<'_>) -> Result<(), String> {
  let bytes = raw_bytes(&request)?.into_owned();
  let (payload_path, _) = autosave_paths(&app)?;
  tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
    atomic_write(&payload_path, &bytes)
      .map_err(|error| io_message("write autosave payload", &payload_path, error))
  })
  .await
  .map_err(|error| format!("write autosave payload task failed: {error}"))?
}

/**
 * v51: tail-only autosave snapshot update. Same contract as
 * `native_write_project_tail` but the target is the autosave payload file:
 * the existing payload's prefix (the asset region the layout vouches for) is
 * copied server-side and the fresh tail is appended. The size guard aborts
 * when the payload is not the file the layout describes, so a stale or
 * foreign payload can never be silently extended.
 */
#[tauri::command]
pub async fn autosave_write_payload_tail(
  app: AppHandle,
  request: Request<'_>,
) -> Result<(), String> {
  let (start_position, final_size, expected_source_size, tail) = {
    let raw = raw_bytes(&request)?;
    let (meta, tail_slice): (AutosaveTailMeta, &[u8]) = decode_framed_payload(raw.as_ref())?;
    (
      meta.start_position,
      meta.final_size,
      meta.expected_source_size,
      tail_slice.to_vec(),
    )
  };
  let (payload_path, _) = autosave_paths(&app)?;
  tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
    tail_write(
      &payload_path,
      start_position,
      final_size,
      expected_source_size,
      &tail,
    )
    .map_err(|error| io_message("write autosave payload", &payload_path, error))
  })
  .await
  .map_err(|error| format!("write autosave payload tail task failed: {error}"))?
}

/**
 * v51: seeds the autosave payload from the currently-bound project file —
 * a server-side copy (temp sibling + flush + atomic replace, same crash
 * semantics as every other write). This gives a just-opened project an
 * incremental base: the first autosave after Open can tail-write against the
 * project's on-disk layout instead of building a full container in JS.
 */
#[tauri::command]
pub async fn autosave_seed_from_project(
  app: AppHandle,
  state: State<'_, NativeFileState>,
  file: NativeProjectFileRef,
) -> Result<(), String> {
  let project_path = state.resolve(&file)?;
  let (payload_path, _) = autosave_paths(&app)?;
  tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
    seed_payload_from(&project_path, &payload_path)
      .map_err(|error| io_message("seed autosave payload", &payload_path, error))
  })
  .await
  .map_err(|error| format!("seed autosave payload task failed: {error}"))?
}

/** Copies `source` over `payload_path` through a flushed temp + replace. */
fn seed_payload_from(source: &Path, payload_path: &Path) -> io::Result<()> {
  ensure_existing_target(source)?;
  let (temp_path, mut temp_file) = create_temp_file(payload_path)?;
  let mut reader = File::open(source)?;
  let preparation = (|| {
    io::copy(&mut reader, &mut temp_file)?;
    flush_file(&temp_file)
  })();
  drop(reader);
  drop(temp_file);

  if let Err(error) = preparation {
    let _ = fs::remove_file(&temp_path);
    return Err(error);
  }
  if let Err(error) = replace_path(&temp_path, payload_path) {
    let _ = fs::remove_file(&temp_path);
    return Err(error);
  }
  Ok(())
}

/// Commits the snapshot: metadata is written only after its payload landed,
/// so its existence is the launcher's signal that recovery is possible.
#[tauri::command]
pub async fn autosave_write_meta(app: AppHandle, meta: AutosaveMeta) -> Result<(), String> {
  validate_autosave_meta(&meta)?;
  let meta_bytes = serde_json::to_vec_pretty(&meta)
    .map_err(|error| format!("Could not encode autosave metadata: {error}"))?;
  let (_, meta_path) = autosave_paths(&app)?;
  tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
    atomic_write(&meta_path, &meta_bytes)
      .map_err(|error| io_message("write autosave metadata", &meta_path, error))
  })
  .await
  .map_err(|error| format!("write autosave metadata task failed: {error}"))?
}

#[tauri::command]
pub fn autosave_read_meta(app: AppHandle) -> Result<Option<AutosaveMeta>, String> {
  let (payload_path, meta_path) = autosave_paths(&app)?;
  // A marker without its payload is not a recoverable snapshot.
  if !payload_path.is_file() {
    return Ok(None);
  }
  autosave_read_meta_at(&meta_path)
}

/// Returns the autosave payload through the optimized binary response path,
/// mirroring `native_read_project` (never a JSON number array).
#[tauri::command]
pub fn autosave_read_payload(app: AppHandle) -> Result<Response, String> {
  let (payload_path, _) = autosave_paths(&app)?;
  let bytes = autosave_read_payload_at(&payload_path)?;
  Ok(Response::new(bytes))
}

#[tauri::command]
pub fn autosave_clear(app: AppHandle) -> Result<(), String> {
  let (_, meta_path) = autosave_paths(&app)?;
  autosave_clear_at(&meta_path)
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::time::{SystemTime, UNIX_EPOCH};

  #[test]
  fn plain_windows_path_strips_verbatim_prefixes() {
    // v36.8: fs::canonicalize stores `\\?\C:\…` in the recent index; the
    // recycle-bin call must receive the plain form or Delete fails. v50:
    // normalized_recent_path strips for every index write, so the helper is
    // compiled (and exercised) on all platforms.
    assert_eq!(
      plain_windows_path(Path::new(r"\\?\C:\Users\me\Project.studio")),
      PathBuf::from(r"C:\Users\me\Project.studio")
    );
    assert_eq!(
      plain_windows_path(Path::new(r"\\?\UNC\server\share\Project.studio")),
      PathBuf::from(r"\\server\share\Project.studio")
    );
    // Already-plain paths pass through untouched.
    assert_eq!(
      plain_windows_path(Path::new(r"C:\Users\me\Project.studio")),
      PathBuf::from(r"C:\Users\me\Project.studio")
    );
  }

  #[test]
  fn single_line_flattens_line_breaks_for_the_terminal() {
    // v51.5: the JS trace reports are single-line JSON, but a defensive echo
    // must never smuggle newlines into the terminal stream.
    assert_eq!(single_line("a\nb\rc"), "a b c");
    assert_eq!(single_line("plain"), "plain");
    assert_eq!(single_line(""), "");
  }

  #[test]
  fn find_launch_project_picks_first_existing_studio_or_json_arg() {
    let dir = TestDirectory::new();
    let project = dir.target();
    let notes = dir.path.join("notes.txt");
    let missing = dir.path.join("missing.studio");
    fs::write(&project, b"studio").expect("write launch project");
    fs::write(&notes, b"txt").expect("write notes");

    let args = vec![
      OsStr::new("ecocore-design-studio.exe").to_os_string(),
      OsStr::new("--flag").to_os_string(),
      notes.as_os_str().to_os_string(),
      missing.as_os_str().to_os_string(),
      project.as_os_str().to_os_string(),
    ];
    let found = find_launch_project_in_args(args).expect("should find launch project");
    assert_eq!(recent_path_key(&found), recent_path_key(&project));

    let none_args = vec![
      OsStr::new("ecocore-design-studio.exe").to_os_string(),
      OsStr::new("--flag").to_os_string(),
      notes.as_os_str().to_os_string(),
    ];
    assert!(find_launch_project_in_args(none_args).is_none());
  }

  #[test]
  fn decode_framed_payload_reads_metadata_and_raw_bytes() {
    let meta = br#"{"sessionId":"stream-7"}"#;
    let payload = [1u8, 2, 3, 4];
    let mut frame = Vec::with_capacity(4 + meta.len() + payload.len());
    frame.extend_from_slice(&(meta.len() as u32).to_le_bytes());
    frame.extend_from_slice(meta);
    frame.extend_from_slice(&payload);

    let (decoded, rest): (WriteStreamedChunkMeta, &[u8]) =
      decode_framed_payload(&frame).expect("decode valid frame");
    assert_eq!(decoded.session_id, "stream-7");
    assert_eq!(rest, &payload);

    assert!(decode_framed_payload::<WriteStreamedChunkMeta>(&[1, 2]).is_err());
    let mut truncated = Vec::new();
    truncated.extend_from_slice(&10u32.to_le_bytes());
    truncated.extend_from_slice(b"{}");
    assert!(decode_framed_payload::<WriteStreamedChunkMeta>(&truncated).is_err());
  }

  #[test]
  fn decode_json_bytes_handles_arrays_and_uint8array_objects() {
    let arr = serde_json::json!([10, 20, 255]);
    assert_eq!(decode_json_bytes(&arr).expect("decode array"), vec![10, 20, 255]);

    let obj = serde_json::json!({ "0": 1, "1": 2, "2": 3 });
    assert_eq!(decode_json_bytes(&obj).expect("decode object"), vec![1, 2, 3]);

    assert!(decode_json_bytes(&serde_json::json!({ "sessionId": "x" })).is_err());
    assert!(decode_json_bytes(&serde_json::json!([256])).is_err());
    assert!(decode_json_bytes(&serde_json::json!("bad")).is_err());
  }

  #[test]
  fn ranged_read_returns_exact_byte_window() {
    // v51.6: the ranged open reads the container directory and JSON entries
    // as bounded windows — the helper must seek exactly and never drift.
    let directory = TestDirectory::new();
    let project = directory.target();
    let payload: Vec<u8> = (0..=255u8).cycle().take(100_000).collect();
    fs::write(&project, &payload).expect("write ranged test payload");

    let middle = read_project_range_at(&project, 40_000, 1_000).expect("middle range");
    assert_eq!(middle.len(), 1_000);
    assert_eq!(middle, payload[40_000..41_000]);

    let tail = read_project_range_at(&project, 99_000, 1_000).expect("tail range");
    assert_eq!(tail.len(), 1_000);
    assert_eq!(tail, payload[99_000..100_000]);

    // A read starting past EOF is an empty payload, not an error: the JS
    // reader clamps against the size it just stat'ed, this is the safety net.
    let past = read_project_range_at(&project, 200_000, 1_000).expect("past-eof range");
    assert!(past.is_empty());
  }

  #[test]
  fn ranged_read_clamps_length_at_file_end() {
    let directory = TestDirectory::new();
    let project = directory.target();
    fs::write(&project, b"0123456789").expect("write clamp payload");

    let clamped = read_project_range_at(&project, 4, 100).expect("clamped range");
    assert_eq!(clamped, b"456789");

    let whole = read_project_range_at(&project, 0, 100).expect("whole-file range");
    assert_eq!(whole, b"0123456789");

    let none = read_project_range_at(&project, 0, 0).expect("zero-length range");
    assert!(none.is_empty());

    assert_eq!(
      project_file_size(&project).expect("project size"),
      10,
      "size stat feeds the JS reader's window math"
    );
  }

  #[test]
  fn ranged_read_missing_file_errors() {
    let directory = TestDirectory::new();
    let missing = directory.path.join("Missing.studio");
    assert!(read_project_range_at(&missing, 0, 10).is_err());
    assert!(project_file_size(&missing).is_err());
  }

  #[test]
  fn recent_path_key_collapses_verbatim_and_plain_forms() {
    // v50: recent metadata written before the plain-path fix stores the
    // verbatim `\\?\C:\…` form, so re-recording the same project in the plain
    // form must dedup onto the existing entry instead of listing it twice.
    // Both keys are compared on every platform; on Windows the key is also
    // case-folded (case-insensitive file system).
    assert_eq!(
      recent_path_key(Path::new(r"\\?\C:\Users\me\Project.studio")),
      recent_path_key(Path::new(r"C:\Users\me\Project.studio"))
    );
    assert_eq!(
      recent_path_key(Path::new(r"\\?\UNC\server\share\Project.studio")),
      recent_path_key(Path::new(r"\\server\share\Project.studio"))
    );
  }

  struct TestDirectory {
    path: PathBuf,
  }

  impl TestDirectory {
    fn new() -> Self {
      let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock before Unix epoch")
        .as_nanos();
      let path = std::env::temp_dir().join(format!("studio-native-file-test-{nonce}"));
      fs::create_dir(&path).expect("create native file test directory");
      Self { path }
    }

    fn target(&self) -> PathBuf {
      self.path.join("Project.studio")
    }

    fn recent_index(&self) -> PathBuf {
      self.path.join("recent-projects.json")
    }
  }

  fn recent_entry(
    path: PathBuf,
    record_id: &str,
    last_opened_at: u64,
    last_saved_at: Option<u64>,
  ) -> RecentProjectEntry {
    RecentProjectEntry {
      record_id: record_id.to_owned(),
      display_name: record_id.to_owned(),
      file_name: "Project.studio".to_owned(),
      path,
      last_opened_at,
      last_saved_at,
    }
  }

  impl Drop for TestDirectory {
    fn drop(&mut self) {
      let _ = fs::remove_dir_all(&self.path);
    }
  }

  #[test]
  fn recent_metadata_round_trips_with_version_and_camel_case_fields() {
    let directory = TestDirectory::new();
    let metadata_path = directory.recent_index();
    let project_path = directory.target();
    fs::write(&project_path, b"project").expect("write recent project");
    let index = RecentProjectIndex {
      schema_version: RECENT_SCHEMA_VERSION,
      projects: vec![recent_entry(project_path, "recent-1", 42, Some(40))],
    };

    save_recent_index_at(&metadata_path, &index).expect("save recent metadata");

    let raw = fs::read_to_string(&metadata_path).expect("read recent metadata");
    assert!(raw.contains("\"schemaVersion\": 1"));
    assert!(raw.contains("\"lastOpenedAt\": 42"));
    assert!(raw.contains("\"lastSavedAt\": 40"));
    let loaded = load_recent_index_at(&metadata_path).expect("load recent metadata");
    assert_eq!(loaded.projects.len(), 1);
    assert_eq!(loaded.projects[0].record_id, "recent-1");
    assert_eq!(loaded.projects[0].path, directory.target());
  }

  #[test]
  fn forgetting_recent_metadata_preserves_the_project_file() {
    let directory = TestDirectory::new();
    let metadata_path = directory.recent_index();
    let project_path = directory.target();
    let project_bytes = b"project bytes must remain untouched";
    fs::write(&project_path, project_bytes).expect("write recent project");
    let index = RecentProjectIndex {
      schema_version: RECENT_SCHEMA_VERSION,
      projects: vec![recent_entry(project_path.clone(), "forget-me", 42, None)],
    };
    save_recent_index_at(&metadata_path, &index).expect("save recent metadata");

    let updated = forget_recent_project_at(&metadata_path, "forget-me")
      .expect("forget recent metadata");

    assert!(updated.projects.is_empty());
    assert!(project_path.is_file(), "forgetting metadata must not delete the project");
    assert_eq!(
      fs::read(&project_path).expect("read project after forgetting metadata"),
      project_bytes,
    );
  }

  #[test]
  fn malformed_primary_metadata_recovers_from_the_valid_backup() {
    let directory = TestDirectory::new();
    let metadata_path = directory.recent_index();
    let backup_path = recent_backup_path(&metadata_path);
    let backup_index = RecentProjectIndex {
      schema_version: RECENT_SCHEMA_VERSION,
      projects: vec![recent_entry(
        directory.target(),
        "recovered-record",
        11,
        None,
      )],
    };
    fs::write(&metadata_path, b"{ malformed metadata").expect("write malformed metadata");
    fs::write(
      &backup_path,
      serde_json::to_vec(&backup_index).expect("encode backup metadata"),
    )
    .expect("write backup metadata");

    let loaded = load_recent_index_at(&metadata_path).expect("recover recent metadata");

    assert_eq!(loaded.projects.len(), 1);
    assert_eq!(loaded.projects[0].record_id, "recovered-record");
  }

  #[test]
  fn recent_metadata_is_deduplicated_and_updates_saved_state() {
    let directory = TestDirectory::new();
    let project_path = directory.target();
    fs::write(&project_path, b"project").expect("write recent project");
    let mut index = RecentProjectIndex::default();

    upsert_recent_project(
      &mut index,
      project_path.clone(),
      "Project.studio".to_owned(),
      "First name".to_owned(),
      "opened",
      10,
    )
    .expect("record opened project");
    let record_id = index.projects[0].record_id.clone();
    upsert_recent_project(
      &mut index,
      project_path,
      "Project.studio".to_owned(),
      "Renamed project".to_owned(),
      "saved",
      20,
    )
    .expect("record saved project");

    assert_eq!(index.projects.len(), 1);
    assert_eq!(index.projects[0].record_id, record_id);
    assert_eq!(index.projects[0].display_name, "Renamed project");
    assert_eq!(index.projects[0].last_opened_at, 20);
    assert_eq!(index.projects[0].last_saved_at, Some(20));
    assert!(upsert_recent_project(
      &mut index,
      directory.path.join("other.studio"),
      "other.studio".to_owned(),
      "Other".to_owned(),
      "deleted",
      30,
    )
    .is_err());
    assert_eq!(index.projects.len(), 1);
  }

  #[test]
  fn recent_metadata_is_sorted_uncapped_and_marks_missing_projects() {
    let directory = TestDirectory::new();
    let available_path = directory.path.join("project-20.studio");
    fs::write(&available_path, b"project").expect("write available recent project");
    let mut index = RecentProjectIndex::default();
    // 21 entries: one more than the old fixed cap — none of them may be dropped.
    for opened_at in 0..=20u64 {
      index.projects.push(recent_entry(
        directory.path.join(format!("project-{opened_at}.studio")),
        &format!("recent-{opened_at}"),
        opened_at,
        None,
      ));
    }

    sort_recent_projects(&mut index);
    let views = recent_views(&index);

    assert_eq!(index.projects.len(), 21);
    assert_eq!(index.projects.first().unwrap().last_opened_at, 20);
    assert_eq!(index.projects.last().unwrap().last_opened_at, 0);
    assert!(views.iter().any(|project| project.record_id == "recent-0"));
    assert_eq!(
      views
        .iter()
        .find(|project| project.record_id == "recent-20")
        .unwrap()
        .state,
      "available"
    );
    assert_eq!(
      views
        .iter()
        .find(|project| project.record_id == "recent-1")
        .unwrap()
        .state,
      "missing"
    );
  }

  #[test]
  fn project_names_are_sanitized_for_the_file_system() {
    assert_eq!(
      sanitize_project_name("  Brand Book  ").ok(),
      Some("Brand Book".to_owned())
    );
    assert_eq!(
      sanitize_project_name("a/b\\c:d*e?f\"g<h>i|j").ok(),
      Some("a-b-c-d-e-f-g-h-i-j".to_owned())
    );
    assert_eq!(
      sanitize_project_name("trailing dots...").ok(),
      Some("trailing dots".to_owned())
    );
    assert!(sanitize_project_name("   ").is_err());
    assert!(sanitize_project_name("...").is_err());
    assert!(sanitize_project_name(&"x".repeat(121)).is_err());
  }

  #[test]
  fn renaming_updates_the_file_and_the_metadata_entry() {
    let directory = TestDirectory::new();
    let metadata_path = directory.recent_index();
    let project_path = directory.target();
    fs::write(&project_path, b"project").expect("write project");
    let index = RecentProjectIndex {
      schema_version: RECENT_SCHEMA_VERSION,
      projects: vec![recent_entry(project_path.clone(), "rename-me", 42, None)],
    };
    save_recent_index_at(&metadata_path, &index).expect("save metadata");
    let state = NativeFileState::default();

    let updated = rename_recent_project_at(&metadata_path, &state, "rename-me", "  Brand Book ")
      .expect("rename project");

    assert_eq!(updated.projects.len(), 1);
    assert_eq!(updated.projects[0].display_name, "Brand Book");
    assert_eq!(updated.projects[0].file_name, "Brand Book.studio");
    assert!(updated.projects[0].path.is_file(), "renamed file must exist");
    assert!(!project_path.exists(), "old file name must be gone");
    let reloaded = load_recent_index_at(&metadata_path).expect("reload metadata");
    assert_eq!(reloaded.projects[0].file_name, "Brand Book.studio");
  }

  #[test]
  fn rename_rejects_a_name_that_already_exists() {
    let directory = TestDirectory::new();
    let metadata_path = directory.recent_index();
    let project_path = directory.target();
    let taken_path = directory.path.join("Taken.studio");
    fs::write(&project_path, b"project").expect("write project");
    fs::write(&taken_path, b"taken").expect("write taken file");
    let index = RecentProjectIndex {
      schema_version: RECENT_SCHEMA_VERSION,
      projects: vec![recent_entry(project_path.clone(), "rename-me", 42, None)],
    };
    save_recent_index_at(&metadata_path, &index).expect("save metadata");
    let state = NativeFileState::default();

    let result = rename_recent_project_at(&metadata_path, &state, "rename-me", "Taken");

    assert!(result.is_err());
    assert!(project_path.is_file(), "original file must survive");
    assert_eq!(
      fs::read(&taken_path).expect("taken file untouched"),
      b"taken",
    );
    let reloaded = load_recent_index_at(&metadata_path).expect("reload metadata");
    assert_eq!(reloaded.projects[0].file_name, "Project.studio");
  }

  #[test]
  fn moving_updates_the_file_location_and_the_metadata_entry() {
    let directory = TestDirectory::new();
    let metadata_path = directory.recent_index();
    let project_path = directory.target();
    fs::write(&project_path, b"project").expect("write project");
    let destination = directory.path.join("Moved");
    fs::create_dir(&destination).expect("create destination folder");
    let index = RecentProjectIndex {
      schema_version: RECENT_SCHEMA_VERSION,
      projects: vec![recent_entry(project_path.clone(), "move-me", 42, None)],
    };
    save_recent_index_at(&metadata_path, &index).expect("save metadata");
    let state = NativeFileState::default();

    let updated =
      move_recent_project_to(&metadata_path, &state, "move-me", &destination).expect("move project");

    assert_eq!(updated.projects.len(), 1);
    assert!(updated.projects[0].path.is_file(), "moved file must exist");
    assert_eq!(updated.projects[0].file_name, "Project.studio");
    assert!(!project_path.exists(), "original location must be empty");
    let reloaded = load_recent_index_at(&metadata_path).expect("reload metadata");
    assert_eq!(reloaded.projects[0].path.parent(), Some(destination.as_path()));
  }

  #[test]
  fn moving_rejects_a_destination_that_already_holds_the_file() {
    let directory = TestDirectory::new();
    let metadata_path = directory.recent_index();
    let project_path = directory.target();
    fs::write(&project_path, b"project").expect("write project");
    let destination = directory.path.join("Moved");
    fs::create_dir(&destination).expect("create destination folder");
    fs::write(destination.join("Project.studio"), b"occupied").expect("write occupied target");
    let index = RecentProjectIndex {
      schema_version: RECENT_SCHEMA_VERSION,
      projects: vec![recent_entry(project_path.clone(), "move-me", 42, None)],
    };
    save_recent_index_at(&metadata_path, &index).expect("save metadata");
    let state = NativeFileState::default();

    let result = move_recent_project_to(&metadata_path, &state, "move-me", &destination);

    assert!(result.is_err());
    assert!(project_path.is_file(), "original file must survive");
    assert_eq!(
      fs::read(destination.join("Project.studio")).expect("occupied target untouched"),
      b"occupied",
    );
  }

  #[test]
  fn deleting_removes_the_file_and_forgets_only_that_entry() {
    let directory = TestDirectory::new();
    let metadata_path = directory.recent_index();
    let project_path = directory.target();
    let keeper_path = directory.path.join("Keeper.studio");
    fs::write(&project_path, b"doomed").expect("write doomed project");
    fs::write(&keeper_path, b"keeper").expect("write keeper project");
    let index = RecentProjectIndex {
      schema_version: RECENT_SCHEMA_VERSION,
      projects: vec![
        recent_entry(project_path.clone(), "delete-me", 42, None),
        recent_entry(keeper_path.clone(), "keep-me", 10, None),
      ],
    };
    save_recent_index_at(&metadata_path, &index).expect("save metadata");
    let state = NativeFileState::default();

    let updated = delete_recent_project_at(&metadata_path, &state, "delete-me").expect("delete project");

    assert_eq!(updated.projects.len(), 1);
    assert_eq!(updated.projects[0].record_id, "keep-me");
    assert!(!project_path.exists(), "deleted file must be gone");
    assert!(keeper_path.is_file(), "other projects must survive");
    let reloaded = load_recent_index_at(&metadata_path).expect("reload metadata");
    assert_eq!(reloaded.projects.len(), 1);
  }

  #[test]
  fn deleting_a_missing_file_still_forgets_the_entry() {
    let directory = TestDirectory::new();
    let metadata_path = directory.recent_index();
    let index = RecentProjectIndex {
      schema_version: RECENT_SCHEMA_VERSION,
      projects: vec![recent_entry(directory.path.join("Gone.studio"), "gone", 42, None)],
    };
    save_recent_index_at(&metadata_path, &index).expect("save metadata");
    let state = NativeFileState::default();

    let updated = delete_recent_project_at(&metadata_path, &state, "gone").expect("delete stale entry");

    assert!(updated.projects.is_empty());
    let reloaded = load_recent_index_at(&metadata_path).expect("reload metadata");
    assert!(reloaded.projects.is_empty());
  }

  #[test]
  fn successful_write_replaces_the_target_with_complete_new_bytes() {
    let directory = TestDirectory::new();
    let target = directory.target();
    let old = b"old-project-bytes";
    let new = b"new-complete-project-bytes";
    fs::write(&target, old).expect("write original project");

    atomic_write(&target, new).expect("atomic write succeeds");

    assert_eq!(fs::read(&target).expect("read replaced project"), new);
    assert_eq!(fs::read_dir(&directory.path).expect("list project directory").count(), 1);
  }

  #[test]
  fn temp_creation_failure_preserves_the_original_target() {
    let directory = TestDirectory::new();
    let target = directory.target();
    let old = b"original-project";
    fs::write(&target, old).expect("write original project");
    let expected = io::Error::new(io::ErrorKind::PermissionDenied, "injected temp creation failure");

    let result = atomic_write_with(
      &target,
      b"new-project",
      |_target| Err(io::Error::new(expected.kind(), expected.to_string())),
      |_file, _bytes| panic!("write must not run"),
      |_file| panic!("flush must not run"),
      |_temp, _target| panic!("replace must not run"),
    );

    assert_eq!(result.expect_err("write must fail").kind(), expected.kind());
    assert_eq!(fs::read(&target).expect("read original project"), old);
    assert_eq!(fs::read_dir(&directory.path).expect("list project directory").count(), 1);
  }

  #[test]
  fn partial_temp_write_and_flush_failure_preserve_the_original_target() {
    let directory = TestDirectory::new();
    let target = directory.target();
    let old = b"original-project";
    let new = b"new-project-that-is-longer";
    fs::write(&target, old).expect("write original project");

    let result = atomic_write_with(
      &target,
      new,
      create_temp_file,
      |file, bytes| file.write_all(&bytes[..5]),
      |_file| Err(io::Error::new(io::ErrorKind::Other, "injected flush failure")),
      |_temp, _target| panic!("replace must not run after flush failure"),
    );

    assert!(result.is_err());
    assert_eq!(fs::read(&target).expect("read original project"), old);
    assert_eq!(fs::read_dir(&directory.path).expect("list project directory").count(), 1);
  }

  #[test]
  fn replacement_failure_after_flush_and_close_preserves_the_original_target() {
    let directory = TestDirectory::new();
    let target = directory.target();
    let old = b"original-project";
    let new = b"new-project";
    fs::write(&target, old).expect("write original project");

    let result = atomic_write_with(
      &target,
      new,
      create_temp_file,
      |file, bytes| file.write_all(bytes),
      |file| file.sync_all(),
      |_temp, _target| Err(io::Error::new(io::ErrorKind::Other, "injected replacement failure")),
    );

    assert!(result.is_err());
    assert_eq!(fs::read(&target).expect("read original project"), old);
    assert_eq!(fs::read_dir(&directory.path).expect("list project directory").count(), 1);
  }

  #[test]
  fn deleted_target_is_not_recreated_by_an_existing_file_save() {
    let directory = TestDirectory::new();
    let target = directory.target();
    fs::write(&target, b"original-project").expect("write original project");
    fs::remove_file(&target).expect("delete original project");

    let result = atomic_write_existing(&target, b"new-project");

    assert_eq!(result.expect_err("save must fail for a deleted target").kind(), io::ErrorKind::NotFound);
    assert!(!target.exists(), "a stale native reference must not recreate the target");
    assert_eq!(fs::read_dir(&directory.path).expect("list project directory").count(), 0);
  }

  #[cfg(windows)]
  #[test]
  fn locked_target_rejects_replacement_without_changing_original_bytes() {
    use std::os::windows::fs::OpenOptionsExt;

    let directory = TestDirectory::new();
    let target = directory.target();
    let old = b"original-project";
    fs::write(&target, old).expect("write original project");
    let lock = OpenOptions::new()
      .read(true)
      .write(true)
      .share_mode(0)
      .open(&target)
      .expect("open target without sharing");

    let result = atomic_write(&target, b"new-project");
    drop(lock);

    assert!(result.is_err(), "replacement unexpectedly succeeded for locked target");
    assert_eq!(fs::read(&target).expect("read original project"), old);
    assert_eq!(fs::read_dir(&directory.path).expect("list project directory").count(), 1);
  }

  fn autosave_meta(saved_at: u64) -> AutosaveMeta {
    AutosaveMeta {
      schema_version: AUTOSAVE_SCHEMA_VERSION,
      saved_at,
      display_name: "Untitled.studio".to_owned(),
    }
  }

  /// Mirrors the two-command production write: payload first, metadata second.
  fn write_autosave_files(directory: &TestDirectory, meta: &AutosaveMeta, payload: &[u8]) {
    let payload_path = directory.path.join(AUTOSAVE_PAYLOAD_FILE);
    let meta_path = directory.path.join(AUTOSAVE_META_FILE);
    atomic_write(&payload_path, payload).expect("write autosave payload");
    let meta_bytes = serde_json::to_vec_pretty(meta).expect("encode autosave metadata");
    atomic_write(&meta_path, &meta_bytes).expect("write autosave metadata");
  }

  #[test]
  fn autosave_meta_round_trips_with_camel_case_fields() {
    let directory = TestDirectory::new();
    let meta_path = directory.path.join(AUTOSAVE_META_FILE);
    write_autosave_files(&directory, &autosave_meta(42), b"payload");

    let raw = fs::read_to_string(&meta_path).expect("read autosave metadata");
    assert!(raw.contains("\"schemaVersion\": 1"));
    assert!(raw.contains("\"savedAt\": 42"));
    assert!(raw.contains("\"displayName\": \"Untitled.studio\""));

    let meta = autosave_read_meta_at(&meta_path)
      .expect("load autosave metadata")
      .expect("autosave metadata is present");
    assert_eq!(meta.saved_at, 42);
    assert_eq!(meta.display_name, "Untitled.studio");
  }

  #[test]
  fn autosave_read_meta_without_a_payload_is_not_a_recoverable_snapshot() {
    let directory = TestDirectory::new();
    let meta_path = directory.path.join(AUTOSAVE_META_FILE);
    let meta_bytes = serde_json::to_vec_pretty(&autosave_meta(7)).expect("encode metadata");
    fs::write(&meta_path, meta_bytes).expect("write orphaned metadata marker");

    // The command-level rule: no payload file means no recovery offer. The
    // payload check itself lives in the command; here we assert the marker
    // alone is parseable so the command's payload gate is the only blocker.
    let parsed = autosave_read_meta_at(&meta_path)
      .expect("parse metadata")
      .expect("metadata present");
    assert_eq!(parsed.saved_at, 7);
    assert!(
      !directory.path.join(AUTOSAVE_PAYLOAD_FILE).is_file(),
      "orphaned marker must not look like a complete snapshot"
    );
  }

  #[test]
  fn autosave_meta_with_an_unsupported_schema_is_rejected() {
    let directory = TestDirectory::new();
    let meta_path = directory.path.join(AUTOSAVE_META_FILE);
    let future = AutosaveMeta {
      schema_version: AUTOSAVE_SCHEMA_VERSION + 1,
      saved_at: 1,
      display_name: "Future.studio".to_owned(),
    };
    let meta_bytes = serde_json::to_vec_pretty(&future).expect("encode future metadata");
    fs::write(&meta_path, meta_bytes).expect("write future metadata");

    let error = autosave_read_meta_at(&meta_path).expect_err("future schema must be rejected");
    assert!(error.contains("not supported"), "unexpected error: {error}");
  }

  #[test]
  fn autosave_meta_with_an_over_long_display_name_is_rejected() {
    let directory = TestDirectory::new();
    let meta_path = directory.path.join(AUTOSAVE_META_FILE);
    let long_name = "x".repeat(AUTOSAVE_DISPLAY_NAME_LIMIT + 1);
    let oversized = AutosaveMeta {
      schema_version: AUTOSAVE_SCHEMA_VERSION,
      saved_at: 1,
      display_name: long_name,
    };
    let meta_bytes = serde_json::to_vec_pretty(&oversized).expect("encode oversized metadata");
    fs::write(&meta_path, meta_bytes).expect("write oversized metadata");

    let error = autosave_read_meta_at(&meta_path).expect_err("oversized name must be rejected");
    assert!(error.contains("too long"), "unexpected error: {error}");
  }

  #[test]
  fn autosave_clear_removes_only_the_marker_and_tolerates_missing_files() {
    let directory = TestDirectory::new();
    let payload_path = directory.path.join(AUTOSAVE_PAYLOAD_FILE);
    let meta_path = directory.path.join(AUTOSAVE_META_FILE);
    write_autosave_files(&directory, &autosave_meta(9), b"payload");

    // v51: the clear removes the commit marker only — the payload survives
    // as the warm base for the next tail-only snapshot write.
    autosave_clear_at(&meta_path).expect("clear autosave marker");
    assert!(!meta_path.exists());
    assert!(payload_path.exists());

    // Clearing an already-empty slot stays a no-op success.
    autosave_clear_at(&meta_path).expect("clear empty autosave slot");
  }

  #[test]
  fn tail_write_appends_to_the_prefix_and_replaces_atomically() {
    let directory = TestDirectory::new();
    let target = directory.path.join("Container.studio");
    // "Prefix" stands in for the asset region; the tail run rewrites the rest.
    fs::write(&target, b"prefix-bytes-old-tail").expect("write target");

    tail_write(&target, 12, 12 + 4, 21, b"NEW!").expect("tail write");
    assert_eq!(fs::read(&target).expect("read tail-written target"), b"prefix-bytesNEW!");
    // No temporary siblings left behind.
    let leftovers: Vec<_> = fs::read_dir(&directory.path)
      .expect("read test dir")
      .filter_map(|entry| entry.ok())
      .filter(|entry| entry.file_name().to_string_lossy().starts_with('.'))
      .collect();
    assert!(leftovers.is_empty(), "temporary files leaked: {leftovers:?}");
  }

  #[test]
  fn tail_write_refuses_a_target_that_changed_on_disk() {
    let directory = TestDirectory::new();
    let target = directory.path.join("Container.studio");
    fs::write(&target, b"12-bytes!").expect("write target");

    let error = tail_write(&target, 4, 8, 999, b"tail")
      .expect_err("size mismatch must abort the tail write");
    assert!(error.to_string().contains("changed on disk"));
    // The target was not touched.
    assert_eq!(fs::read(&target).expect("read untouched target"), b"12-bytes!");
  }

  #[test]
  fn tail_write_shrinking_runs_truncate_the_file() {
    let directory = TestDirectory::new();
    let target = directory.path.join("Container.studio");
    fs::write(&target, b"prefix-old-longer-tail").expect("write target");

    // A shorter tail (assets removed under the dead-byte threshold) must
    // shrink the file to exactly `final_size`.
    tail_write(&target, 6, 6 + 3, 22, b"NEW").expect("shrinking tail write");
    assert_eq!(fs::read(&target).expect("read shrunk target"), b"prefixNEW");
  }

  #[test]
  fn tail_write_keeps_its_copy_buffer_off_the_stack() {
    // v51.2 regression canary for the STATUS_STACK_OVERFLOW crash: the
    // prefix-copy chunk used to be a 1 MiB stack array while this command
    // runs on the Windows main thread (~1 MiB stack reserve) — the first
    // tail-only autosave of a large project aborted the process
    // (0xc00000fd). The copy now runs on a deliberately tiny 512 KiB
    // stack over a 1.5 MiB prefix (two full chunk iterations): the
    // heap-buffer form passes, and a reintroduced stack array aborts the
    // suite loudly instead of shipping silently.
    let directory = TestDirectory::new();
    let target = directory.path.join("Container.studio");
    let prefix_len = 1024 * 1024 + 512 * 1024;
    let source: Vec<u8> = (0..prefix_len).map(|i| (i % 251) as u8).collect();
    fs::write(&target, &source).expect("write prefix-heavy target");

    let worker_target = target.clone();
    let worker = std::thread::Builder::new()
      .stack_size(512 * 1024)
      .spawn(move || {
        tail_write(
          &worker_target,
          prefix_len as u64,
          prefix_len as u64 + 4,
          prefix_len as u64,
          b"TAIL",
        )
        .expect("tail write must fit in a 512 KiB stack");
      })
      .expect("spawn small-stack worker");
    worker.join().expect("small-stack worker must not crash");

    let written = fs::read(&target).expect("read tail-written target");
    assert_eq!(written.len(), prefix_len + 4);
    assert_eq!(&written[..16], &source[..16]);
    assert_eq!(&written[prefix_len..], b"TAIL");
  }

  #[test]
  fn seed_payload_copies_the_project_into_the_slot() {
    let directory = TestDirectory::new();
    let project = directory.path.join("Project.studio");
    fs::write(&project, b"PK-project-bytes").expect("write project");
    let payload = directory.path.join(AUTOSAVE_PAYLOAD_FILE);

    seed_payload_from(&project, &payload).expect("seed payload");
    assert_eq!(fs::read(&payload).expect("read seeded payload"), b"PK-project-bytes");
  }

  #[test]
  fn autosave_payload_round_trips_through_the_read_helper() {
    let directory = TestDirectory::new();
    let payload_path = directory.path.join(AUTOSAVE_PAYLOAD_FILE);
    let payload = b"PK-complete-autosave-payload";
    fs::write(&payload_path, payload).expect("write autosave payload");

    assert_eq!(
      autosave_read_payload_at(&payload_path).expect("read autosave payload"),
      payload
    );
  }

  #[test]
  fn export_file_names_flatten_windows_forbidden_characters() {
    assert_eq!(
      sanitize_export_file_name("Hero: Final?").expect("sanitize forbidden chars"),
      "Hero- Final-"
    );
    assert_eq!(
      sanitize_export_file_name("..\\evil\\card.png").expect("flatten path segments"),
      "card.png"
    );
    assert_eq!(
      sanitize_export_file_name("trailing dot. ").expect("strip trailing dot and space"),
      "trailing dot"
    );
    assert_eq!(
      sanitize_export_file_name("Layer@2x").expect("keep suffix text"),
      "Layer@2x"
    );
    assert_eq!(
      sanitize_export_file_name(".hidden").expect("leading dot stays a name"),
      ".hidden"
    );
  }

  #[test]
  fn export_file_names_cap_the_base_but_keep_the_extension() {
    let long = format!("{}{}", "n".repeat(200), ".png");
    let sanitized = sanitize_export_file_name(&long).expect("sanitize long name");
    assert_eq!(sanitized.chars().count(), 150);
    assert!(sanitized.ends_with(".png"));

    // A unicode extension survives intact and is counted by characters.
    let unicode = format!("{}{}", "ل".repeat(200), ".نگ");
    let sanitized = sanitize_export_file_name(&unicode).expect("sanitize unicode name");
    assert_eq!(sanitized.chars().count(), 150);
    assert!(sanitized.ends_with(".نگ"));
  }

  #[test]
  fn export_file_names_reject_unusable_input() {
    assert!(sanitize_export_file_name("").is_err());
    assert!(sanitize_export_file_name("   ").is_err());
    assert!(sanitize_export_file_name(". . .").is_err());
  }

  #[test]
  fn staging_an_export_file_registers_the_sanitized_path() {
    let directory = TestDirectory::new();
    let state = NativeFileState::default();
    let batch = state
      .register_path(directory.path.clone())
      .expect("register export folder");

    let staged = stage_export_file_in(&state, &batch, "Hero: Final?@2x.png")
      .expect("stage export file");

    assert_eq!(staged.file_name, "Hero- Final-@2x.png");
    let resolved = state
      .resolve(&staged)
      .expect("resolve staged export path");
    assert_eq!(resolved, directory.path.join("Hero- Final-@2x.png"));
    // The staged path does not exist until the raw-body write lands; the
    // batch token itself still resolves to the folder.
    assert!(!resolved.exists());
    assert!(directory.path.is_dir());
  }

  #[test]
  fn staging_rejects_unusable_names_and_missing_folders() {
    let directory = TestDirectory::new();
    let state = NativeFileState::default();
    let batch = state
      .register_path(directory.path.clone())
      .expect("register export folder");

    assert!(stage_export_file_in(&state, &batch, "   ").is_err());

    let ghost = state
      .register_path(directory.path.join("vanished"))
      .expect("register ghost folder");
    assert!(stage_export_file_in(&state, &ghost, "A.png").is_err());
  }
}
