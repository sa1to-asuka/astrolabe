mod wcs;
mod models;
mod runtime;
mod imaging;
mod fits;
mod raw;
mod solver;
mod refinement;
mod export;
mod stacking;
mod processing;
mod workspace_store;
mod updater;
mod satellites;

#[cfg(debug_assertions)]
use std::{fs, collections::HashSet, sync::{Arc, Mutex}};
use tauri::Manager;
#[cfg(debug_assertions)]
use uuid::Uuid;
use models::*;
use runtime::*;
use imaging::*;
use solver::*;
use export::*;
use stacking::*;
use processing::*;
use workspace_store::*;
use updater::*;
use satellites::*;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Workspace::default())
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                let state = window.state::<Workspace>();
                if let (Ok(active), Ok(mut cancelled)) = (state.active.lock(), state.cancelled.lock()) {
                    cancelled.extend(active.iter().cloned());
                };
            }
        })
        .setup(|_app| {
            #[cfg(debug_assertions)]
            if let Some(output) = std::env::var_os("ASTROLABE_SELF_TEST_OUTPUT") {
                let handle = _app.handle().clone();
                std::thread::spawn(move || {
                    let result = (|| -> Result<SolveResult, String> {
                        let path = if let Some(path) = std::env::var_os("ASTROLABE_SELF_TEST_IMAGE") {
                            std::path::PathBuf::from(path)
                        } else {
                            let path = storage(&handle)?.join("verification.jpg");
                            fs::write(&path, include_bytes!("../../public/example/sky.jpg"))
                                .map_err(|e| e.to_string())?;
                            path
                        };
                        let asset = import_photo(
                            &handle,
                            &path,
                            path.file_name().unwrap_or_default().to_string_lossy().into(),
                        )?;
                        let cached = import_photo(&handle, &path, asset.name.clone())?;
                        let _ = fs::write(
                            format!("{}.import.json", std::path::Path::new(&output).display()),
                            serde_json::to_vec_pretty(&serde_json::json!({ "first": asset, "cached": cached }))
                                .unwrap_or_default(),
                        );
                        if std::env::var_os("ASTROLABE_SELF_TEST_EXPORT").is_some() {
                            let start = std::time::Instant::now();
                            let rendered = prepare_export_asset(&asset)?;
                            let (width, height) = image::image_dimensions(&rendered).map_err(|e| e.to_string())?;
                            if width != asset.width || height != asset.height {
                                return Err("导出尺寸与预览坐标不一致".into());
                            }
                            let _ = fs::write(
                                format!("{}.export.json", std::path::Path::new(&output).display()),
                                serde_json::to_vec_pretty(&serde_json::json!({
                                    "width": width,
                                    "height": height,
                                    "elapsedMs": start.elapsed().as_millis(),
                                    "path": rendered
                                }))
                                .unwrap_or_default(),
                            );
                        }
                        let sky = std::env::var("ASTROLABE_SELF_TEST_SKY")
                            .ok()
                            .and_then(|s| s.parse::<f64>().ok())
                            .unwrap_or(1.0)
                            .clamp(0.3, 1.0);
                        run_solver(
                            handle.clone(),
                            asset,
                            Uuid::new_v4().to_string(),
                            60,
                            sky,
                            Arc::new(Mutex::new(HashSet::new())),
                        )
                    })();
                    let ok = result.is_ok();
                    let _ = fs::write(output, serde_json::to_vec_pretty(&result).unwrap_or_default());
                    handle.exit(if ok { 0 } else { 1 });
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            runtime_status,
            import_image,
            import_example,
            close_image,
            prepare_export,
            solve_image,
            cancel_job,
            export_png,
            load_cached_satellite_tles,
            fetch_satellite_tles,
            stack_frames,
            analyze_subframes,
            list_master_frames,
            save_master_frame,
            delete_master_frame,
            auto_analyze_image,
            process_preview,
            export_processed,
            commit_processed_asset,
            generate_dbe_samples,
            batch_process_export,
            export_comparison_collage,
            export_fits,
            save_workspace_session,
            load_workspace_session,
            list_user_presets,
            save_user_preset,
            delete_user_preset,
            scan_folder_images,
            get_cache_stats,
            clear_cache,
            check_for_updates,
            install_update,
            open_external_url
        ])
        .run(tauri::generate_context!())
        .expect("无法启动 Astrolabe");
}
