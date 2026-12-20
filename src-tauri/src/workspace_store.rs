//! Workspace session persistence, user preset CRUD, folder scanning with RAW+JPG dedup,
//! and scoped cache storage management.
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;
use crate::{
    models::Workspace,
    runtime::{lock_error, storage},
};

const RAW_EXTS: &[&str] = &[
    "nef", "nrw", "arw", "cr2", "cr3", "dng", "raf", "rw2", "orf", "pef", "srw", "raw",
];
const JPG_EXTS: &[&str] = &["jpg", "jpeg"];
const OTHER_IMG_EXTS: &[&str] = &["png", "tif", "tiff", "fits", "fit", "fts"];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UserPreset {
    pub(crate) id: String,
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) description: String,
    #[serde(default)]
    pub(crate) created_at: String,
    pub(crate) params: serde_json::Value,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderScanResult {
    pub(crate) paths: Vec<String>,
    pub(crate) total_found: usize,
    pub(crate) paired_skipped: usize,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CacheBucket {
    pub(crate) scope: String,
    pub(crate) label: String,
    pub(crate) files: usize,
    pub(crate) bytes: u64,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CacheStats {
    pub(crate) total_bytes: u64,
    pub(crate) total_files: usize,
    pub(crate) buckets: Vec<CacheBucket>,
}

fn dir_stats(path: &Path) -> (usize, u64) {
    let mut files = 0usize;
    let mut bytes = 0u64;
    let Ok(entries) = fs::read_dir(path) else {
        return (0, 0);
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if let Ok(meta) = entry.metadata() {
            if meta.is_dir() {
                let (f, b) = dir_stats(&p);
                files += f;
                bytes += b;
            } else if meta.is_file() {
                files += 1;
                bytes += meta.len();
            }
        }
    }
    (files, bytes)
}

fn scan_folder_impl(
    folder: &Path,
    recursive: bool,
    prefer_raw_over_jpg: bool,
) -> Result<FolderScanResult, String> {
    if !folder.is_dir() {
        return Err("所选路径不是有效文件夹".into());
    }
    let mut by_dir: HashMap<PathBuf, Vec<PathBuf>> = HashMap::new();

    fn walk(dir: &Path, recursive: bool, out: &mut HashMap<PathBuf, Vec<PathBuf>>) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.is_dir() {
                if recursive {
                    walk(&path, true, out);
                }
            } else if meta.is_file() {
                let ext = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())
                    .unwrap_or_default();
                if RAW_EXTS.contains(&ext.as_str())
                    || JPG_EXTS.contains(&ext.as_str())
                    || OTHER_IMG_EXTS.contains(&ext.as_str())
                {
                    out.entry(dir.to_path_buf()).or_default().push(path);
                }
            }
        }
    }

    walk(folder, recursive, &mut by_dir);

    let mut total_found = 0usize;
    let mut paired_skipped = 0usize;
    let mut paths = Vec::new();

    for (_dir, mut files) in by_dir {
        files.sort();
        total_found += files.len();
        let raw_stems: HashSet<String> = if prefer_raw_over_jpg {
            files
                .iter()
                .filter(|p| {
                    p.extension()
                        .and_then(|e| e.to_str())
                        .is_some_and(|e| RAW_EXTS.contains(&e.to_ascii_lowercase().as_str()))
                })
                .filter_map(|p| p.file_stem().map(|s| s.to_string_lossy().to_ascii_lowercase()))
                .collect()
        } else {
            HashSet::new()
        };

        for file in files {
            let ext = file
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            if prefer_raw_over_jpg && JPG_EXTS.contains(&ext.as_str()) {
                let stem = file
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_ascii_lowercase())
                    .unwrap_or_default();
                if raw_stems.contains(&stem) {
                    paired_skipped += 1;
                    continue;
                }
            }
            paths.push(file.to_string_lossy().into_owned());
        }
    }
    paths.sort();

    Ok(FolderScanResult {
        paths,
        total_found,
        paired_skipped,
    })
}

