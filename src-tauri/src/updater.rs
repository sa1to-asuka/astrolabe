//! GitHub release version checking and seamless in-app desktop updates (Windows).
//! Uses zero extra crates: leverages system PowerShell for TLS/proxy-aware GitHub API
//! requests and downloads, then spawns a detached updater script to replace files and relaunch.
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use crate::runtime::storage;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

pub(crate) const REPO_URL: &str = "https://github.com/sa1to-asuka/astrolabe";
const RELEASES_URL: &str = "https://github.com/sa1to-asuka/astrolabe/releases";
const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateInfo {
    pub(crate) current_version: String,
    pub(crate) latest_version: String,
    pub(crate) has_update: bool,
    pub(crate) release_name: String,
    pub(crate) release_notes: String,
    pub(crate) release_url: String,
    pub(crate) published_at: String,
    pub(crate) app_mode: String,
    pub(crate) recommended_asset_name: Option<String>,
    pub(crate) recommended_download_url: Option<String>,
    pub(crate) recommended_size: Option<u64>,
}

#[derive(Clone, Debug, Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
}

#[derive(Clone, Debug, Deserialize)]
struct GhRelease {
    #[serde(default)]
    tag_name: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    html_url: String,
    #[serde(default)]
    published_at: String,
    #[serde(default)]
    assets: Vec<GhAsset>,
}

fn encode_powershell(script: &str) -> String {
    let mut bytes = Vec::new();
    for unit in script.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn run_powershell_encoded(script: &str) -> Result<(bool, String, String), String> {
    let encoded = encode_powershell(script);
    let mut cmd = Command::new("powershell");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        &encoded,
    ]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let output = cmd
        .output()
        .map_err(|e| format!("无法启动系统 PowerShell 以检查更新：{e}"))?;
    Ok((
        output.status.success(),
        String::from_utf8_lossy(&output.stdout).into_owned(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    ))
}

pub(crate) fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let s = raw.trim().trim_start_matches(['v', 'V']);
    let core = s.split(['-', '+']).next().unwrap_or(s);
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

pub(crate) fn version_is_newer(latest: &str, current: &str) -> bool {
    match (parse_semver(latest), parse_semver(current)) {
        (Some(l), Some(c)) => {
            let latest_pre = latest.trim().trim_start_matches(['v', 'V']).contains('-');
            let current_pre = current.trim().trim_start_matches(['v', 'V']).contains('-');
            if l != c {
                l > c
            } else if latest_pre != current_pre {
                !latest_pre && current_pre
            } else {
                latest.trim().trim_start_matches(['v', 'V']) != current.trim().trim_start_matches(['v', 'V'])
            }
        }
        _ => {
            let l = latest.trim();
            let c = current.trim();
            !l.is_empty() && l != c
        }
    }
}

fn detect_app_mode() -> (&'static str, PathBuf) {
    let exe = std::env::current_exe().unwrap_or_default();
    let dir = exe.parent().map(Path::to_path_buf).unwrap_or_default();
    let lower = dir.to_string_lossy().to_ascii_lowercase();
    if cfg!(debug_assertions)
        || lower.contains("\\target\\debug")
        || lower.contains("\\target\\release")
        || lower.contains("/target/debug")
        || lower.contains("/target/release")
    {
        return ("dev", exe);
    }
    if dir.join("uninstall.exe").is_file() {
        return ("installed", exe);
    }
    ("portable", exe)
}

fn choose_asset<'a>(assets: &'a [GhAsset], mode: &str) -> Option<&'a GhAsset> {
    let lower = |a: &&GhAsset| a.name.to_ascii_lowercase();
    let setup = || {
        assets
            .iter()
            .find(|a| lower(a).ends_with(".exe") && lower(a).contains("setup"))
            .or_else(|| assets.iter().find(|a| lower(a).ends_with(".exe")))
    };
    let portable_zip = || {
        assets
            .iter()
            .find(|a| lower(a).ends_with(".zip") && lower(a).contains("portable"))
            .or_else(|| assets.iter().find(|a| lower(a).ends_with(".zip")))
    };
    if mode == "portable" {
        portable_zip().or_else(setup)
    } else {
        setup().or_else(portable_zip)
    }
}

