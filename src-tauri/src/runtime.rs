use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::Manager;
use crate::models::RuntimeStatus;

pub(crate) fn lock_error() -> String {
    "任务状态暂时不可用，请重启应用".into()
}

pub(crate) fn runtime_dir(app: &tauri::AppHandle) -> PathBuf {
    if let Some(dir) = std::env::var_os("ASTROLABE_RUNTIME_DIR") {
        return PathBuf::from(dir);
    }
    if let Ok(resource) = app.path().resource_dir() {
        let candidate = resource.join("runtime");
        if candidate.join("ansvr").exists() {
            return candidate;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            let candidate = exe_dir.join("runtime");
            if candidate.join("ansvr").exists() {
                return candidate;
            }
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.runtime");
    if dev.exists() {
        return dev;
    }
    app.path().resource_dir().unwrap_or_default().join("runtime")
}

pub(crate) fn storage(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

pub(crate) fn engine_root(runtime: &Path) -> PathBuf {
    runtime.join("ansvr/cygwin_ansvr")
}

#[tauri::command]
pub(crate) fn runtime_status(app: tauri::AppHandle) -> RuntimeStatus {
    let runtime = runtime_dir(&app);
    let root = engine_root(&runtime);
    let engine = root.join("lib/astrometry/bin/solve-field.exe");
    let indexes = runtime.join("indexes");
    let count = (4111..=4119)
        .filter(|number| indexes.join(format!("index-{number}.fits")).is_file())
        .count();
    let engine_exists = engine.is_file() && root.join("bin/bash.exe").is_file();
    let ready = engine_exists && count > 0;
    RuntimeStatus {
        ready,
        engine_path: engine_exists.then(|| engine.to_string_lossy().into()),
        index_path: indexes.to_string_lossy().into(),
        index_count: count,
        reason: if ready {
            "本地引擎与星表已就绪。照片解算不需要网络。"
        } else if !engine_exists {
            "未发现本地 Astrometry.net 运行环境。请先运行准备脚本。"
        } else {
            "已找到引擎，请先准备广角星表索引。"
        }
        .into(),
    }
}