fn compute_cache_stats(root: &Path) -> CacheStats {
    let mut previews = (0usize, 0u64);
    let mut stacks = (0usize, 0u64);
    let mut processing = (0usize, 0u64);

    let images_dir = root.join("images");
    if let Ok(entries) = fs::read_dir(&images_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_owned().to_string();
            let p = entry.path();
            let st = dir_stats(&p);
            if name.starts_with("stack") {
                stacks.0 += st.0;
                stacks.1 += st.1;
            } else if name.starts_with("processed") {
                processing.0 += st.0;
                processing.1 += st.1;
            } else {
                previews.0 += st.0;
                previews.1 += st.1;
            }
        }
    }

    let solves = dir_stats(&root.join("solves"));
    let proc_tmp = dir_stats(&root.join("processing"));
    processing.0 += proc_tmp.0;
    processing.1 += proc_tmp.1;
    let masters = dir_stats(&root.join("masters"));

    let buckets = vec![
        CacheBucket {
            scope: "previews".into(),
            label: "预览与缩略图缓存".into(),
            files: previews.0,
            bytes: previews.1,
        },
        CacheBucket {
            scope: "solves".into(),
            label: "星野解算临时文件".into(),
            files: solves.0,
            bytes: solves.1,
        },
        CacheBucket {
            scope: "processing".into(),
            label: "后期与降噪临时图".into(),
            files: processing.0,
            bytes: processing.1,
        },
        CacheBucket {
            scope: "stacks".into(),
            label: "历史堆栈缓存".into(),
            files: stacks.0,
            bytes: stacks.1,
        },
        CacheBucket {
            scope: "masters".into(),
            label: "主校准帧库 (Master)".into(),
            files: masters.0,
            bytes: masters.1,
        },
    ];
    let total_files = buckets.iter().map(|b| b.files).sum();
    let total_bytes = buckets.iter().map(|b| b.bytes).sum();
    CacheStats {
        total_bytes,
        total_files,
        buckets,
    }
}

fn clear_cache_impl(root: &Path, scopes: &[String]) {
    let want = |s: &str| scopes.iter().any(|x| x == s);
    if want("solves") {
        let _ = fs::remove_dir_all(root.join("solves"));
    }
    if want("processing") {
        let _ = fs::remove_dir_all(root.join("processing"));
    }
    if want("masters") {
        let _ = fs::remove_dir_all(root.join("masters"));
    }
    let clear_previews = want("previews");
    let clear_stacks = want("stacks");
    let clear_proc_imgs = want("processing");
    if clear_previews || clear_stacks || clear_proc_imgs {
        let images_dir = root.join("images");
        if let Ok(entries) = fs::read_dir(&images_dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                let is_stack = name.starts_with("stack");
                let is_proc = name.starts_with("processed");
                let should_remove = (is_stack && clear_stacks)
                    || (is_proc && clear_proc_imgs)
                    || (!is_stack && !is_proc && clear_previews);
                if should_remove {
                    let _ = fs::remove_dir_all(entry.path());
                }
            }
        }
    }
}

fn load_presets_from(path: &Path) -> Vec<UserPreset> {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Vec<UserPreset>>(&bytes).ok())
        .unwrap_or_default()
}

fn save_presets_to(path: &Path, presets: &[UserPreset]) -> Result<(), String> {
    let data = serde_json::to_vec_pretty(presets).map_err(|e| e.to_string())?;
    fs::write(path, data).map_err(|e| format!("保存预设失败：{e}"))
}

