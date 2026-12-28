#[cfg(target_os = "windows")]
use std::fs;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(target_os = "windows")]
use std::path::PathBuf;
#[cfg(target_os = "windows")]
use std::process::{Command, Stdio};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(target_os = "windows")]
const APP_ICON_PNG: &[u8] = include_bytes!("../icons/128x128.png");

#[cfg(target_os = "windows")]
fn ensure_notification_icon_path() -> Option<String> {
  let path: PathBuf = std::env::temp_dir().join("ecocore-design-studio-notify-icon.png");
  let needs_write = match fs::metadata(&path) {
    Ok(meta) => meta.len() != APP_ICON_PNG.len() as u64,
    Err(_) => true,
  };
  if needs_write && fs::write(&path, APP_ICON_PNG).is_err() {
    return None;
  }
  let normalized = path.to_string_lossy().replace('\\', "/");
  Some(format!("file:///{normalized}"))
}

#[cfg(target_os = "windows")]
fn dispatch_windows_toast(title: String, body: String) {
  let icon_uri = ensure_notification_icon_path().unwrap_or_default();
  let ps_script = r#"
$ErrorActionPreference = 'SilentlyContinue'
$title = [System.Security.SecurityElement]::Escape([string]$env:ECOCORE_NOTIFY_TITLE)
$body = [System.Security.SecurityElement]::Escape([string]$env:ECOCORE_NOTIFY_BODY)
$icon = [System.Security.SecurityElement]::Escape([string]$env:ECOCORE_NOTIFY_ICON)
$img = if ($icon -and $icon.Length -gt 0) { "<image placement=`"appLogoOverride`" src=`"$icon`" />" } else { "" }
$xmlStr = "<toast><visual><binding template=`"ToastGeneric`">$img<text>$title</text><text>$body</text></binding></visual></toast>"
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml($xmlStr)
$toast = New-Object Windows.UI.Notifications.ToastNotification $xml
$shown = $false
try {
  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('com.ecocore.designstudio')
  $notifier.Show($toast)
  $shown = $true
} catch {}
if (-not $shown) {
  try {
    $fallbackId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
    $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($fallbackId)
    $notifier.Show($toast)
  } catch {}
}
"#;

  std::thread::spawn(move || {
    let mut cmd = Command::new("powershell.exe");
    cmd
      .args([
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-Command",
        ps_script,
      ])
      .env("ECOCORE_NOTIFY_TITLE", title)
      .env("ECOCORE_NOTIFY_BODY", body)
      .env("ECOCORE_NOTIFY_ICON", icon_uri)
      .stdin(Stdio::null())
      .stdout(Stdio::null())
      .stderr(Stdio::null())
      .creation_flags(CREATE_NO_WINDOW);
    let _ = cmd.spawn().and_then(|mut child| child.wait());
  });
}

#[tauri::command]
pub fn native_notify(title: String, body: String) -> Result<bool, String> {
  #[cfg(target_os = "windows")]
  {
    let clean_title = title.trim().to_owned();
    let clean_body = body.trim().to_owned();
    if clean_title.is_empty() && clean_body.is_empty() {
      return Ok(false);
    }
    dispatch_windows_toast(
      if clean_title.is_empty() {
        "EcoCore Design Studio".to_owned()
      } else {
        clean_title
      },
      clean_body,
    );
    return Ok(true);
  }

  #[cfg(not(target_os = "windows"))]
  {
    let _ = (title, body);
    Ok(false)
  }
}
