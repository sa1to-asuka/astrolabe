//! Offline satellite TLE cache & on-demand CelesTrak refresh (zero extra crates).
//! Uses the same TLS/proxy-aware PowerShell invocation pattern as `updater.rs`,
//! restricted strictly to an allowlist of CelesTrak GP TLE group URLs.
use std::{
    collections::HashSet,
    fs,
    process::Command,
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use crate::runtime::storage;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const CACHE_FILE: &str = "satellites_tle_cache.json";

const ALLOWED_GROUPS: &[(&str, &str, usize)] = &[
    ("stations", "station", 45),
    ("visual", "bright", 85),
    ("weather", "weather", 35),
    ("gps-ops", "nav", 20),
    ("beidou", "nav", 20),
    ("starlink", "starlink", 45),
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SatelliteTleEntry {
    pub(crate) id: String,
    pub(crate) norad: u32,
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) zh_name: String,
    pub(crate) category: String,
    pub(crate) line1: String,
    pub(crate) line2: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SatelliteTlePayload {
    pub(crate) updated_at: String,
    pub(crate) source: String,
    pub(crate) satellites: Vec<SatelliteTleEntry>,
}

fn chinese_name_for(norad: u32, raw_name: &str) -> String {
    match norad {
        25544 => return "国际空间站 (ISS)".into(),
        48274 => return "中国空间站 (天宫 CSS)".into(),
        20580 => return "哈勃太空望远镜 (HST)".into(),
        43013 => return "NOAA-20 气象卫星".into(),
        25338 => return "NOAA-15 气象卫星".into(),
        28654 => return "NOAA-18 气象卫星".into(),
        33591 => return "NOAA-19 气象卫星".into(),
        54234 => return "NOAA-21 气象卫星".into(),
        25994 => return "Terra 地球观测卫星".into(),
        27424 => return "Aqua 地球观测卫星".into(),
        28376 => return "Aura 地球观测卫星".into(),
        39084 => return "Landsat 8 陆地卫星".into(),
        49260 => return "Landsat 9 陆地卫星".into(),
        40697 => return "Sentinel-2A 哨兵".into(),
        42063 => return "Sentinel-2B 哨兵".into(),
        39634 => return "Sentinel-1A 哨兵".into(),
        38012 => return "风云三号 B".into(),
        43010 => return "风云三号 D".into(),
        49008 => return "风云三号 E".into(),
        57490 => return "风云三号 F".into(),
        _ => {}
    }
    if raw_name.starts_with("FENGYUN") {
        return raw_name.replacen("FENGYUN", "风云", 1);
    }
    if raw_name.starts_with("BEIDOU") {
        return raw_name.replacen("BEIDOU", "北斗", 1);
    }
    String::new()
}

pub(crate) fn is_allowed_celestrak_url(url: &str) -> bool {
    ALLOWED_GROUPS.iter().any(|(group, _, _)| {
        url == format!("https://celestrak.org/NORAD/elements/gp.php?GROUP={group}&FORMAT=tle")
    })
}

pub(crate) fn parse_tle_block(text: &str, category: &str, max_count: usize) -> Vec<SatelliteTleEntry> {
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim_end)
        .filter(|l| !l.trim().is_empty())
        .collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i + 2 < lines.len() && out.len() < max_count {
        let name = lines[i].trim();
        let l1 = lines[i + 1].trim();
        let l2 = lines[i + 2].trim();
        if l1.starts_with("1 ") && l2.starts_with("2 ") && l1.len() >= 68 && l2.len() >= 68 {
            if let Ok(norad) = l1[2..7].trim().parse::<u32>() {
                out.push(SatelliteTleEntry {
                    id: norad.to_string(),
                    norad,
                    name: name.to_string(),
                    zh_name: chinese_name_for(norad, name),
                    category: category.to_string(),
                    line1: l1.to_string(),
                    line2: l2.to_string(),
                });
                i += 3;
                continue;
            }
        }
        i += 1;
    }
    out
}

fn encode_powershell(script: &str) -> String {
    let mut bytes = Vec::new();
    for unit in script.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn fetch_tle_url(url: &str) -> Result<String, String> {
    if !is_allowed_celestrak_url(url) {
        return Err("不允许的星历数据源地址".into());
    }
    let script = format!(
        "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12\n\
         $res = Invoke-RestMethod -Uri '{url}' -Headers @{{'User-Agent'='Astrolabe/1.0'}} -TimeoutSec 18\n\
         [Console]::Out.Write($res)"
    );
    let encoded = encode_powershell(&script);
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
        .map_err(|e| format!("无法启动系统网络请求更新卫星星历：{e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("拉取 CelesTrak 失败：{}", err.trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn iso_now_utc() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Use civil date conversion (Howard Hinnant algorithm) — zero chrono crate needed.
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hh = rem / 3600;
    let mm = (rem % 3600) / 60;
    let ss = rem % 60;
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    format!("{year:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}Z")
}

#[tauri::command]
pub(crate) fn load_cached_satellite_tles(
    app: tauri::AppHandle,
) -> Result<Option<SatelliteTlePayload>, String> {
    let path = storage(&app)?.join(CACHE_FILE);
    if !path.is_file() {
        return Ok(None);
    }
    let bytes = fs::read(&path).map_err(|e| format!("读取本地卫星缓存失败：{e}"))?;
    let payload: SatelliteTlePayload =
        serde_json::from_slice(&bytes).map_err(|e| format!("解析本地卫星缓存失败：{e}"))?;
    Ok(Some(payload))
}

#[tauri::command]
pub(crate) fn fetch_satellite_tles(app: tauri::AppHandle) -> Result<SatelliteTlePayload, String> {
    let mut seen = HashSet::new();
    let mut satellites = Vec::new();
    let mut errors = Vec::new();

    for (group, category, max_count) in ALLOWED_GROUPS {
        let url = format!("https://celestrak.org/NORAD/elements/gp.php?GROUP={group}&FORMAT=tle");
        match fetch_tle_url(&url) {
            Ok(body) => {
                for sat in parse_tle_block(&body, category, *max_count) {
                    if seen.insert(sat.norad) {
                        satellites.push(sat);
                    }
                }
            }
            Err(err) => errors.push(format!("{group}: {err}")),
        }
    }

    if satellites.is_empty() {
        return Err(if errors.is_empty() {
            "未获取到任何卫星星历数据".into()
        } else {
            format!("无法连接到 CelesTrak：{}", errors[0])
        });
    }

    let payload = SatelliteTlePayload {
        updated_at: iso_now_utc(),
        source: "CelesTrak".into(),
        satellites,
    };

    let path = storage(&app)?.join(CACHE_FILE);
    let json = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    let _ = fs::write(&path, json);
    Ok(payload)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_TLE: &str = "\
ISS (ZARYA)
1 25544U 98067A   26353.77086446  .00003459  00000+0  68748-4 0  9998
2 25544  51.6318 101.5701 0006911 146.3126 213.8303 15.49925553600522
CSS (TIANHE)
1 48274U 21035A   26353.50000000  .00018000  00000+0  22000-3 0  9991
2 48274  41.4742 200.1234 0004500 100.0000 260.0000 15.60000000300001
";

    #[test]
    fn parses_valid_tle_and_maps_chinese_names() {
        let parsed = parse_tle_block(SAMPLE_TLE, "station", 10);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].norad, 25544);
        assert_eq!(parsed[0].zh_name, "国际空间站 (ISS)");
        assert_eq!(parsed[1].norad, 48274);
        assert_eq!(parsed[1].zh_name, "中国空间站 (天宫 CSS)");
    }

    #[test]
    fn enforces_celestrak_url_allowlist() {
        assert!(is_allowed_celestrak_url(
            "https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=tle"
        ));
        assert!(!is_allowed_celestrak_url("https://evil.example/tle"));
        assert!(!is_allowed_celestrak_url(
            "https://celestrak.org/NORAD/elements/gp.php?GROUP=secret&FORMAT=tle"
        ));
    }

    #[test]
    fn respects_max_count_and_skips_garbage() {
        let noisy = format!("HEADER LINE\n\n{SAMPLE_TLE}");
        let parsed = parse_tle_block(&noisy, "station", 1);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].norad, 25544);
    }
}