#[tauri::command]
pub(crate) fn save_workspace_session(
    app: tauri::AppHandle,
    session: serde_json::Value,
) -> Result<(), String> {
    let dir = storage(&app)?;
    let path = dir.join("workspace_session.json");
    let tmp = dir.join("workspace_session.json.tmp");
    let data = serde_json::to_vec(&session).map_err(|e| e.to_string())?;
    fs::write(&tmp, data).map_err(|e| format!("写入会话失败：{e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("更新会话失败：{e}"))?;
    Ok(())
}

#[tauri::command]
pub(crate) fn load_workspace_session(
    app: tauri::AppHandle,
) -> Result<Option<serde_json::Value>, String> {
    let path = storage(&app)?.join("workspace_session.json");
    if !path.is_file() {
        return Ok(None);
    }
    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(_) => return Ok(None),
    };
    Ok(serde_json::from_slice(&bytes).ok())
}

#[tauri::command]
pub(crate) fn list_user_presets(app: tauri::AppHandle) -> Result<Vec<UserPreset>, String> {
    let path = storage(&app)?.join("user_presets.json");
    Ok(load_presets_from(&path))
}

#[tauri::command]
pub(crate) fn save_user_preset(
    app: tauri::AppHandle,
    mut preset: UserPreset,
) -> Result<Vec<UserPreset>, String> {
    let name = preset.name.trim().to_owned();
    if name.is_empty() {
        return Err("预设名称不能为空".into());
    }
    preset.name = name;
    if preset.id.trim().is_empty() {
        preset.id = format!("preset-{}", &Uuid::new_v4().simple().to_string()[..10]);
    }
    let path = storage(&app)?.join("user_presets.json");
    let mut presets = load_presets_from(&path);
    if let Some(pos) = presets.iter().position(|p| p.id == preset.id) {
        presets[pos] = preset;
    } else {
        presets.push(preset);
    }
    save_presets_to(&path, &presets)?;
    Ok(presets)
}

#[tauri::command]
pub(crate) fn delete_user_preset(
    app: tauri::AppHandle,
    id: String,
) -> Result<Vec<UserPreset>, String> {
    let path = storage(&app)?.join("user_presets.json");
    let mut presets = load_presets_from(&path);
    presets.retain(|p| p.id != id);
    save_presets_to(&path, &presets)?;
    Ok(presets)
}

#[tauri::command]
pub(crate) async fn scan_folder_images(
    folder_path: String,
    recursive: bool,
    prefer_raw_over_jpg: bool,
) -> Result<FolderScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        scan_folder_impl(Path::new(&folder_path), recursive, prefer_raw_over_jpg)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn get_cache_stats(app: tauri::AppHandle) -> Result<CacheStats, String> {
    let root = storage(&app)?;
    tauri::async_runtime::spawn_blocking(move || compute_cache_stats(&root))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn clear_cache(
    app: tauri::AppHandle,
    state: State<'_, Workspace>,
    scopes: Vec<String>,
) -> Result<CacheStats, String> {
    let root = storage(&app)?;
    let should_clear_mem = scopes.iter().any(|s| s == "previews" || s == "processing" || s == "stacks");
    if should_clear_mem {
        if let Ok(mut cache) = state.preview_cache.lock() {
            cache.retain_not_prefix("");
        }
    }
    let _ = lock_error;
    tauri::async_runtime::spawn_blocking(move || {
        clear_cache_impl(&root, &scopes);
        compute_cache_stats(&root)
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_scan_pairs_raw_and_jpg() {
        let dir = std::env::temp_dir().join(format!("astrolabe_scan_{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("DSC_001.NEF"), b"raw").unwrap();
        fs::write(dir.join("DSC_001.JPG"), b"jpg").unwrap();
        fs::write(dir.join("DSC_002.JPG"), b"jpg2").unwrap();
        fs::write(dir.join("sky.fits"), b"fits").unwrap();
        fs::write(dir.join("notes.txt"), b"txt").unwrap();

        let dedup = scan_folder_impl(&dir, true, true).unwrap();
        assert_eq!(dedup.total_found, 4);
        assert_eq!(dedup.paired_skipped, 1);
        assert_eq!(dedup.paths.len(), 3);

        let all = scan_folder_impl(&dir, true, false).unwrap();
        assert_eq!(all.paired_skipped, 0);
        assert_eq!(all.paths.len(), 4);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn cache_stats_and_scoped_clear_preserve_session() {
        let root = std::env::temp_dir().join(format!("astrolabe_cache_{}", Uuid::new_v4().simple()));
        fs::create_dir_all(root.join("images/abc123")).unwrap();
        fs::create_dir_all(root.join("images/stacked-1")).unwrap();
        fs::create_dir_all(root.join("processing")).unwrap();
        fs::create_dir_all(root.join("masters")).unwrap();
        fs::write(root.join("workspace_session.json"), b"{}").unwrap();
        fs::write(root.join("images/abc123/preview.jpg"), vec![0u8; 100]).unwrap();
        fs::write(root.join("images/stacked-1/linear.tif"), vec![0u8; 200]).unwrap();
        fs::write(root.join("processing/tmp.png"), vec![0u8; 50]).unwrap();
        fs::write(root.join("masters/m1.fits"), vec![0u8; 300]).unwrap();

        let before = compute_cache_stats(&root);
        assert_eq!(before.total_bytes, 650);

        clear_cache_impl(&root, &["processing".into(), "previews".into()]);
        assert!(root.join("workspace_session.json").is_file());
        assert!(root.join("masters/m1.fits").is_file());
        assert!(root.join("images/stacked-1/linear.tif").is_file());
        let after = compute_cache_stats(&root);
        assert_eq!(after.total_bytes, 500);

        let _ = fs::remove_dir_all(root);
    }
}
