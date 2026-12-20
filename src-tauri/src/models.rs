use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex},
};
use crate::wcs::WcsSolution;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CameraMetadata {
    pub(crate) make: Option<String>,
    pub(crate) model: Option<String>,
    pub(crate) lens: Option<String>,
    pub(crate) focal_length_mm: Option<f64>,
    pub(crate) focal_length_35mm: Option<f64>,
    pub(crate) aperture: Option<f64>,
    pub(crate) exposure_seconds: Option<f64>,
    pub(crate) iso: Option<u32>,
    pub(crate) fov_width_deg: Option<f64>,
    pub(crate) captured_at: Option<String>,
    pub(crate) captured_timezone: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImageAsset {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) preview_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) thumb_path: Option<String>,
    pub(crate) solver_path: String,
    pub(crate) original_path: String,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) bytes: u64,
    pub(crate) is_raw: bool,
    pub(crate) import_ms: u64,
    pub(crate) cache_hit: bool,
    #[serde(default)]
    pub(crate) cache_version: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) kind: Option<String>,
    #[serde(default)]
    pub(crate) camera: CameraMetadata,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SolveQuality {
    pub(crate) status: String,
    pub(crate) matched_stars: usize,
    pub(crate) residual_before_px: f64,
    pub(crate) residual_after_px: f64,
    pub(crate) cross_validation_px: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DetectedStar {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) intensity: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SolveAnchor {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) target_x: f64,
    pub(crate) target_y: f64,
    pub(crate) inlier: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SolveResult {
    pub(crate) wcs: WcsSolution,
    pub(crate) quality: SolveQuality,
    pub(crate) elapsed_ms: u64,
    pub(crate) engine: String,
    pub(crate) log: String,
    pub(crate) detected_stars: Vec<DetectedStar>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RuntimeStatus {
    pub(crate) ready: bool,
    pub(crate) engine_path: Option<String>,
    pub(crate) index_path: String,
    pub(crate) index_count: usize,
    pub(crate) reason: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JobEvent {
    pub(crate) job_id: String,
    pub(crate) stage: String,
    pub(crate) message: String,
    pub(crate) elapsed_ms: u64,
    pub(crate) progress: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) stars: Option<Vec<DetectedStar>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) anchors: Option<Vec<SolveAnchor>>,
}

pub(crate) struct CachedPreviewLinear {
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) pixels: Vec<[f32; 3]>,
    pub(crate) used_raw_linear: bool,
}

#[derive(Default)]
pub(crate) struct PreviewCache {
    map: HashMap<String, Arc<CachedPreviewLinear>>,
    order: VecDeque<String>,
}

impl PreviewCache {
    const MAX_ENTRIES: usize = 4;

    pub(crate) fn get(&mut self, key: &str) -> Option<Arc<CachedPreviewLinear>> {
        let val = self.map.get(key).cloned()?;
        self.order.retain(|k| k != key);
        self.order.push_back(key.to_owned());
        Some(val)
    }

    pub(crate) fn insert(&mut self, key: String, val: Arc<CachedPreviewLinear>) {
        self.order.retain(|k| k != &key);
        self.order.push_back(key.clone());
        self.map.insert(key, val);
        while self.order.len() > Self::MAX_ENTRIES {
            if let Some(oldest) = self.order.pop_front() {
                self.map.remove(&oldest);
            }
        }
    }

    pub(crate) fn retain_not_prefix(&mut self, prefix: &str) {
        self.order.retain(|k| !k.starts_with(prefix));
        self.map.retain(|k, _| !k.starts_with(prefix));
    }
}

#[derive(Default)]
pub(crate) struct Workspace {
    pub(crate) assets: Mutex<HashMap<String, ImageAsset>>,
    pub(crate) active: Arc<Mutex<HashSet<String>>>,
    pub(crate) cancelled: Arc<Mutex<HashSet<String>>>,
    pub(crate) preview_cache: Mutex<PreviewCache>,
}