fn fetch_latest_release() -> Result<GhRelease, String> {
    let script = r#"
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
try {
  $headers = @{ 'User-Agent' = 'Astrolabe-Desktop'; 'Accept' = 'application/vnd.github+json' }
  $r = Invoke-RestMethod -Uri 'https://api.github.com/repos/sa1to-asuka/astrolabe/releases/latest' -Headers $headers -TimeoutSec 20
  $out = @{
    tag_name = [string]$r.tag_name
    name = [string]$r.name
    body = [string]$r.body
    html_url = [string]$r.html_url
    published_at = [string]$r.published_at
    assets = @($r.assets | ForEach-Object { @{ name = [string]$_.name; browser_download_url = [string]$_.browser_download_url; size = [int64]$_.size } })
  }
  $out | ConvertTo-Json -Depth 6 -Compress
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
"#;
    let (ok, stdout, stderr) = run_powershell_encoded(script)?;
    if !ok {
        let detail = if stderr.trim().is_empty() { "网络请求失败" } else { stderr.trim() };
        return Err(format!("无法连接 GitHub 检查更新：{detail}"));
    }
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return Err("GitHub 版本检查返回为空，请稍后重试".into());
    }
    serde_json::from_str::<GhRelease>(trimmed)
        .map_err(|e| format!("解析 GitHub 版本信息失败：{e}"))
}

