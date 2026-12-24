mod crc32;
mod native_file;
mod native_http;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .manage(native_file::NativeFileState::default())
    .manage(native_http::NativeHttpState::default())
    .invoke_handler(tauri::generate_handler![
      native_file::native_open_project,
      native_file::native_read_project,
      native_file::native_project_file_size,
      native_file::native_read_project_range,
      native_file::native_log,
      native_file::native_begin_save_as,
      native_file::native_begin_export_as,
      native_file::native_write_project,
      native_file::native_write_project_tail,
      native_file::native_begin_streamed_write,
      native_file::native_write_streamed_chunk,
      native_file::native_commit_streamed_write,
      native_file::native_abort_streamed_write,
      native_file::native_list_recent_projects,
      native_file::native_record_recent_project,
      native_file::native_open_recent_project,
      native_file::native_forget_recent_project,
      native_file::native_rename_recent_project,
      native_file::native_move_recent_project,
      native_file::native_delete_recent_project,
      native_file::native_begin_export_batch,
      native_file::native_stage_export_file,
      native_file::autosave_write_payload,
      native_file::autosave_write_payload_tail,
      native_file::autosave_seed_from_project,
      native_file::autosave_write_meta,
      native_file::autosave_read_meta,
      native_file::autosave_read_payload,
      native_file::autosave_clear,
      native_http::native_http_request,
      native_http::native_http_stream_start,
      native_http::native_http_stream_abort,
    ])
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