#[tauri::command]
pub(crate) async fn check_for_updates() -> Result<UpdateInfo, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let release = fetch_latest_release()?;
        let latest_raw = release.tag_name.trim().trim_start_matches(['v', 'V']).to_owned();
        let latest_version = if latest_raw.is_empty() {
            CURRENT_VERSION.to_owned()
        } else {
            latest_raw
        };
        let (mode, _exe) = detect_app_mode();
        let chosen = choose_asset(&release.assets, mode);
        let release_notes = release.body.trim().to_owned();
        let release_url = if release.html_url.trim().is_empty() {
            RELEASES_URL.to_owned()
        } else {
            release.html_url.trim().to_owned()
        };
        Ok(UpdateInfo {
            current_version: CURRENT_VERSION.to_owned(),
            has_update: version_is_newer(&latest_version, CURRENT_VERSION),
            latest_version,
            release_name: if release.name.trim().is_empty() {
                release.tag_name.trim().to_owned()
            } else {
                release.name.trim().to_owned()
            },
            release_notes,
            release_url,
            published_at: release.published_at.trim().to_owned(),
            app_mode: mode.to_owned(),
            recommended_asset_name: chosen.map(|a| a.name.clone()),
            recommended_download_url: chosen.map(|a| a.browser_download_url.clone()),
            recommended_size: chosen.map(|a| a.size),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn is_allowed_repo_url(url: &str) -> bool {
    let u = url.trim();
    u == REPO_URL
        || u.starts_with(&format!("{REPO_URL}/"))
        || u == "https://github.com/sa1to-asuka/astrolabe/releases"
        || u.starts_with("https://github.com/sa1to-asuka/astrolabe/releases/")
}

fn is_allowed_download_url(url: &str) -> bool {
    let u = url.trim();
    u.starts_with("https://github.com/sa1to-asuka/astrolabe/releases/")
        || u.starts_with("https://objects.githubusercontent.com/")
        || u.starts_with("https://release-assets.githubusercontent.com/")
        || u.starts_with("https://github-releases.githubusercontent.com/")
}

fn is_safe_asset_name(name: &str) -> bool {
    let n = name.trim();
    if n.is_empty() || n.len() > 160 || n.contains("..") || n.contains('/') || n.contains('\\') || n.contains(':') {
        return false;
    }
    let lower = n.to_ascii_lowercase();
    lower.ends_with(".exe") || lower.ends_with(".zip")
}

#[tauri::command]
pub(crate) fn open_external_url(url: String) -> Result<(), String> {
    if !is_allowed_repo_url(&url) {
        return Err("仅允许打开 Astrolabe 官方 GitHub 链接".into());
    }
    #[cfg(windows)]
    {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", &url]);
        cmd.creation_flags(0x08000000);
        cmd.spawn().map_err(|e| format!("无法打开浏览器：{e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg(&url).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open").arg(&url).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn ps_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn build_updater_script(
    target_pid: u32,
    asset_path: &Path,
    target_exe: &Path,
    updates_dir: &Path,
    mode: &str,
) -> String {
    let log = updates_dir.join("update.log");
    let target_exe_str = target_exe.to_string_lossy().into_owned();
    let asset_str = asset_path.to_string_lossy().into_owned();
    let log_str = log.to_string_lossy().into_owned();
    let exe_dir_str = target_exe
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    let extract_str = updates_dir.join("extract").to_string_lossy().into_owned();
    let is_zip = asset_str.to_ascii_lowercase().ends_with(".zip");

    let mut script = String::new();
    script.push_str(&format!(
        r#"$ErrorActionPreference = 'Continue'
$log = {log}
function Write-UpdateLog($msg) {{
  try {{ Add-Content -Path $log -Value ("[{{0}}] {{1}}" -f (Get-Date -Format 'HH:mm:ss'), $msg) -Encoding UTF8 }} catch {{}}
}}
Write-UpdateLog 'Updater started'
$targetPid = {target_pid}
$deadline = (Get-Date).AddSeconds(45)
while ((Get-Process -Id $targetPid -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) {{
  Start-Sleep -Milliseconds 250
}}
Start-Sleep -Milliseconds 450
"#,
        log = ps_single_quote(&log_str),
        target_pid = target_pid,
    ));

    if mode == "portable" && is_zip {
        script.push_str(&format!(
            r#"$extract = {extract}
try {{
  if (Test-Path $extract) {{ Remove-Item -Path $extract -Recurse -Force -ErrorAction SilentlyContinue }}
  Write-UpdateLog 'Extracting portable archive'
  Expand-Archive -Path {asset} -DestinationPath $extract -Force
  $newExe = Get-ChildItem -Path $extract -Recurse -Filter 'astrolabe.exe' | Select-Object -First 1
  if (-not $newExe) {{ Write-UpdateLog 'astrolabe.exe not found in archive'; exit 1 }}
  $srcDir = $newExe.Directory.FullName
  Write-UpdateLog ("Copying " + $srcDir + " -> " + {exe_dir})
  Copy-Item -Path (Join-Path $srcDir '*') -Destination {exe_dir} -Recurse -Force
  Write-UpdateLog 'Launching updated app'
  Start-Process -FilePath {target_exe} -WorkingDirectory {exe_dir}
  Start-Sleep -Milliseconds 800
  Remove-Item -Path $extract -Recurse -Force -ErrorAction SilentlyContinue
}} catch {{
  Write-UpdateLog ("Portable update failed: " + $_.Exception.Message)
  try {{ Start-Process -FilePath {target_exe} -WorkingDirectory {exe_dir} }} catch {{}}
}}
"#,
            extract = ps_single_quote(&extract_str),
            asset = ps_single_quote(&asset_str),
            exe_dir = ps_single_quote(&exe_dir_str),
            target_exe = ps_single_quote(&target_exe_str),
        ));
    } else {
        script.push_str(&format!(
            r#"try {{
  Write-UpdateLog 'Running silent installer'
  $p = Start-Process -FilePath {asset} -ArgumentList '/S' -PassThru -Wait
  Write-UpdateLog ("Installer exit code: " + $p.ExitCode)
  Start-Sleep -Milliseconds 700
  Write-UpdateLog 'Launching updated app'
  Start-Process -FilePath {target_exe}
}} catch {{
  Write-UpdateLog ("Installer update failed: " + $_.Exception.Message)
  try {{ Start-Process -FilePath {target_exe} }} catch {{}}
}}
"#,
            asset = ps_single_quote(&asset_str),
            target_exe = ps_single_quote(&target_exe_str),
        ));
    }
    script
}

#[tauri::command]
pub(crate) async fn install_update(
    app: tauri::AppHandle,
    download_url: String,
    asset_name: String,
) -> Result<(), String> {
    if !is_allowed_download_url(&download_url) {
        return Err("更新下载地址不受信任，已拒绝".into());
    }
    if !is_safe_asset_name(&asset_name) {
        return Err("无效的更新包文件名".into());
    }
    let (mode, target_exe) = detect_app_mode();
    if mode == "dev" {
        return Err("当前为开发模式运行，不执行自动覆盖更新；请从 GitHub Releases 手动下载安装。".into());
    }
    let updates_dir = storage(&app)?.join("updates");
    fs::create_dir_all(&updates_dir).map_err(|e| format!("无法创建更新目录：{e}"))?;
    let asset_path = updates_dir.join(asset_name.trim());
    if asset_path.exists() {
        let _ = fs::remove_file(&asset_path);
    }

    let url_q = ps_single_quote(download_url.trim());
    let file_q = ps_single_quote(&asset_path.to_string_lossy());
    let dl_script = format!(
        r#"
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
try {{
  Invoke-WebRequest -Uri {url} -OutFile {file} -UseBasicParsing -Headers @{{ 'User-Agent' = 'Astrolabe-Updater' }} -TimeoutSec 600
}} catch {{
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}}
"#,
        url = url_q,
        file = file_q,
    );
    let (ok, _stdout, stderr) = tauri::async_runtime::spawn_blocking(move || {
        run_powershell_encoded(&dl_script)
    })
    .await
    .map_err(|e| e.to_string())??;
    if !ok {
        let detail = if stderr.trim().is_empty() { "下载失败" } else { stderr.trim() };
        return Err(format!("更新包下载失败：{detail}。请检查网络或代理设置后重试"));
    }
    let bytes = fs::metadata(&asset_path).map(|m| m.len()).unwrap_or(0);
    if bytes < 10_000 {
        let _ = fs::remove_file(&asset_path);
        return Err("下载的更新包不完整，请重试".into());
    }

    let pid = std::process::id();
    let script = build_updater_script(pid, &asset_path, &target_exe, &updates_dir, mode);
    let script_path = updates_dir.join("apply_update.ps1");
    fs::write(&script_path, script.as_bytes()).map_err(|e| format!("写入更新脚本失败：{e}"))?;

    let mut cmd = Command::new("powershell");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-File",
        &script_path.to_string_lossy(),
    ]);
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(0x00000008 | 0x00000200);
    cmd.spawn().map_err(|e| format!("启动更新程序失败：{e}"))?;

    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1000));
        handle.exit(0);
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_versions() {
        assert!(version_is_newer("v1.0.1", "1.0.0"));
        assert!(version_is_newer("1.1.0", "1.0.9"));
        assert!(version_is_newer("v2.0.0", "1.9.9"));
        assert!(!version_is_newer("v1.0.0", "1.0.0"));
        assert!(!version_is_newer("0.9.9", "1.0.0"));
        assert!(!version_is_newer("v1.0.0", "1.0.0"));
        assert_eq!(parse_semver("v1.2.3-beta.1"), Some((1, 2, 3)));
    }

    #[test]
    fn selects_assets_matching_install_mode() {
        let assets = vec![
            GhAsset { name: "Astrolabe_1.0.1_x64-setup.exe".into(), browser_download_url: "https://github.com/sa1to-asuka/astrolabe/releases/download/v1.0.1/Astrolabe_1.0.1_x64-setup.exe".into(), size: 22_000_000 },
            GhAsset { name: "Astrolabe_1.0.1_x64-portable.zip".into(), browser_download_url: "https://github.com/sa1to-asuka/astrolabe/releases/download/v1.0.1/Astrolabe_1.0.1_x64-portable.zip".into(), size: 35_000_000 },
        ];
        assert_eq!(choose_asset(&assets, "installed").unwrap().name, "Astrolabe_1.0.1_x64-setup.exe");
        assert_eq!(choose_asset(&assets, "portable").unwrap().name, "Astrolabe_1.0.1_x64-portable.zip");
    }

    #[test]
    fn validates_urls_and_asset_names() {
        assert!(is_allowed_repo_url("https://github.com/sa1to-asuka/astrolabe"));
        assert!(is_allowed_repo_url("https://github.com/sa1to-asuka/astrolabe/releases/tag/v1.0.1"));
        assert!(!is_allowed_repo_url("https://evil.example.com/astrolabe"));
        assert!(is_allowed_download_url("https://github.com/sa1to-asuka/astrolabe/releases/download/v1.0.1/Astrolabe.zip"));
        assert!(is_allowed_download_url("https://release-assets.githubusercontent.com/abc/file.zip"));
        assert!(!is_allowed_download_url("https://evil.example.com/file.exe"));
        assert!(is_safe_asset_name("Astrolabe_1.0.1_x64-setup.exe"));
        assert!(is_safe_asset_name("Astrolabe_1.0.1_x64-portable.zip"));
        assert!(!is_safe_asset_name("../evil.exe"));
        assert!(!is_safe_asset_name("C:\\evil.exe"));
        assert!(!is_safe_asset_name("readme.txt"));
    }

    #[test]
    fn builds_valid_portable_and_installer_updater_scripts() {
        let updates = Path::new(r"C:\Users\Test\AppData\Local\Astrolabe\updates");
        let exe = Path::new(r"D:\Astro\portable\astrolabe.exe");
        let zip = updates.join("Astrolabe_1.0.1_x64-portable.zip");
        let portable = build_updater_script(1234, &zip, exe, updates, "portable");
        assert!(portable.contains(r#""[{0}] {1}" -f"#), "log format must stay unescaped for PowerShell");
        assert!(portable.contains("Expand-Archive"));
        assert!(portable.contains("Wait-Process") || portable.contains("Get-Process -Id $targetPid"));
        assert!(portable.contains("astrolabe.exe"));

        let setup = updates.join("Astrolabe_1.0.1_x64-setup.exe");
        let installed = build_updater_script(99, &setup, Path::new(r"C:\Users\Test\AppData\Local\Astrolabe\astrolabe.exe"), updates, "installed");
        assert!(installed.contains("-ArgumentList '/S'"));
        assert!(!installed.contains("Expand-Archive"));
    }

    #[test]
    fn parses_github_release_payload() {
        let raw = r#"{
          "tag_name": "v1.2.0",
          "name": "Astrolabe 1.2.0",
          "body": "更新说明",
          "html_url": "https://github.com/sa1to-asuka/astrolabe/releases/tag/v1.2.0",
          "published_at": "2026-12-20T10:00:00Z",
          "assets": [
            {"name":"Astrolabe_1.2.0_x64-portable.zip","browser_download_url":"https://github.com/sa1to-asuka/astrolabe/releases/download/v1.2.0/Astrolabe_1.2.0_x64-portable.zip","size":35000000},
            {"name":"Astrolabe_1.2.0_x64-setup.exe","browser_download_url":"https://github.com/sa1to-asuka/astrolabe/releases/download/v1.2.0/Astrolabe_1.2.0_x64-setup.exe","size":22000000}
          ]
        }"#;
        let rel: GhRelease = serde_json::from_str(raw).unwrap();
        assert_eq!(rel.tag_name, "v1.2.0");
        assert_eq!(rel.assets.len(), 2);
        assert_eq!(choose_asset(&rel.assets, "portable").unwrap().name, "Astrolabe_1.2.0_x64-portable.zip");
        assert_eq!(choose_asset(&rel.assets, "installed").unwrap().name, "Astrolabe_1.2.0_x64-setup.exe");
    }
}
