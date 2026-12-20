//! Native Rust linear f32 astro post-processing:
//! Oklab color space, APS-C 6-scale À Trous B3-spline wavelet + Luma-guided chroma filter +
//! Dual-scale Darbon fast NLM denoise, Siril-style CMOS banding reduction, 2D quadratic ABE,
//! luminance-preserving SCNR, MTF AutoStretch, Generalized Hyperbolic Stretch (GHS),
//! star defringe & star size control.
use std::{
    collections::HashSet,
    fs,
    io::BufWriter,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Instant,
};
use image::{
    codecs::{
        jpeg::JpegEncoder,
        png::{CompressionType, FilterType, PngEncoder},
    },
    ImageEncoder,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State};
use crate::{
    imaging::{
        linear_to_rgb8, linear_to_srgb, load_linear_f32, register_generated_asset, save_tiff16,
        LinearImage,
    },
    models::*,
    runtime::{lock_error, storage},
};

static PREVIEW_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DbeSample {
    pub(crate) x: f32,
    pub(crate) y: f32,
    #[serde(default = "default_dbe_radius")]
    pub(crate) radius: f32,
}

fn default_dbe_radius() -> f32 {
    0.018
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ToneCurves {
    #[serde(default = "default_curve_pts")]
    pub(crate) master: Vec<[f32; 2]>,
    #[serde(default = "default_curve_pts")]
    pub(crate) r: Vec<[f32; 2]>,
    #[serde(default = "default_curve_pts")]
    pub(crate) g: Vec<[f32; 2]>,
    #[serde(default = "default_curve_pts")]
    pub(crate) b: Vec<[f32; 2]>,
}

fn default_curve_pts() -> Vec<[f32; 2]> {
    vec![[0.0, 0.0], [1.0, 1.0]]
}

impl Default for ToneCurves {
    fn default() -> Self {
        Self {
            master: default_curve_pts(),
            r: default_curve_pts(),
            g: default_curve_pts(),
            b: default_curve_pts(),
        }
    }
}

fn default_dbe_strength() -> f32 {
    85.0
}
fn default_dbe_smoothing() -> f32 {
    35.0
}
fn default_dbe_mode() -> String {
    "subtract".into()
}
fn default_layer_view() -> String {
    "combined".into()
}
fn default_vignette_mid() -> f32 {
    50.0
}
fn default_crop_rect() -> [f32; 4] {
    [0.0, 0.0, 1.0, 1.0]
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProcessingParams {
    #[serde(default)]
    pub(crate) exposure: f32,
    #[serde(default)]
    pub(crate) contrast: f32,
    #[serde(default)]
    pub(crate) highlights: f32,
    #[serde(default)]
    pub(crate) shadows: f32,
    #[serde(default)]
    pub(crate) whites: f32,
    #[serde(default)]
    pub(crate) blacks: f32,
    #[serde(default)]
    pub(crate) mtf_shadow: f32,
    #[serde(default = "default_midtone")]
    pub(crate) mtf_midtone: f32,
    #[serde(default)]
    pub(crate) ghs_stretch: f32,
    #[serde(default = "default_ghs_local")]
    pub(crate) ghs_local: f32,
    #[serde(default = "default_ghs_sym")]
    pub(crate) ghs_symmetry: f32,
    #[serde(default)]
    pub(crate) temperature: f32,
    #[serde(default)]
    pub(crate) tint: f32,
    #[serde(default)]
    pub(crate) saturation: f32,
    #[serde(default)]
    pub(crate) vibrance: f32,
    #[serde(default)]
    pub(crate) bg_offset: [f32; 3],
    #[serde(default)]
    pub(crate) light_pollution: f32,
    #[serde(default)]
    pub(crate) banding_reduction: f32,
    #[serde(default)]
    pub(crate) scnr: f32,
    #[serde(default)]
    pub(crate) luma_denoise: f32,
    #[serde(default)]
    pub(crate) chroma_denoise: f32,
    #[serde(default)]
    pub(crate) hot_pixel_removal: f32,
    #[serde(default = "default_star_protect")]
    pub(crate) star_protect: f32,
    #[serde(default = "default_detail_preserve")]
    pub(crate) denoise_detail_preserve: f32,
    #[serde(default)]
    pub(crate) use_raw_linear: bool,
    #[serde(default)]
    pub(crate) clarity: f32,
    #[serde(default)]
    pub(crate) milky_way: f32,
    #[serde(default)]
    pub(crate) star_size: f32,
    #[serde(default)]
    pub(crate) defringe: f32,
    #[serde(default)]
    pub(crate) dbe_enabled: bool,
    #[serde(default)]
    pub(crate) dbe_samples: Vec<DbeSample>,
    #[serde(default = "default_dbe_strength")]
    pub(crate) dbe_strength: f32,
    #[serde(default = "default_dbe_smoothing")]
    pub(crate) dbe_smoothing: f32,
    #[serde(default = "default_dbe_mode")]
    pub(crate) dbe_mode: String,
    #[serde(default)]
    pub(crate) starless_stretch: f32,
    #[serde(default)]
    pub(crate) star_color_boost: f32,
    #[serde(default = "default_layer_view")]
    pub(crate) layer_view: String,
    #[serde(default)]
    pub(crate) vignette_amount: f32,
    #[serde(default = "default_vignette_mid")]
    pub(crate) vignette_midpoint: f32,
    #[serde(default)]
    pub(crate) curves: ToneCurves,
    #[serde(default)]
    pub(crate) rotate_deg: f32,
    #[serde(default = "default_crop_rect")]
    pub(crate) crop_rect: [f32; 4],
}

fn default_midtone() -> f32 {
    0.5
}
fn default_ghs_local() -> f32 {
    2.0
}
fn default_ghs_sym() -> f32 {
    15.0
}
fn default_star_protect() -> f32 {
    85.0
}
fn default_detail_preserve() -> f32 {
    20.0
}

impl Default for ProcessingParams {
    fn default() -> Self {
        Self {
            exposure: 0.0,
            contrast: 0.0,
            highlights: 0.0,
            shadows: 0.0,
            whites: 0.0,
            blacks: 0.0,
            mtf_shadow: 0.0,
            mtf_midtone: 0.5,
            ghs_stretch: 0.0,
            ghs_local: 2.0,
            ghs_symmetry: 15.0,
            temperature: 0.0,
            tint: 0.0,
            saturation: 0.0,
            vibrance: 0.0,
            bg_offset: [0.0, 0.0, 0.0],
            light_pollution: 0.0,
            banding_reduction: 0.0,
            scnr: 0.0,
            luma_denoise: 0.0,
            chroma_denoise: 0.0,
            hot_pixel_removal: 0.0,
            star_protect: 85.0,
            denoise_detail_preserve: 20.0,
            use_raw_linear: false,
            clarity: 0.0,
            milky_way: 0.0,
            star_size: 0.0,
            defringe: 0.0,
            dbe_enabled: false,
            dbe_samples: Vec::new(),
            dbe_strength: 85.0,
            dbe_smoothing: 35.0,
            dbe_mode: "subtract".into(),
            starless_stretch: 0.0,
            star_color_boost: 0.0,
            layer_view: "combined".into(),
            vignette_amount: 0.0,
            vignette_midpoint: 50.0,
            curves: ToneCurves::default(),
            rotate_deg: 0.0,
            crop_rect: [0.0, 0.0, 1.0, 1.0],
        }
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DenoiseMetrics {
    pub(crate) noise_before: f32,
    pub(crate) noise_after: f32,
    pub(crate) noise_reduction_pct: f32,
    pub(crate) chroma_reduction_pct: f32,
    pub(crate) stars_protected: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProcessPreviewResult {
    pub(crate) preview_path: String,
    pub(crate) denoised_base_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) source_preview_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) dbe_background_path: Option<String>,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) histogram: [Vec<u32>; 3],
    pub(crate) used_raw_linear: bool,
    pub(crate) elapsed_ms: u64,
    pub(crate) metrics: DenoiseMetrics,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DenoiseProgressEvent {
    job_id: String,
    stage: String,
    message: String,
    progress: u8,
    elapsed_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExportProcessedResult {
    pub(crate) path: String,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) format: String,
    pub(crate) bytes: u64,
    pub(crate) elapsed_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutoAnalysisResult {
    pub(crate) mtf_shadow: f32,
    pub(crate) mtf_midtone: f32,
    pub(crate) bg_offset: [f32; 3],
    pub(crate) sky_median: f32,
    pub(crate) sky_sigma: f32,
}

#[inline]
fn lum(p: [f32; 3]) -> f32 {
    0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
}

#[inline]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0).max(1e-6)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn rgb_to_oklab(p: [f32; 3]) -> [f32; 3] {
    let r = p[0].max(0.0);
    let g = p[1].max(0.0);
    let b = p[2].max(0.0);
    let l = (0.41222147 * r + 0.53633254 * g + 0.05144599 * b).max(0.0).cbrt();
    let m = (0.21190350 * r + 0.68069955 * g + 0.10739696 * b).max(0.0).cbrt();
    let s = (0.08830246 * r + 0.28171884 * g + 0.62997870 * b).max(0.0).cbrt();
    [
        0.21045426 * l + 0.79361779 * m - 0.00407205 * s,
        1.97799850 * l - 2.42859221 * m + 0.45059371 * s,
        0.02590404 * l + 0.78277177 * m - 0.80867577 * s,
    ]
}

#[inline]
fn oklab_to_rgb(lab: [f32; 3]) -> [f32; 3] {
    let l_ = lab[0] + 0.39633778 * lab[1] + 0.21580376 * lab[2];
    let m_ = lab[0] - 0.10556135 * lab[1] - 0.06385417 * lab[2];
    let s_ = lab[0] - 0.08948418 * lab[1] - 1.29148555 * lab[2];
    let l = l_ * l_ * l_;
    let m = m_ * m_ * m_;
    let s = s_ * s_ * s_;
    [
        (4.07674166 * l - 3.30771159 * m + 0.23096993 * s).max(0.0),
        (-1.26843800 * l + 2.60975740 * m - 0.34131940 * s).max(0.0),
        (-0.00419609 * l - 0.70341861 * m + 1.70761470 * s).max(0.0),
    ]
}

fn median_f32(vals: &mut [f32]) -> f32 {
    if vals.is_empty() {
        return 0.0;
    }
    vals.sort_by(|a, b| a.total_cmp(b));
    let n = vals.len();
    if n % 2 == 1 {
        vals[n / 2]
    } else {
        0.5 * (vals[n / 2 - 1] + vals[n / 2])
    }
}

fn solve_6x6(mut a: [[f64; 7]; 6]) -> Option<[f64; 6]> {
    for col in 0..6 {
        let mut pivot = col;
        for row in (col + 1)..6 {
            if a[row][col].abs() > a[pivot][col].abs() {
                pivot = row;
            }
        }
        a.swap(col, pivot);
        let div = a[col][col];
        if div.abs() < 1e-12 {
            return None;
        }
        for k in col..7 {
            a[col][k] /= div;
        }
        for row in 0..6 {
            if row == col {
                continue;
            }
            let factor = a[row][col];
            for k in col..7 {
                a[row][k] -= factor * a[col][k];
            }
        }
    }
    Some([a[0][6], a[1][6], a[2][6], a[3][6], a[4][6], a[5][6]])
}

/// Bi-directional hot & cold impulse noise filter in 3x3 window.
fn hot_pixel_pass(pixels: &[[f32; 3]], w: usize, h: usize, strength: f32) -> Vec<[f32; 3]> {
    if strength <= 0.5 || w < 3 || h < 3 {
        return pixels.to_vec();
    }
    let k = (strength / 100.0).clamp(0.0, 1.0);
    let mut out = pixels.to_vec();
    out.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        if y == 0 || y + 1 >= h {
            return;
        }
        for x in 1..(w - 1) {
            let center = pixels[y * w + x];
            let cl = lum(center);
            let mut n_lums = [0.0f32; 8];
            let mut n_rgb = [[0.0f32; 3]; 8];
            let mut idx = 0usize;
            for dy in -1isize..=1 {
                for dx in -1isize..=1 {
                    if dy == 0 && dx == 0 {
                        continue;
                    }
                    let p = pixels[((y as isize + dy) as usize) * w + (x as isize + dx) as usize];
                    n_rgb[idx] = p;
                    n_lums[idx] = lum(p);
                    idx += 1;
                }
            }
            n_lums.sort_by(|a, b| a.total_cmp(b));
            let med_l = 0.5 * (n_lums[3] + n_lums[4]);
            let brightest = n_lums[7];
            let second_brightest = n_lums[6];
            let second_darkest = n_lums[1];
            let prom = cl - med_l;
            let is_hot = prom > 0.035
                && cl > brightest * 1.65
                && (second_brightest - med_l) < prom * 0.28;
            let is_cold = cl + 0.025 < med_l && (cl * 1.45 < second_darkest || med_l - cl > 0.045);
            if is_hot || is_cold {
                let mut r_arr: [f32; 8] = std::array::from_fn(|i| n_rgb[i][0]);
                let mut g_arr: [f32; 8] = std::array::from_fn(|i| n_rgb[i][1]);
                let mut b_arr: [f32; 8] = std::array::from_fn(|i| n_rgb[i][2]);
                r_arr.sort_by(|a, b| a.total_cmp(b));
                g_arr.sort_by(|a, b| a.total_cmp(b));
                b_arr.sort_by(|a, b| a.total_cmp(b));
                let med_rgb = [
                    0.5 * (r_arr[3] + r_arr[4]),
                    0.5 * (g_arr[3] + g_arr[4]),
                    0.5 * (b_arr[3] + b_arr[4]),
                ];
                row[x] = [
                    center[0] * (1.0 - k) + med_rgb[0] * k,
                    center[1] * (1.0 - k) + med_rgb[1] * k,
                    center[2] * (1.0 - k) + med_rgb[2] * k,
                ];
            }
        }
    });
    out
}

/// Siril-inspired horizontal CMOS banding reduction using local 15-row median reference so large gradients stay untouched.
fn reduce_banding(
    pixels: &mut [[f32; 3]],
    w: usize,
    h: usize,
    sky_fraction: f64,
    strength: f32,
) {
    if strength <= 0.5 || w < 8 || h < 8 {
        return;
    }
    let k = (strength / 100.0).clamp(0.0, 1.0);
    let sky_h = (((h as f64) * sky_fraction.clamp(0.3, 1.0)).round() as usize)
        .min(h)
        .max(8);
    let step_x = (w / 96).max(1);

    let row_meds: Vec<[f32; 3]> = (0..sky_h)
        .into_par_iter()
        .map(|y| {
            let mut ch = [Vec::new(), Vec::new(), Vec::new()];
            let row = &pixels[y * w..(y + 1) * w];
            for x in (0..w).step_by(step_x) {
                ch[0].push(row[x][0]);
                ch[1].push(row[x][1]);
                ch[2].push(row[x][2]);
            }
            [
                median_f32(&mut ch[0]),
                median_f32(&mut ch[1]),
                median_f32(&mut ch[2]),
            ]
        })
        .collect();

    let deltas: Vec<[f32; 3]> = (0..sky_h)
        .into_par_iter()
        .map(|y| {
            let y0 = y.saturating_sub(7);
            let y1 = (y + 7).min(sky_h - 1);
            let mut win = [Vec::with_capacity(16), Vec::with_capacity(16), Vec::with_capacity(16)];
            for yy in y0..=y1 {
                for c in 0..3 {
                    win[c].push(row_meds[yy][c]);
                }
            }
            let iq_mean = |v: &mut Vec<f32>| -> f32 {
                v.sort_by(|a, b| a.total_cmp(b));
                let n = v.len();
                let lo = n / 4;
                let hi = (n - lo).max(lo + 1);
                v[lo..hi].iter().sum::<f32>() / (hi - lo) as f32
            };
            [
                (row_meds[y][0] - iq_mean(&mut win[0])) * k,
                (row_meds[y][1] - iq_mean(&mut win[1])) * k,
                (row_meds[y][2] - iq_mean(&mut win[2])) * k,
            ]
        })
        .collect();

    let sky_f = sky_fraction.clamp(0.3, 1.0) as f32;
    pixels.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        if y >= sky_h {
            return;
        }
        let fy = y as f32 / h as f32;
        let sky_mask = 1.0 - smoothstep(sky_f - 0.02, sky_f + 0.055, fy);
        let d = deltas[y];
        for p in row.iter_mut() {
            p[0] = (p[0] - d[0] * sky_mask).max(0.0);
            p[1] = (p[1] - d[1] * sky_mask).max(0.0);
            p[2] = (p[2] - d[2] * sky_mask).max(0.0);
        }
    });
}

/// 2D quadratic Automatic Background Extraction over the sky region.
fn remove_light_pollution(
    pixels: &mut [[f32; 3]],
    w: usize,
    h: usize,
    sky_fraction: f64,
    strength: f32,
) {
    if strength <= 0.5 || w < 16 || h < 16 {
        return;
    }
    let k = (strength / 100.0).clamp(0.0, 1.0);
    let sky_h = (((h as f64) * sky_fraction.clamp(0.3, 1.0)).round() as usize)
        .min(h)
        .max(16);

    let gx = 12usize;
    let gy = 9usize;
    let cell_w = (w / gx).max(1);
    let cell_h = (sky_h / gy).max(1);

    struct SampleCell {
        nx: f64,
        ny: f64,
        bg: [f64; 3],
    }

    let mut cells = Vec::with_capacity(gx * gy);
    for cy in 0..gy {
        let y0 = cy * cell_h;
        let y1 = if cy + 1 == gy { sky_h } else { ((cy + 1) * cell_h).min(sky_h) };
        for cx in 0..gx {
            let x0 = cx * cell_w;
            let x1 = if cx + 1 == gx { w } else { ((cx + 1) * cell_w).min(w) };
            let step_y = ((y1 - y0) / 10).max(1);
            let step_x = ((x1 - x0) / 10).max(1);
            let mut ch = [Vec::new(), Vec::new(), Vec::new()];
            for y in (y0..y1).step_by(step_y) {
                for x in (x0..x1).step_by(step_x) {
                    let p = pixels[y * w + x];
                    ch[0].push(p[0]);
                    ch[1].push(p[1]);
                    ch[2].push(p[2]);
                }
            }
            if ch[0].len() < 4 {
                continue;
            }
            let mut bg = [0.0f64; 3];
            for c in 0..3 {
                ch[c].sort_by(|a, b| a.total_cmp(b));
                let idx = (ch[c].len() / 4).min(ch[c].len() - 1);
                bg[c] = ch[c][idx] as f64;
            }
            let nx = ((x0 + x1) as f64 * 0.5 / w as f64) * 2.0 - 1.0;
            let ny = ((y0 + y1) as f64 * 0.5 / h as f64) * 2.0 - 1.0;
            cells.push(SampleCell { nx, ny, bg });
        }
    }
    if cells.len() < 9 {
        return;
    }

    let mut coeffs = [[0.0f64; 6]; 3];
    for c in 0..3 {
        let mut weights = vec![1.0f64; cells.len()];
        let mut fitted = [0.0f64; 6];
        for iter in 0..2 {
            let mut m = [[0.0f64; 7]; 6];
            for (idx, cell) in cells.iter().enumerate() {
                let w_val = weights[idx];
                let basis = [
                    1.0,
                    cell.nx,
                    cell.ny,
                    cell.nx * cell.nx,
                    cell.nx * cell.ny,
                    cell.ny * cell.ny,
                ];
                for i in 0..6 {
                    for j in 0..6 {
                        m[i][j] += w_val * basis[i] * basis[j];
                    }
                    m[i][6] += w_val * basis[i] * cell.bg[c];
                }
            }
            for i in 0..6 {
                m[i][i] += 1e-6;
            }
            if let Some(sol) = solve_6x6(m) {
                fitted = sol;
                if iter == 0 {
                    let mut res: Vec<f64> = cells
                        .iter()
                        .map(|cell| {
                            let pred = sol[0]
                                + sol[1] * cell.nx
                                + sol[2] * cell.ny
                                + sol[3] * cell.nx * cell.nx
                                + sol[4] * cell.nx * cell.ny
                                + sol[5] * cell.ny * cell.ny;
                            (cell.bg[c] - pred).abs()
                        })
                        .collect();
                    res.sort_by(|a, b| a.total_cmp(b));
                    let mad = res[res.len() / 2].max(1e-5);
                    for (idx, cell) in cells.iter().enumerate() {
                        let pred = sol[0]
                            + sol[1] * cell.nx
                            + sol[2] * cell.ny
                            + sol[3] * cell.nx * cell.nx
                            + sol[4] * cell.nx * cell.ny
                            + sol[5] * cell.ny * cell.ny;
                        let r = cell.bg[c] - pred;
                        weights[idx] = if r > 2.0 * mad { 0.1 } else { 1.0 };
                    }
                }
            }
        }
        coeffs[c] = fitted;
    }

    let mut mins = [f64::INFINITY; 3];
    for cell in &cells {
        for c in 0..3 {
            let v = coeffs[c][0]
                + coeffs[c][1] * cell.nx
                + coeffs[c][2] * cell.ny
                + coeffs[c][3] * cell.nx * cell.nx
                + coeffs[c][4] * cell.nx * cell.ny
                + coeffs[c][5] * cell.ny * cell.ny;
            mins[c] = mins[c].min(v.max(0.0));
        }
    }
    let neutral_pedestal = ((mins[0] + mins[1] + mins[2]) / 3.0 * 0.65).clamp(0.004, 0.04);
    let target = [
        neutral_pedestal * 0.94,
        neutral_pedestal,
        neutral_pedestal * 1.08,
    ];

    let sky_f = sky_fraction.clamp(0.3, 1.0) as f32;
    pixels.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        let fy = y as f32 / h as f32;
        let sky_mask = 1.0 - smoothstep(sky_f - 0.02, sky_f + 0.055, fy);
        if sky_mask <= 0.001 {
            return;
        }
        let ny = (y as f64 / h as f64) * 2.0 - 1.0;
        let ny2 = ny * ny;
        for x in 0..w {
            let nx = (x as f64 / w as f64) * 2.0 - 1.0;
            let nx2 = nx * nx;
            let nxy = nx * ny;
            for c in 0..3 {
                let model = coeffs[c][0]
                    + coeffs[c][1] * nx
                    + coeffs[c][2] * ny
                    + coeffs[c][3] * nx2
                    + coeffs[c][4] * nxy
                    + coeffs[c][5] * ny2;
                let sub = (model - target[c]).max(0.0) as f32;
                row[x][c] = (row[x][c] - sub * k * sky_mask).max(0.0);
            }
        }
    });
}

/// Separable À Trous B3-spline [1, 4, 6, 4, 1]/16 smoothing at dyadic stride `step`.
fn b3_spline_smooth(src: &[[f32; 3]], w: usize, h: usize, step: isize) -> Vec<[f32; 3]> {
    let weights = [1.0f32 / 16.0, 4.0 / 16.0, 6.0 / 16.0, 4.0 / 16.0, 1.0 / 16.0];
    let mut tmp = vec![[0.0f32; 3]; w * h];
    tmp.par_chunks_mut(w).enumerate().for_each(|(y, row_out)| {
        let row_in = &src[y * w..(y + 1) * w];
        for x in 0..w {
            let mut acc = [0.0f32; 3];
            for (ki, &kw) in weights.iter().enumerate() {
                let dx = (ki as isize - 2) * step;
                let sx = (x as isize + dx).clamp(0, w as isize - 1) as usize;
                let p = row_in[sx];
                acc[0] += p[0] * kw;
                acc[1] += p[1] * kw;
                acc[2] += p[2] * kw;
            }
            row_out[x] = acc;
        }
    });

    let mut out = vec![[0.0f32; 3]; w * h];
    out.par_chunks_mut(w).enumerate().for_each(|(y, row_out)| {
        for x in 0..w {
            let mut acc = [0.0f32; 3];
            for (ki, &kw) in weights.iter().enumerate() {
                let dy = (ki as isize - 2) * step;
                let sy = (y as isize + dy).clamp(0, h as isize - 1) as usize;
                let p = tmp[sy * w + x];
                acc[0] += p[0] * kw;
                acc[1] += p[1] * kw;
                acc[2] += p[2] * kw;
            }
            row_out[x] = acc;
        }
    });
    out
}

/// Scalar À Trous B3-spline [1, 4, 6, 4, 1]/16 smoothing at dyadic stride `step`.
fn b3_spline_smooth_scalar(src: &[f32], w: usize, h: usize, step: isize) -> Vec<f32> {
    let weights = [1.0f32 / 16.0, 4.0 / 16.0, 6.0 / 16.0, 4.0 / 16.0, 1.0 / 16.0];
    let mut tmp = vec![0.0f32; w * h];
    tmp.par_chunks_mut(w).enumerate().for_each(|(y, row_out)| {
        let row_in = &src[y * w..(y + 1) * w];
        for x in 0..w {
            let mut acc = 0.0f32;
            for (ki, &kw) in weights.iter().enumerate() {
                let dx = (ki as isize - 2) * step;
                let sx = (x as isize + dx).clamp(0, w as isize - 1) as usize;
                acc += row_in[sx] * kw;
            }
            row_out[x] = acc;
        }
    });

    let mut out = vec![0.0f32; w * h];
    out.par_chunks_mut(w).enumerate().for_each(|(y, row_out)| {
        for x in 0..w {
            let mut acc = 0.0f32;
            for (ki, &kw) in weights.iter().enumerate() {
                let dy = (ki as isize - 2) * step;
                let sy = (y as isize + dy).clamp(0, h as isize - 1) as usize;
                acc += tmp[sy * w + x] * kw;
            }
            row_out[x] = acc;
        }
    });
    out
}

/// Separable O(W*H) sliding box average in f64 precision to avoid integral-image cancellation.
fn box_blur_f32(src: &[f32], w: usize, h: usize, radius: usize) -> Vec<f32> {
    if radius == 0 || w == 0 || h == 0 {
        return src.to_vec();
    }
    let mut tmp = vec![0.0f32; w * h];
    let r = radius as isize;
    let wm1 = w as isize - 1;
    let hm1 = h as isize - 1;

    tmp.par_chunks_mut(w).enumerate().for_each(|(y, row_out)| {
        let row_in = &src[y * w..(y + 1) * w];
        let mut acc = 0.0f64;
        for dx in -r..=r {
            acc += f64::from(row_in[dx.clamp(0, wm1) as usize]);
        }
        let inv = 1.0 / (2 * radius + 1) as f64;
        row_out[0] = (acc * inv) as f32;
        for x in 1..w {
            let rem = (x as isize - 1 - r).clamp(0, wm1) as usize;
            let add = (x as isize + r).clamp(0, wm1) as usize;
            acc += f64::from(row_in[add]) - f64::from(row_in[rem]);
            row_out[x] = (acc * inv) as f32;
        }
    });

    let mut out = vec![0.0f32; w * h];
    // Transpose-free column sliding sum in parallel column strips or row-wise prefix
    let mut col_prefix = vec![0.0f64; w * (h + 1)];
    for y in 0..h {
        let (head, tail) = col_prefix.split_at_mut((y + 1) * w);
        let prev = &head[y * w..];
        let src_row = &tmp[y * w..(y + 1) * w];
        let next = &mut tail[..w];
        for x in 0..w {
            next[x] = prev[x] + f64::from(src_row[x]);
        }
    }
    out.par_chunks_mut(w).enumerate().for_each(|(y, row_out)| {
        let y0 = (y as isize - r).max(0) as usize;
        let y1 = (y as isize + r + 1).min(h as isize) as usize;
        let inv = 1.0 / (y1 - y0) as f64;
        let top = &col_prefix[y0 * w..(y0 + 1) * w];
        let bot = &col_prefix[y1 * w..(y1 + 1) * w];
        for x in 0..w {
            let clamped = (bot[x] - top[x]) * inv;
            row_out[x] = clamped as f32;
        }
    });
    let _ = hm1;
    out
}

/// Edge-preserving Guided Filter using clean lightness `I` to smooth chroma `p` across wide blotch radii.
fn guided_chroma_pass(
    lab: &mut [[f32; 3]],
    star_mask: &[f32],
    w: usize,
    h: usize,
    c_k: f32,
    protect_k: f32,
) {
    if c_k <= 0.10 || w < 8 || h < 8 {
        return;
    }
    let radius = 5 + (9.0 * c_k).round() as usize;
    let eps = 0.00055f32;
    let n = w * h;

    let guide: Vec<f32> = lab.par_iter().map(|p| p[0]).collect();
    let ii_vec: Vec<f32> = guide.par_iter().map(|&v| v * v).collect();
    let mean_i = box_blur_f32(&guide, w, h, radius);
    let mean_ii = box_blur_f32(&ii_vec, w, h, radius);
    let var_i: Vec<f32> = mean_ii
        .par_iter()
        .zip(mean_i.par_iter())
        .map(|(&mii, &mi)| (mii - mi * mi).max(0.0))
        .collect();

    for c in 1..=2 {
        let p_vec: Vec<f32> = lab.par_iter().map(|px| px[c]).collect();
        let ip_vec: Vec<f32> = guide
            .par_iter()
            .zip(p_vec.par_iter())
            .map(|(&g, &p)| g * p)
            .collect();
        let mean_p = box_blur_f32(&p_vec, w, h, radius);
        let mean_ip = box_blur_f32(&ip_vec, w, h, radius);

        let mut alpha = vec![0.0f32; n];
        let mut beta = vec![0.0f32; n];
        alpha
            .par_iter_mut()
            .zip(beta.par_iter_mut())
            .enumerate()
            .for_each(|(i, (a_out, b_out))| {
                let cov = mean_ip[i] - mean_i[i] * mean_p[i];
                let a = cov / (var_i[i] + eps);
                *a_out = a;
                *b_out = mean_p[i] - a * mean_i[i];
            });

        let mean_a = box_blur_f32(&alpha, w, h, radius);
        let mean_b = box_blur_f32(&beta, w, h, radius);

        lab.par_iter_mut().enumerate().for_each(|(i, px)| {
            let protect = (star_mask[i] * protect_k).clamp(0.0, 0.96);
            let blend = (c_k * 0.72 * (1.0 - 0.55 * protect)).clamp(0.0, 0.80);
            let q = mean_a[i] * guide[i] + mean_b[i];
            px[c] = px[c] * (1.0 - blend) + q * blend;
        });
    }
}

/// Estimate per-channel MAD noise sigma from `(cur - next)` over non-star background pixels.
fn estimate_unprotected_diff_sigma(
    cur: &[[f32; 3]],
    next: &[[f32; 3]],
    star_mask: &[f32],
    step: usize,
) -> [f32; 3] {
    let stride = step.max(1);
    let mut ch = [Vec::new(), Vec::new(), Vec::new()];
    for i in (0..cur.len()).step_by(stride) {
        if star_mask[i] < 0.05 {
            ch[0].push((cur[i][0] - next[i][0]).abs());
            ch[1].push((cur[i][1] - next[i][1]).abs());
            ch[2].push((cur[i][2] - next[i][2]).abs());
        }
    }
    if ch[0].len() < 16 {
        for i in (0..cur.len()).step_by(stride) {
            ch[0].push((cur[i][0] - next[i][0]).abs());
            ch[1].push((cur[i][1] - next[i][1]).abs());
            ch[2].push((cur[i][2] - next[i][2]).abs());
        }
    }
    [
        (1.4826 * median_f32(&mut ch[0])).max(1e-5),
        (1.4826 * median_f32(&mut ch[1])).max(1e-5),
        (1.4826 * median_f32(&mut ch[2])).max(1e-5),
    ]
}

#[inline]
fn soft_firm_shrink(w: f32, lambda: f32) -> f32 {
    if lambda <= 1e-7 {
        return w;
    }
    let aw = w.abs();
    if aw <= lambda {
        0.0
    } else {
        let soft = w.signum() * (aw - lambda);
        let r = lambda / aw;
        let garrote = w * (1.0 - r * r);
        0.82 * soft + 0.18 * garrote
    }
}

struct AstroMasks {
    star_mask: Vec<f32>,
    edge_mask: Vec<f32>,
    stars_protected: u32,
    sigma_bg: f32,
}

/// Separable [1, 2, 1]/4 Gaussian blur to suppress single-pixel shot noise before star detection.
fn compute_astro_protection_masks(lab: &[[f32; 3]], w: usize, h: usize) -> AstroMasks {
    if w < 3 || h < 3 {
        return AstroMasks {
            star_mask: vec![0.0; w * h],
            edge_mask: vec![0.0; w * h],
            stars_protected: 0,
            sigma_bg: 0.005,
        };
    }
    let l_orig: Vec<f32> = lab.par_iter().map(|p| p[0]).collect();
    let mut tmp = vec![0.0f32; w * h];
    tmp.par_chunks_mut(w).enumerate().for_each(|(y, row_out)| {
        let row_in = &l_orig[y * w..(y + 1) * w];
        for x in 0..w {
            let xm = x.saturating_sub(1);
            let xp = (x + 1).min(w - 1);
            row_out[x] = 0.25 * row_in[xm] + 0.50 * row_in[x] + 0.25 * row_in[xp];
        }
    });
    let mut l_smooth = vec![0.0f32; w * h];
    l_smooth.par_chunks_mut(w).enumerate().for_each(|(y, row_out)| {
        let ym = y.saturating_sub(1);
        let yp = (y + 1).min(h - 1);
        for x in 0..w {
            row_out[x] = 0.25 * tmp[ym * w + x] + 0.50 * tmp[y * w + x] + 0.25 * tmp[yp * w + x];
        }
    });

    let bg_s1 = b3_spline_smooth_scalar(&l_smooth, w, h, 4);
    let bg_l = b3_spline_smooth_scalar(&bg_s1, w, h, 8);

    // Robust background sigma from absolute prominence below 90th percentile
    let stride = ((w * h) / 40_000).max(1);
    let mut abs_diffs: Vec<f32> = (0..(w * h))
        .step_by(stride)
        .map(|i| (l_smooth[i] - bg_l[i]).abs())
        .collect();
    abs_diffs.sort_by(|a, b| a.total_cmp(b));
    let p90_idx = ((abs_diffs.len() * 9) / 10).max(1).min(abs_diffs.len());
    let bg_med = median_f32(&mut abs_diffs[..p90_idx]);
    let sigma_bg = (1.4826 * bg_med).max(0.0025);

    let th0 = (3.0 * sigma_bg).max(0.011);
    let th1 = (6.8 * sigma_bg).max(0.036);
    let faint_th = (2.4 * sigma_bg).max(0.0085);
    let mut raw_star = vec![0.0f32; w * h];
    raw_star.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        let ym = y.saturating_sub(1);
        let yp = (y + 1).min(h - 1);
        for x in 0..w {
            let i = y * w + x;
            let prom = l_smooth[i] - bg_l[i];
            let m1 = smoothstep(th0, th1, prom);
            let m2 = smoothstep(0.085, 0.21, prom);
            let mut m = m1.max(m2);
            if m < 0.65 && prom > faint_th && y > 0 && y + 1 < h && x > 0 && x + 1 < w {
                let c = l_orig[i];
                let mut higher_cnt = 0u8;
                for ny in ym..=yp {
                    for nx in (x - 1)..=(x + 1) {
                        if ny == y && nx == x {
                            continue;
                        }
                        if c > l_orig[ny * w + nx] + 1.5 * sigma_bg {
                            higher_cnt += 1;
                        }
                    }
                }
                if higher_cnt >= 6 {
                    m = m.max(0.72 * smoothstep(faint_th * 0.8, faint_th * 2.2, prom));
                }
            }
            row[x] = m;
        }
    });

    // Soft 3x3 dilation so star cores & immediate diffraction skirts are cleanly protected
    let mut star_mask = vec![0.0f32; w * h];
    star_mask.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        let y0 = y.saturating_sub(1);
        let y1 = (y + 1).min(h - 1);
        for x in 0..w {
            let x0 = x.saturating_sub(1);
            let x1 = (x + 1).min(w - 1);
            let mut mx = 0.0f32;
            for ny in y0..=y1 {
                for nx in x0..=x1 {
                    mx = mx.max(raw_star[ny * w + nx]);
                }
            }
            let center = raw_star[y * w + x];
            row[x] = center.max(0.75 * mx);
        }
    });

    // Count distinct star local peaks protected by the mask
    let stars_protected: u32 = (1..(h - 1))
        .into_par_iter()
        .map(|y| {
            let mut count = 0u32;
            for x in 1..(w - 1) {
                let idx = y * w + x;
                if raw_star[idx] <= 0.42 {
                    continue;
                }
                let v = l_smooth[idx];
                if v >= l_smooth[(y - 1) * w + x - 1]
                    && v >= l_smooth[(y - 1) * w + x]
                    && v >= l_smooth[(y - 1) * w + x + 1]
                    && v >= l_smooth[y * w + x - 1]
                    && v >= l_smooth[y * w + x + 1]
                    && v >= l_smooth[(y + 1) * w + x - 1]
                    && v >= l_smooth[(y + 1) * w + x]
                    && v >= l_smooth[(y + 1) * w + x + 1]
                {
                    count += 1;
                }
            }
            count
        })
        .sum();

    // Sobel edge mask on scale-4 background `bg_s1` to protect horizon trees/mountains/nebula ridges
    let e0 = (3.5 * sigma_bg).max(0.016);
    let e1 = (9.0 * sigma_bg).max(0.048);
    let mut edge_mask = vec![0.0f32; w * h];
    edge_mask.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        let ym = y.saturating_sub(1);
        let yp = (y + 1).min(h - 1);
        for x in 0..w {
            let xm = x.saturating_sub(1);
            let xp = (x + 1).min(w - 1);
            let a00 = bg_s1[ym * w + xm];
            let a01 = bg_s1[ym * w + x];
            let a02 = bg_s1[ym * w + xp];
            let a10 = bg_s1[y * w + xm];
            let a12 = bg_s1[y * w + xp];
            let a20 = bg_s1[yp * w + xm];
            let a21 = bg_s1[yp * w + x];
            let a22 = bg_s1[yp * w + xp];
            let gx = (a02 + 2.0 * a12 + a22) - (a00 + 2.0 * a10 + a20);
            let gy = (a20 + 2.0 * a21 + a22) - (a00 + 2.0 * a01 + a02);
            let g = (gx * gx + gy * gy).sqrt() * 0.25;
            row[x] = smoothstep(e0, e1, g);
        }
    });

    AstroMasks {
        star_mask,
        edge_mask,
        stars_protected,
        sigma_bg,
    }
}

/// Measure true flat-sky multi-scale noise `(luma_noise, chroma_noise)` using the same protection masks.
fn measure_sky_noise(
    lab: &[[f32; 3]],
    star_mask: &[f32],
    edge_mask: &[f32],
    w: usize,
    h: usize,
    sky_fraction: f64,
) -> (f32, f32) {
    if w < 16 || h < 16 {
        return (0.0, 0.0);
    }
    let sky_h = (((h as f64) * sky_fraction.clamp(0.3, 1.0)).round() as usize)
        .min(h)
        .max(12);
    let step_y = ((sky_h - 8) / 140).max(1);
    let step_x = ((w - 16) / 180).max(1);

    let mut ld1 = Vec::new();
    let mut ld4 = Vec::new();
    let mut ld8 = Vec::new();
    let mut cd4 = Vec::new();
    let mut cd8 = Vec::new();

    for y in (4..(sky_h - 4)).step_by(step_y) {
        for x in (4..(w - 12)).step_by(step_x) {
            let idx = y * w + x;
            if star_mask[idx] >= 0.05 || edge_mask[idx] >= 0.15 {
                continue;
            }
            let p0 = lab[idx];
            if star_mask[idx + 1] < 0.05 {
                ld1.push((p0[0] - lab[idx + 1][0]).abs());
            }
            if star_mask[idx + 4] < 0.05 {
                let p4 = lab[idx + 4];
                ld4.push((p0[0] - p4[0]).abs());
                let da = p0[1] - p4[1];
                let db = p0[2] - p4[2];
                cd4.push((da * da + db * db).sqrt());
            }
            if star_mask[idx + 8] < 0.05 {
                let p8 = lab[idx + 8];
                ld8.push((p0[0] - p8[0]).abs());
                let da = p0[1] - p8[1];
                let db = p0[2] - p8[2];
                cd8.push((da * da + db * db).sqrt());
            }
        }
    }

    let inv_s2 = std::f32::consts::FRAC_1_SQRT_2;
    let s1 = 1.4826 * median_f32(&mut ld1) * inv_s2;
    let s4 = 1.4826 * median_f32(&mut ld4) * inv_s2;
    let s8 = 1.4826 * median_f32(&mut ld8) * inv_s2;
    let l_noise = 0.40 * s1 + 0.35 * s4 + 0.25 * s8;

    let c4 = 1.4826 * median_f32(&mut cd4) * inv_s2;
    let c8 = 1.4826 * median_f32(&mut cd8) * inv_s2;
    let c_noise = 0.50 * c4 + 0.50 * c8;
    (l_noise, c_noise)
}

/// Core Darbon symmetric 3x3-patch NLM solver over pre-computed Oklab buffer.
fn run_darbon_nlm(
    src_l: &[f32],
    src_a: Option<&[f32]>,
    src_b: Option<&[f32]>,
    w: usize,
    h: usize,
    radius: isize,
    h_param: f32,
    w_center: f32,
) -> (Vec<f32>, Vec<f32>, Vec<f32>) {
    let n = w * h;
    let inv_h2 = 1.0 / (9.0 * h_param * h_param).max(1e-9);
    let want_chroma = src_a.is_some() && src_b.is_some();

    let mut acc_l: Vec<f32> = src_l.par_iter().map(|&v| v * w_center).collect();
    let mut acc_a: Vec<f32> = if let Some(sa) = src_a {
        sa.par_iter().map(|&v| v * w_center).collect()
    } else {
        Vec::new()
    };
    let mut acc_b: Vec<f32> = if let Some(sb) = src_b {
        sb.par_iter().map(|&v| v * w_center).collect()
    } else {
        Vec::new()
    };
    let mut wsum = vec![w_center; n];

    let mut sq = vec![0.0f32; n];
    let mut h_box = vec![0.0f32; n];
    let mut dist_box = vec![0.0f32; n];

    // Half-disk of shifts: (+s) and (-s) reuse the exact same 3x3 patch distance map!
    let mut shifts = Vec::new();
    for sy in 0..=radius {
        let start_x = if sy == 0 { 1 } else { -radius };
        for sx in start_x..=radius {
            if sy * sy + sx * sx <= radius * radius {
                shifts.push((sy, sx));
            }
        }
    }

    let wi = w as isize;
    let hi = h as isize;
    for &(sy, sx) in &shifts {
        // 1. Squared difference image for +shift
        sq.par_chunks_mut(w).enumerate().for_each(|(y, row_out)| {
            let qy = (y as isize + sy).clamp(0, hi - 1) as usize;
            let row_a = &src_l[y * w..(y + 1) * w];
            let row_b = &src_l[qy * w..(qy + 1) * w];
            for x in 0..w {
                let qx = (x as isize + sx).clamp(0, wi - 1) as usize;
                let d = row_a[x] - row_b[qx];
                row_out[x] = d * d;
            }
        });

        // 2. Separable 3x3 box sum of sq -> h_box -> dist_box
        h_box.par_chunks_mut(w).enumerate().for_each(|(y, row_out)| {
            let r_in = &sq[y * w..(y + 1) * w];
            if w < 3 {
                row_out.copy_from_slice(r_in);
                return;
            }
            row_out[0] = r_in[0] + r_in[0] + r_in[1];
            for x in 1..(w - 1) {
                row_out[x] = r_in[x - 1] + r_in[x] + r_in[x + 1];
            }
            row_out[w - 1] = r_in[w - 2] + r_in[w - 1] + r_in[w - 1];
        });
        dist_box.par_chunks_mut(w).enumerate().for_each(|(y, row_out)| {
            let ym = y.saturating_sub(1) * w;
            let y0 = y * w;
            let yp = (y + 1).min(h - 1) * w;
            for x in 0..w {
                row_out[x] = h_box[ym + x] + h_box[y0 + x] + h_box[yp + x];
            }
        });

        // 3. Accumulate both +shift and -shift safely in parallel per row
        if want_chroma {
            let sa = src_a.unwrap();
            let sb = src_b.unwrap();
            acc_l
                .par_chunks_mut(w)
                .zip(acc_a.par_chunks_mut(w))
                .zip(acc_b.par_chunks_mut(w))
                .zip(wsum.par_chunks_mut(w))
                .enumerate()
                .for_each(|(y, (((al_row, aa_row), ab_row), ws_row))| {
                    let qy_pos = (y as isize + sy).clamp(0, hi - 1) as usize;
                    let qy_neg = (y as isize - sy).clamp(0, hi - 1) as usize;
                    let d_pos_row = &dist_box[y * w..(y + 1) * w];
                    let d_neg_row = &dist_box[qy_neg * w..(qy_neg + 1) * w];
                    for x in 0..w {
                        let qx_pos = (x as isize + sx).clamp(0, wi - 1) as usize;
                        let qx_neg = (x as isize - sx).clamp(0, wi - 1) as usize;

                        let w_pos = (-d_pos_row[x] * inv_h2).exp();
                        let pos_idx = qy_pos * w + qx_pos;
                        al_row[x] += src_l[pos_idx] * w_pos;
                        aa_row[x] += sa[pos_idx] * w_pos;
                        ab_row[x] += sb[pos_idx] * w_pos;

                        let w_neg = (-d_neg_row[qx_neg] * inv_h2).exp();
                        let neg_idx = qy_neg * w + qx_neg;
                        al_row[x] += src_l[neg_idx] * w_neg;
                        aa_row[x] += sa[neg_idx] * w_neg;
                        ab_row[x] += sb[neg_idx] * w_neg;

                        ws_row[x] += w_pos + w_neg;
                    }
                });
        } else {
            acc_l
                .par_chunks_mut(w)
                .zip(wsum.par_chunks_mut(w))
                .enumerate()
                .for_each(|(y, (al_row, ws_row))| {
                    let qy_pos = (y as isize + sy).clamp(0, hi - 1) as usize;
                    let qy_neg = (y as isize - sy).clamp(0, hi - 1) as usize;
                    let d_pos_row = &dist_box[y * w..(y + 1) * w];
                    let d_neg_row = &dist_box[qy_neg * w..(qy_neg + 1) * w];
                    for x in 0..w {
                        let qx_pos = (x as isize + sx).clamp(0, wi - 1) as usize;
                        let qx_neg = (x as isize - sx).clamp(0, wi - 1) as usize;

                        let w_pos = (-d_pos_row[x] * inv_h2).exp();
                        al_row[x] += src_l[qy_pos * w + qx_pos] * w_pos;

                        let w_neg = (-d_neg_row[qx_neg] * inv_h2).exp();
                        al_row[x] += src_l[qy_neg * w + qx_neg] * w_neg;

                        ws_row[x] += w_pos + w_neg;
                    }
                });
        }
    }

    acc_l
        .par_iter_mut()
        .zip(wsum.par_iter())
        .for_each(|(v, &ws)| {
            if ws > 0.0 {
                *v /= ws;
            }
        });
    if want_chroma {
        acc_a
            .par_iter_mut()
            .zip(wsum.par_iter())
            .for_each(|(v, &ws)| {
                if ws > 0.0 {
                    *v /= ws;
                }
            });
        acc_b
            .par_iter_mut()
            .zip(wsum.par_iter())
            .for_each(|(v, &ws)| {
                if ws > 0.0 {
                    *v /= ws;
                }
            });
    }
    (acc_l, acc_a, acc_b)
}

/// Dual-scale Darbon fast NLM on Oklab lightness (fine R=4 + coarse 2x downsampled R=5) & chroma stabilization.
fn fast_nlm_oklab(
    lab: &mut [[f32; 3]],
    star_mask: &[f32],
    edge_mask: &[f32],
    w: usize,
    h: usize,
    luma_k: f32,
    chroma_k: f32,
    protect_k: f32,
    detail_k: f32,
    sigma_l_s0: f32,
    sigma_l_s1: f32,
) {
    if luma_k <= 0.06 || w < 9 || h < 9 {
        return;
    }
    let src_l: Vec<f32> = lab.par_iter().map(|p| p[0]).collect();
    let src_a: Option<Vec<f32>> = (chroma_k > 0.15).then(|| lab.par_iter().map(|p| p[1]).collect());
    let src_b: Option<Vec<f32>> = (chroma_k > 0.15).then(|| lab.par_iter().map(|p| p[2]).collect());

    let h_fine = (0.85 + 2.4 * luma_k) * sigma_l_s0.max(0.0045) * (1.0 - 0.30 * detail_k);
    let w_center = (0.45 + 0.35 * detail_k).clamp(0.30, 0.85);
    let (fine_l, fine_a, fine_b) = run_darbon_nlm(
        &src_l,
        src_a.as_deref(),
        src_b.as_deref(),
        w,
        h,
        4,
        h_fine,
        w_center,
    );

    lab.par_iter_mut().enumerate().for_each(|(i, px)| {
        let protect = (star_mask[i] * protect_k).clamp(0.0, 0.98);
        let edge_keep = 1.0 - 0.65 * edge_mask[i] * (0.4 + 0.6 * detail_k);
        let shadow_boost = 1.0 + 0.25 * (1.0 - smoothstep(0.18, 0.52, src_l[i]));
        let blend_l = (luma_k * 0.88 * shadow_boost * edge_keep * (1.0 - protect)).clamp(0.0, 0.95);
        px[0] = (src_l[i] * (1.0 - blend_l) + fine_l[i] * blend_l).max(0.0);
        if !fine_a.is_empty() {
            let blend_c = (chroma_k * 0.45 * (1.0 - 0.35 * protect)).clamp(0.0, 0.65);
            px[1] = px[1] * (1.0 - blend_c) + fine_a[i] * blend_c;
            px[2] = px[2] * (1.0 - blend_c) + fine_b[i] * blend_c;
        }
    });

    // Coarse-scale pass (2x downsampled, R=5 -> ~22x22 native window) eliminates orange-peel blotches
    if w >= 16 && h >= 16 && luma_k > 0.12 {
        let cw = w / 2;
        let ch = h / 2;
        let mut coarse_l = vec![0.0f32; cw * ch];
        coarse_l.par_chunks_mut(cw).enumerate().for_each(|(cy, row_out)| {
            let y0 = cy * 2;
            let y1 = (y0 + 1).min(h - 1);
            for cx in 0..cw {
                let x0 = cx * 2;
                let x1 = (x0 + 1).min(w - 1);
                row_out[cx] = 0.25 * (lab[y0 * w + x0][0] + lab[y0 * w + x1][0] + lab[y1 * w + x0][0] + lab[y1 * w + x1][0]);
            }
        });
        let h_coarse = (1.0 + 2.8 * luma_k) * sigma_l_s1.max(0.0040) * (1.0 - 0.25 * detail_k);
        let (coarse_den, _, _) = run_darbon_nlm(&coarse_l, None, None, cw, ch, 5, h_coarse, 0.48);
        let coarse_delta: Vec<f32> = coarse_den
            .par_iter()
            .zip(coarse_l.par_iter())
            .map(|(&d, &o)| d - o)
            .collect();

        lab.par_chunks_mut(w).enumerate().for_each(|(y, row_out)| {
            let fy = (y as f32 + 0.5) * 0.5 - 0.5;
            let y0 = (fy.floor().max(0.0) as usize).min(ch - 1);
            let y1 = (y0 + 1).min(ch - 1);
            let ty = (fy - y0 as f32).clamp(0.0, 1.0);
            for x in 0..w {
                let idx = y * w + x;
                let protect = (star_mask[idx] * protect_k).clamp(0.0, 0.98);
                let edge_keep = 1.0 - 0.68 * edge_mask[idx] * (0.4 + 0.6 * detail_k);
                let blend = (luma_k * 0.78 * edge_keep * (1.0 - protect)).clamp(0.0, 0.90);
                if blend <= 0.01 {
                    continue;
                }
                let fx = (x as f32 + 0.5) * 0.5 - 0.5;
                let x0 = (fx.floor().max(0.0) as usize).min(cw - 1);
                let x1 = (x0 + 1).min(cw - 1);
                let tx = (fx - x0 as f32).clamp(0.0, 1.0);
                let d00 = coarse_delta[y0 * cw + x0];
                let d10 = coarse_delta[y0 * cw + x1];
                let d01 = coarse_delta[y1 * cw + x0];
                let d11 = coarse_delta[y1 * cw + x1];
                let delta = (d00 * (1.0 - tx) + d10 * tx) * (1.0 - ty)
                    + (d01 * (1.0 - tx) + d11 * tx) * ty;
                row_out[x][0] = (row_out[x][0] + delta * blend).max(0.0);
            }
        });
    }
}

#[inline]
fn apply_mtf(x: f32, m: f32) -> f32 {
    let x = x.clamp(0.0, 1.0);
    if (m - 0.5).abs() < 1e-4 {
        return x;
    }
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    ((m - 1.0) * x / ((2.0 * m - 1.0) * x - m)).clamp(0.0, 1.0)
}

/// Exact Siril / Payne-Cranfield Generalized Hyperbolic Stretch (GHS) on [0, 1].
#[inline]
fn apply_ghs(x: f32, d_strength: f32, b_local: f32, sp: f32) -> f32 {
    let x = x.clamp(0.0, 1.0);
    if d_strength <= 1e-4 {
        return x;
    }
    let b = b_local.clamp(-5.0, 15.0);
    let sp = sp.clamp(0.0, 0.99);

    let eval_side = |dist: f32| -> f32 {
        if b.abs() < 1e-3 {
            1.0 - (-d_strength * dist).exp()
        } else if b > 0.0 {
            1.0 - (1.0 + d_strength * b * dist).powf(-1.0 / b)
        } else {
            let bp = -b;
            (1.0 + d_strength * bp * dist).powf(1.0 / bp) - 1.0
        }
    };

    let lo_span = eval_side(sp);
    let hi_span = eval_side(1.0 - sp);
    let total = (lo_span + hi_span).max(1e-6);

    if x <= sp {
        let val = lo_span - eval_side(sp - x);
        (val / total).clamp(0.0, 1.0)
    } else {
        let val = lo_span + eval_side(x - sp);
        (val / total).clamp(0.0, 1.0)
    }
}

/// Execute APS-C calibration, 5-stage denoising, and tone-mapping, returning both the calibrated/denoised
/// linear base (before tone/stretch/color) and the final processed linear image with telemetry.
pub(crate) fn apply_processing_split<F>(
    src: &LinearImage,
    params: &ProcessingParams,
    sky_fraction: f64,
    mut on_stage: F,
) -> Result<(LinearImage, LinearImage, DenoiseMetrics), String>
where
    F: FnMut(&str, &str, u8) -> Result<(), String>,
{
    let w = src.width as usize;
    let h = src.height as usize;

    on_stage("hot_pixel", "正在剔除热噪点与冷噪点…", 10)?;
    // 1. Bi-directional hot & cold impulse removal
    let mut pixels = hot_pixel_pass(&src.pixels, w, h, params.hot_pixel_removal);

    // 2. Background neutralization offset
    let sky_f = sky_fraction.clamp(0.3, 1.0) as f32;
    if params.bg_offset.iter().any(|v| v.abs() > 1e-6) {
        pixels.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
            let fy = y as f32 / h as f32;
            let sky_mask = 1.0 - smoothstep(sky_f - 0.02, sky_f + 0.055, fy);
            if sky_mask <= 0.001 {
                return;
            }
            for p in row.iter_mut() {
                p[0] = (p[0] - params.bg_offset[0] * sky_mask).max(0.0);
                p[1] = (p[1] - params.bg_offset[1] * sky_mask).max(0.0);
                p[2] = (p[2] - params.bg_offset[2] * sky_mask).max(0.0);
            }
        });
    }

    // 3. Siril-inspired CMOS horizontal banding reduction
    reduce_banding(&mut pixels, w, h, sky_fraction, params.banding_reduction);

    // 4. 2D quadratic ABE light pollution extraction
    remove_light_pollution(&mut pixels, w, h, sky_fraction, params.light_pollution);

    // 4b. Interactive Thin-Plate Spline (TPS-RBF) DBE gradient extraction
    let dbe_bg_map = if params.dbe_enabled && params.dbe_samples.len() >= 3 && params.dbe_strength > 0.5 {
        on_stage("dbe", "正在求解薄板样条光害背景模型 (DBE)…", 16)?;
        compute_and_apply_dbe_tps(
            &mut pixels,
            w,
            h,
            sky_fraction,
            &params.dbe_samples,
            params.dbe_strength,
            params.dbe_smoothing,
            &params.dbe_mode,
        )
    } else {
        None
    };

    // 5. Luminance-preserving SCNR green noise suppression
    if params.scnr > 0.5 {
        let k = (params.scnr / 100.0).clamp(0.0, 1.0);
        pixels.par_iter_mut().for_each(|p| {
            let avg_rb = 0.5 * (p[0] + p[2]);
            if p[1] > avg_rb {
                let orig_l = lum(*p);
                let new_g = p[1] * (1.0 - k) + avg_rb * k;
                let mut next = [p[0], new_g, p[2]];
                let new_l = lum(next).max(1e-6);
                let ratio = (orig_l / new_l).clamp(0.5, 2.8);
                next[0] *= ratio;
                next[1] *= ratio;
                next[2] *= ratio;
                *p = next;
            }
        });
    }

    // 6. APS-C Oklab 6-scale À Trous B3-spline wavelet + Luma-guided chroma + Dual-scale Darbon NLM
    let need_denoise = params.luma_denoise > 0.5 || params.chroma_denoise > 0.5;
    let need_star_mask = need_denoise
        || params.star_size.abs() > 0.5
        || params.defringe > 0.5
        || params.starless_stretch.abs() > 0.5
        || params.star_color_boost.abs() > 0.5
        || params.layer_view != "combined";

    let mut star_mask = Vec::new();
    let mut metrics = DenoiseMetrics::default();

    if need_star_mask {
        let mut lab: Vec<[f32; 3]> = pixels.par_iter().map(|&p| rgb_to_oklab(p)).collect();
        on_stage("masks", "正在识别真实星点与地景边缘保护区…", 24)?;
        let masks = compute_astro_protection_masks(&lab, w, h);
        star_mask = masks.star_mask;
        let edge_mask = masks.edge_mask;
        metrics.stars_protected = masks.stars_protected;

        if need_denoise {
            let (before_l, before_c) =
                measure_sky_noise(&lab, &star_mask, &edge_mask, w, h, sky_fraction);
            let pre_lab = lab.clone();

            let l_k = (params.luma_denoise / 100.0).clamp(0.0, 1.0);
            let c_k = (params.chroma_denoise / 100.0).clamp(0.0, 1.0);
            let protect_k = (params.star_protect / 100.0).clamp(0.0, 1.0);
            let detail_k = (params.denoise_detail_preserve / 100.0).clamp(0.0, 1.0);

            on_stage("wavelet", "正在执行 6 尺度 Oklab 小波分层与彩噪剥离…", 44)?;
            let steps = [1isize, 2, 4, 8, 16, 32];
            let l_mult = [5.6f32, 4.6, 3.6, 2.6, 1.7, 0.95];
            let c_mult = [8.5f32, 7.8, 7.0, 6.2, 5.2, 4.0];
            let l_floors = [0.0045f32, 0.0034, 0.0026, 0.0020, 0.0015, 0.0011];
            let c_floors = [0.0028f32, 0.0024, 0.0020, 0.0016, 0.0013, 0.0010];

            let sample_step = ((w * h) / 60_000).max(1);
            let mut cur = lab;
            let mut accum = vec![[0.0f32; 3]; w * h];
            let mut sigma_l_s0 = l_floors[0];
            let mut sigma_l_s1 = l_floors[1];

            for s in 0..steps.len() {
                let next = b3_spline_smooth(&cur, w, h, steps[s]);
                let raw_sig = estimate_unprotected_diff_sigma(&cur, &next, &star_mask, sample_step);
                let sig_l = raw_sig[0].max(l_floors[s]);
                if s == 0 {
                    sigma_l_s0 = sig_l;
                } else if s == 1 {
                    sigma_l_s1 = sig_l;
                }
                let sig_l_eff = sig_l * (1.0 - 0.35 * detail_k);
                let sig_a = raw_sig[1].max(c_floors[s]);
                let sig_b = raw_sig[2].max(c_floors[s]);

                accum
                    .par_iter_mut()
                    .enumerate()
                    .for_each(|(i, out)| {
                        let protect = (star_mask[i] * protect_k).clamp(0.0, 0.98);
                        let e_prot = 1.0 - 0.70 * edge_mask[i] * (0.5 + 0.5 * detail_k);
                        let shadow_boost = 1.0 + 0.50 * (1.0 - smoothstep(0.16, 0.52, next[i][0]));
                        let lam_l = l_k * (1.0 - protect) * e_prot * shadow_boost * l_mult[s] * sig_l_eff;
                        let c_prot = 1.0 - 0.25 * protect;
                        let lam_a = c_k * c_prot * c_mult[s] * sig_a;
                        let lam_b = c_k * c_prot * c_mult[s] * sig_b;

                        out[0] += soft_firm_shrink(cur[i][0] - next[i][0], lam_l);
                        out[1] += soft_firm_shrink(cur[i][1] - next[i][1], lam_a);
                        out[2] += soft_firm_shrink(cur[i][2] - next[i][2], lam_b);
                    });
                cur = next;
            }

            lab = accum;
            lab.par_iter_mut().zip(cur.par_iter()).for_each(|(out, c6)| {
                out[0] = (out[0] + c6[0]).max(0.0);
                out[1] += c6[1];
                out[2] += c6[2];
            });

            on_stage("chroma_guide", "正在清除大尺度天光彩色斑块…", 60)?;
            guided_chroma_pass(&mut lab, &star_mask, w, h, c_k, protect_k);

            on_stage("nlm", "正在执行双尺度 Darbon Fast NLM 精细降噪…", 78)?;
            fast_nlm_oklab(
                &mut lab,
                &star_mask,
                &edge_mask,
                w,
                h,
                l_k,
                c_k,
                protect_k,
                detail_k,
                sigma_l_s0.max(masks.sigma_bg),
                sigma_l_s1,
            );

            // Restore real star core brightness + keep subtle organic micro-dither (prevents 8-bit sky contouring)
            let micro_dither = (0.07 * (1.0 - 0.35 * l_k)).clamp(0.02, 0.08);
            lab.par_iter_mut().enumerate().for_each(|(i, px)| {
                let keep = (star_mask[i] * protect_k).clamp(0.0, 0.98) * 0.85;
                let w_orig = keep.max(micro_dither * (1.0 - 0.5 * edge_mask[i]));
                px[0] = (px[0] * (1.0 - w_orig) + pre_lab[i][0] * w_orig).max(0.0);
            });

            let (after_l, after_c) =
                measure_sky_noise(&lab, &star_mask, &edge_mask, w, h, sky_fraction);
            metrics.noise_before = (before_l * 1000.0 * 100.0).round() / 100.0;
            metrics.noise_after = (after_l * 1000.0 * 100.0).round() / 100.0;
            metrics.noise_reduction_pct = if before_l > 1e-6 {
                ((1.0 - after_l / before_l) * 100.0).clamp(0.0, 99.9)
            } else {
                0.0
            };
            metrics.chroma_reduction_pct = if before_c > 1e-6 {
                ((1.0 - after_c / before_c) * 100.0).clamp(0.0, 99.9)
            } else {
                0.0
            };
        }
        pixels = lab.par_iter().map(|&p| oklab_to_rgb(p)).collect();
    }

    // 7. Star defringe (purple/magenta chromatic aberration around star halos)
    if params.defringe > 0.5 && w >= 3 && h >= 3 && !star_mask.is_empty() {
        let df_k = (params.defringe / 100.0).clamp(0.0, 1.0);
        let mut halo_mask = vec![0.0f32; w * h];
        halo_mask.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
            let y0 = y.saturating_sub(2);
            let y1 = (y + 2).min(h - 1);
            for x in 0..w {
                let x0 = x.saturating_sub(2);
                let x1 = (x + 2).min(w - 1);
                let mut mx = 0.0f32;
                for ny in y0..=y1 {
                    for nx in x0..=x1 {
                        mx = mx.max(star_mask[ny * w + nx]);
                    }
                }
                row[x] = mx;
            }
        });
        pixels.par_iter_mut().enumerate().for_each(|(i, p)| {
            let hm = halo_mask[i] * df_k;
            if hm <= 0.01 {
                return;
            }
            let excess_r = (p[0] - p[1]).max(0.0);
            let excess_b = (p[2] - p[1]).max(0.0);
            let magenta = excess_r.min(excess_b);
            if magenta > 0.005 {
                let drop = magenta * hm;
                p[0] = (p[0] - drop).max(p[1]);
                p[2] = (p[2] - drop).max(p[1]);
            }
        });
    }

    let denoised_base = LinearImage {
        width: src.width,
        height: src.height,
        pixels: pixels.clone(),
    };

    // 7b. Pure-Rust Starless / Stars layer decomposition & independent enhancement
    if params.starless_stretch.abs() > 0.5
        || params.star_color_boost.abs() > 0.5
        || params.layer_view != "combined"
    {
        on_stage("starless", "正在分离星点层与无星银河背景层…", 88)?;
        apply_starless_enhancement(
            &mut pixels,
            w,
            h,
            &star_mask,
            params.starless_stretch,
            params.star_color_boost,
            &params.layer_view,
        );
    }

    on_stage("tone", "正在合成天文拉伸与直方图…", 92)?;
    // 8. MTF Levels + Generalized Hyperbolic Stretch (GHS) + Tone + Color
    let use_mtf = params.mtf_shadow > 0.001 || (params.mtf_midtone - 0.5).abs() > 0.005;
    let mtf_s = params.mtf_shadow.clamp(0.0, 0.92);
    let mtf_m = params.mtf_midtone.clamp(0.0005, 0.9995);
    let ghs_d = (params.ghs_stretch.clamp(0.0, 100.0) / 100.0) * 14.0;
    let ghs_b = params.ghs_local.clamp(-5.0, 15.0);
    let ghs_sp = (params.ghs_symmetry.clamp(0.0, 100.0) / 100.0) * 0.45;
    let exp_mult = 2.0f32.powf(params.exposure.clamp(-3.0, 3.0));

    pixels.par_iter_mut().for_each(|p| {
        let mut lin = [p[0] * exp_mult, p[1] * exp_mult, p[2] * exp_mult];

        if use_mtf {
            let l = lum(lin).max(1e-6);
            let normed = ((l - mtf_s) / (1.0 - mtf_s).max(1e-4)).clamp(0.0, 1.0);
            let stretched = apply_mtf(normed, mtf_m);
            let scale = stretched / l;
            lin[0] *= scale;
            lin[1] *= scale;
            lin[2] *= scale;
        }

        if ghs_d > 0.01 {
            let l = lum(lin).max(1e-6);
            let stretched = apply_ghs(l, ghs_d, ghs_b, ghs_sp);
            let scale = stretched / l;
            lin[0] *= scale;
            lin[1] *= scale;
            lin[2] *= scale;
        }

        let l = lum(lin).max(1e-5);
        if params.shadows.abs() > 0.1 {
            let s_mask = 1.0 - smoothstep(0.02, 0.55, l);
            let s_delta = (params.shadows / 100.0) * s_mask;
            lin[0] = (lin[0] + s_delta * 0.065).max(0.0);
            lin[1] = (lin[1] + s_delta * 0.068).max(0.0);
            lin[2] = (lin[2] + s_delta * 0.075).max(0.0);
        }
        if params.highlights.abs() > 0.1 {
            let h_mask = smoothstep(0.40, 1.0, l);
            let h_scale = 1.0 + (params.highlights / 100.0) * h_mask * 0.42;
            lin[0] *= h_scale;
            lin[1] *= h_scale;
            lin[2] *= h_scale;
        }
        if params.whites.abs() > 0.1 {
            let w_scale = 1.0 + (params.whites / 100.0) * smoothstep(0.55, 1.0, l) * 0.38;
            lin[0] *= w_scale;
            lin[1] *= w_scale;
            lin[2] *= w_scale;
        }
        if params.blacks.abs() > 0.1 {
            let b_scale = (1.0 - (params.blacks / 100.0) * (1.0 - smoothstep(0.0, 0.22, l)) * 0.45).max(0.1);
            lin[0] *= b_scale;
            lin[1] *= b_scale;
            lin[2] *= b_scale;
        }
        if params.contrast.abs() > 0.1 {
            let c_mult = 1.0 + params.contrast / 100.0;
            lin[0] = ((lin[0] - 0.18) * c_mult + 0.18).max(0.0);
            lin[1] = ((lin[1] - 0.18) * c_mult + 0.18).max(0.0);
            lin[2] = ((lin[2] - 0.18) * c_mult + 0.18).max(0.0);
        }

        // White balance
        lin[0] *= 1.0 + params.temperature * 0.0022;
        lin[2] *= 1.0 - params.temperature * 0.0022;
        lin[1] *= 1.0 + params.tint * 0.0014;
        let tint_pos = params.tint.max(0.0) * 0.0004;
        lin[0] *= 1.0 - tint_pos;
        lin[2] *= 1.0 - tint_pos;

        // Saturation & Vibrance
        let gray = lum(lin);
        let max_c = lin[0].max(lin[1]).max(lin[2]);
        let min_c = lin[0].min(lin[1]).min(lin[2]);
        let chroma = max_c - min_c;
        let sat = 1.0 + params.saturation / 100.0;
        let vib = 1.0 + (params.vibrance / 100.0) * (1.0 - (chroma * 2.2).clamp(0.0, 1.0));
        let factor = (sat * vib).max(0.0);
        lin[0] = (gray + (lin[0] - gray) * factor).max(0.0);
        lin[1] = (gray + (lin[1] - gray) * factor).max(0.0);
        lin[2] = (gray + (lin[2] - gray) * factor).max(0.0);

        *p = lin;
    });

    // 9. Multi-scale B3-spline Clarity & Milky Way dust-lane contrast
    let clarity_k = (params.clarity / 100.0) * 0.42;
    let milky_k = (params.milky_way / 100.0) * 0.55;
    let med_blur = if params.clarity.abs() > 0.5 || params.star_size > 0.5 {
        let s = b3_spline_smooth(&pixels, w, h, 2);
        Some(b3_spline_smooth(&s, w, h, 4))
    } else {
        None
    };
    let broad_blur = if params.milky_way > 0.5 {
        let base = med_blur.clone().unwrap_or_else(|| {
            let s = b3_spline_smooth(&pixels, w, h, 2);
            b3_spline_smooth(&s, w, h, 4)
        });
        let s3 = b3_spline_smooth(&base, w, h, 8);
        Some(b3_spline_smooth(&s3, w, h, 16))
    } else {
        None
    };

    if med_blur.is_some() || broad_blur.is_some() {
        let med_ref = med_blur.as_deref();
        let broad_ref = broad_blur.as_deref();
        pixels.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
            let fy = y as f32 / h as f32;
            let sky_mask = 1.0 - smoothstep(sky_f - 0.02, sky_f + 0.055, fy);
            for x in 0..w {
                let idx = y * w + x;
                let mut cur = row[x];
                if let Some(m) = med_ref {
                    if params.clarity.abs() > 0.5 {
                        let mb = m[idx];
                        cur[0] = (cur[0] + (cur[0] - mb[0]) * clarity_k).max(0.0);
                        cur[1] = (cur[1] + (cur[1] - mb[1]) * clarity_k).max(0.0);
                        cur[2] = (cur[2] + (cur[2] - mb[2]) * clarity_k).max(0.0);
                    }
                }
                if let Some(b) = broad_ref {
                    let bb = b[idx];
                    let l = lum(cur);
                    let dust_mask = smoothstep(0.015, 0.14, l) * (1.0 - smoothstep(0.45, 0.85, l));
                    let gain = sky_mask * dust_mask * milky_k;
                    cur[0] = (cur[0] + (cur[0] - bb[0]) * gain).max(0.0);
                    cur[1] = (cur[1] + (cur[1] - bb[1]) * gain).max(0.0);
                    cur[2] = (cur[2] + (cur[2] - bb[2]) * gain).max(0.0);
                }
                row[x] = cur;
            }
        });
    }

    // 10. Star size control
    if params.star_size < -0.5 && w >= 3 && h >= 3 && !star_mask.is_empty() {
        let k = (-params.star_size / 100.0).clamp(0.0, 1.0) * 0.72;
        let snapshot = pixels.clone();
        pixels.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
            let fy = y as f32 / h as f32;
            let sky_mask = 1.0 - smoothstep(sky_f - 0.02, sky_f + 0.055, fy);
            if sky_mask <= 0.01 {
                return;
            }
            let y0 = y.saturating_sub(1);
            let y1 = (y + 1).min(h - 1);
            for x in 0..w {
                let sm = star_mask[y * w + x] * sky_mask;
                if sm <= 0.02 {
                    continue;
                }
                let x0 = x.saturating_sub(1);
                let x1 = (x + 1).min(w - 1);
                let mut min_rgb = [f32::INFINITY; 3];
                for ny in y0..=y1 {
                    for nx in x0..=x1 {
                        let p = snapshot[ny * w + nx];
                        min_rgb[0] = min_rgb[0].min(p[0]);
                        min_rgb[1] = min_rgb[1].min(p[1]);
                        min_rgb[2] = min_rgb[2].min(p[2]);
                    }
                }
                let blend = k * sm;
                for c in 0..3 {
                    row[x][c] = row[x][c] * (1.0 - blend) + min_rgb[c] * blend;
                }
            }
        });
    } else if params.star_size > 0.5 && !star_mask.is_empty() {
        let k = (params.star_size / 100.0).clamp(0.0, 1.0) * 0.65;
        let med_ref = med_blur.as_deref();
        pixels.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
            let fy = y as f32 / h as f32;
            let sky_mask = 1.0 - smoothstep(sky_f - 0.02, sky_f + 0.055, fy);
            for x in 0..w {
                let idx = y * w + x;
                let sm = star_mask[idx] * sky_mask * k;
                if sm <= 0.01 {
                    continue;
                }
                if let Some(m) = med_ref {
                    for c in 0..3 {
                        let detail = (row[x][c] - m[idx][c]).max(0.0);
                        row[x][c] = (row[x][c] + detail * sm).max(0.0);
                    }
                }
            }
        });
    }

    // 11. Soft filmic highlight shoulder preserving deep blacks and bright star peaks
    pixels.par_iter_mut().for_each(|p| {
        for c in 0..3 {
            let v = p[c].max(0.0);
            p[c] = if v <= 0.88 {
                v
            } else {
                let excess = v - 0.88;
                (0.88 + excess / (1.0 + excess * 2.2)).clamp(0.0, 1.0)
            };
        }
    });

    // 12. Radial vignette compensation (in linear-display space)
    if params.vignette_amount.abs() > 0.5 {
        apply_vignette(&mut pixels, w, h, params.vignette_amount, params.vignette_midpoint);
    }

    // 13. Fritsch-Carlson monotone cubic spline 4-channel tone curves (applied in sRGB domain)
    if curves_are_active(&params.curves) {
        apply_tone_curves(&mut pixels, &params.curves);
    }

    // 14. Geometric horizon straighten & crop
    let final_img = apply_rotate_and_crop(
        LinearImage {
            width: src.width,
            height: src.height,
            pixels,
        },
        params.rotate_deg,
        params.crop_rect,
    );

    let _ = dbe_bg_map;
    Ok((denoised_base, final_img, metrics))
}

fn solve_linear_system(mut a: Vec<f64>, mut b: Vec<f64>, n: usize) -> Option<Vec<f64>> {
    for col in 0..n {
        let mut pivot_row = col;
        let mut max_val = a[col * n + col].abs();
        for r in (col + 1)..n {
            let v = a[r * n + col].abs();
            if v > max_val {
                max_val = v;
                pivot_row = r;
            }
        }
        if max_val < 1e-12 {
            return None;
        }
        if pivot_row != col {
            for k in col..n {
                a.swap(col * n + k, pivot_row * n + k);
            }
            b.swap(col, pivot_row);
        }
        let diag = a[col * n + col];
        for r in (col + 1)..n {
            let f = a[r * n + col] / diag;
            a[r * n + col] = 0.0;
            for k in (col + 1)..n {
                a[r * n + k] -= f * a[col * n + k];
            }
            b[r] -= f * b[col];
        }
    }
    let mut x = vec![0.0f64; n];
    for r in (0..n).rev() {
        let mut sum = b[r];
        for k in (r + 1)..n {
            sum -= a[r * n + k] * x[k];
        }
        x[r] = sum / a[r * n + r];
    }
    x.iter().all(|v| v.is_finite()).then_some(x)
}

#[inline]
fn tps_kernel(r2: f64) -> f64 {
    if r2 < 1e-12 {
        0.0
    } else {
        0.5 * r2 * (r2 + 1e-8).ln()
    }
}

fn sample_patch_median_rgb(pixels: &[[f32; 3]], w: usize, h: usize, sx: f32, sy: f32, radius_norm: f32) -> [f32; 3] {
    let cx = (sx.clamp(0.0, 1.0) * (w.saturating_sub(1)) as f32).round() as isize;
    let cy = (sy.clamp(0.0, 1.0) * (h.saturating_sub(1)) as f32).round() as isize;
    let r = ((radius_norm.clamp(0.005, 0.06) * w.min(h) as f32).round() as isize).clamp(2, 24);
    let step = (r / 6).max(1);
    let mut ch = [Vec::new(), Vec::new(), Vec::new()];
    let mut dy = -r;
    while dy <= r {
        let ny = (cy + dy).clamp(0, h as isize - 1) as usize;
        let mut dx = -r;
        while dx <= r {
            let nx = (cx + dx).clamp(0, w as isize - 1) as usize;
            let p = pixels[ny * w + nx];
            ch[0].push(p[0]);
            ch[1].push(p[1]);
            ch[2].push(p[2]);
            dx += step;
        }
        dy += step;
    }
    // Lower-trimmed median avoids bright stars inside sample box
    let mut out = [0.0f32; 3];
    for c in 0..3 {
        ch[c].sort_by(|a, b| a.total_cmp(b));
        let n = ch[c].len();
        out[c] = if n == 0 { 0.0 } else { ch[c][((n as f32) * 0.35).floor() as usize] };
    }
    out
}

fn compute_dbe_background_map(
    pixels: &[[f32; 3]],
    w: usize,
    h: usize,
    samples: &[DbeSample],
    smoothing: f32,
) -> Option<LinearImage> {
    let m = samples.len().min(120);
    if m < 3 || w < 8 || h < 8 {
        return None;
    }
    let pts: Vec<(f64, f64)> = samples[..m]
        .iter()
        .map(|s| (s.x.clamp(0.0, 1.0) as f64, s.y.clamp(0.0, 1.0) as f64))
        .collect();
    let vals: Vec<[f32; 3]> = samples[..m]
        .iter()
        .map(|s| sample_patch_median_rgb(pixels, w, h, s.x, s.y, s.radius))
        .collect();

    let n = m + 3;
    let reg = 0.0005 + (smoothing.clamp(0.0, 100.0) as f64 / 100.0).powi(2) * 0.12;
    let mut mat = vec![0.0f64; n * n];
    for i in 0..m {
        for j in 0..m {
            let dx = pts[i].0 - pts[j].0;
            let dy = pts[i].1 - pts[j].1;
            mat[i * n + j] = tps_kernel(dx * dx + dy * dy);
        }
        mat[i * n + i] += reg;
        mat[i * n + m] = 1.0;
        mat[i * n + m + 1] = pts[i].0;
        mat[i * n + m + 2] = pts[i].1;
        mat[m * n + i] = 1.0;
        mat[(m + 1) * n + i] = pts[i].0;
        mat[(m + 2) * n + i] = pts[i].1;
    }

    let mut coeffs = Vec::with_capacity(3);
    for c in 0..3 {
        let mut rhs = vec![0.0f64; n];
        for i in 0..m {
            rhs[i] = vals[i][c] as f64;
        }
        coeffs.push(solve_linear_system(mat.clone(), rhs, n)?);
    }

    // Evaluate TPS on compact grid then bilinearly upsample (fast & ring-free)
    let long = w.max(h) as f32;
    let scale = (200.0 / long).min(1.0);
    let gw = ((w as f32 * scale).round() as usize).max(8);
    let gh = ((h as f32 * scale).round() as usize).max(8);
    let mut grid = vec![[0.0f32; 3]; gw * gh];
    grid.par_chunks_mut(gw).enumerate().for_each(|(gy, row)| {
        let ny = (gy as f64 + 0.5) / gh as f64;
        for gx in 0..gw {
            let nx = (gx as f64 + 0.5) / gw as f64;
            let mut rgb = [0.0f64; 3];
            for i in 0..m {
                let dx = nx - pts[i].0;
                let dy = ny - pts[i].1;
                let k = tps_kernel(dx * dx + dy * dy);
                rgb[0] += coeffs[0][i] * k;
                rgb[1] += coeffs[1][i] * k;
                rgb[2] += coeffs[2][i] * k;
            }
            for c in 0..3 {
                rgb[c] += coeffs[c][m] + coeffs[c][m + 1] * nx + coeffs[c][m + 2] * ny;
            }
            row[gx] = [
                rgb[0].max(0.0) as f32,
                rgb[1].max(0.0) as f32,
                rgb[2].max(0.0) as f32,
            ];
        }
    });
    Some(LinearImage {
        width: gw as u32,
        height: gh as u32,
        pixels: grid,
    })
}

fn compute_and_apply_dbe_tps(
    pixels: &mut [[f32; 3]],
    w: usize,
    h: usize,
    sky_fraction: f64,
    samples: &[DbeSample],
    strength: f32,
    smoothing: f32,
    mode: &str,
) -> Option<LinearImage> {
    let bg_grid = compute_dbe_background_map(pixels, w, h, samples, smoothing)?;
    let gw = bg_grid.width as usize;
    let gh = bg_grid.height as usize;

    let mut ch = [Vec::new(), Vec::new(), Vec::new()];
    for p in &bg_grid.pixels {
        ch[0].push(p[0]);
        ch[1].push(p[1]);
        ch[2].push(p[2]);
    }
    let med = [
        median_f32(&mut ch[0]).max(1e-4),
        median_f32(&mut ch[1]).max(1e-4),
        median_f32(&mut ch[2]).max(1e-4),
    ];
    let k = (strength / 100.0).clamp(0.0, 1.0);
    let sky_f = sky_fraction.clamp(0.3, 1.0) as f32;
    let is_divide = mode.eq_ignore_ascii_case("divide");

    pixels.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        let fy = y as f32 / h as f32;
        let sky_w = 1.0 - smoothstep(sky_f - 0.02, sky_f + 0.055, fy);
        if sky_w <= 0.001 {
            return;
        }
        let gy = ((y as f32 + 0.5) * gh as f32 / h as f32 - 0.5).clamp(0.0, (gh - 1) as f32);
        let y0 = gy.floor() as usize;
        let y1 = (y0 + 1).min(gh - 1);
        let ty = gy - y0 as f32;
        for (x, p) in row.iter_mut().enumerate() {
            let gx = ((x as f32 + 0.5) * gw as f32 / w as f32 - 0.5).clamp(0.0, (gw - 1) as f32);
            let x0 = gx.floor() as usize;
            let x1 = (x0 + 1).min(gw - 1);
            let tx = gx - x0 as f32;
            let b00 = bg_grid.pixels[y0 * gw + x0];
            let b10 = bg_grid.pixels[y0 * gw + x1];
            let b01 = bg_grid.pixels[y1 * gw + x0];
            let b11 = bg_grid.pixels[y1 * gw + x1];
            let eff = k * sky_w;
            for c in 0..3 {
                let top = b00[c] * (1.0 - tx) + b10[c] * tx;
                let bot = b01[c] * (1.0 - tx) + b11[c] * tx;
                let bg = (top * (1.0 - ty) + bot * ty).max(0.0);
                if is_divide {
                    let ratio = (med[c] / bg.max(0.01)).clamp(0.4, 2.5);
                    p[c] = (p[c] * (1.0 + (ratio - 1.0) * eff)).max(0.0);
                } else {
                    p[c] = (p[c] - (bg - med[c]) * eff).max(0.0);
                }
            }
        }
    });
    Some(bg_grid)
}

fn auto_generate_dbe_samples(
    img: &LinearImage,
    sky_fraction: f64,
    cols: usize,
    rows: usize,
) -> Vec<DbeSample> {
    let w = img.width as usize;
    let h = img.height as usize;
    let cols = cols.clamp(3, 12);
    let rows = rows.clamp(2, 10);
    let sky_h = ((h as f64) * sky_fraction.clamp(0.3, 1.0)).round() as usize;
    let sky_h = sky_h.min(h).max(16);
    let cw = (w / cols).max(8);
    let ch = (sky_h / rows).max(8);
    let mut out = Vec::new();
    for r in 0..rows {
        for c in 0..cols {
            let x0 = c * cw + cw / 8;
            let x1 = ((c + 1) * cw - cw / 8).min(w - 1);
            let y0 = r * ch + ch / 8;
            let y1 = ((r + 1) * ch - ch / 8).min(sky_h - 1);
            if x1 <= x0 + 4 || y1 <= y0 + 4 {
                continue;
            }
            // Pick darkest low-variance sub-cell to avoid stars & bright nebula cores
            let mut best: Option<(f32, usize, usize)> = None;
            let sub_x = ((x1 - x0) / 3).max(2);
            let sub_y = ((y1 - y0) / 3).max(2);
            for sy in (y0..y1).step_by(sub_y) {
                for sx in (x0..x1).step_by(sub_x) {
                    let mut vals = Vec::with_capacity(9);
                    for dy in -2isize..=2 {
                        for dx in -2isize..=2 {
                            let ny = (sy as isize + dy).clamp(0, h as isize - 1) as usize;
                            let nx = (sx as isize + dx).clamp(0, w as isize - 1) as usize;
                            vals.push(lum(img.pixels[ny * w + nx]));
                        }
                    }
                    let med = median_f32(&mut vals);
                    let mut devs: Vec<f32> = vals.iter().map(|&v| (v - med).abs()).collect();
                    let spread = median_f32(&mut devs);
                    let score = med + spread * 4.0;
                    if best.is_none_or(|(bs, _, _)| score < bs) {
                        best = Some((score, sx, sy));
                    }
                }
            }
            if let Some((_, bx, by)) = best {
                out.push(DbeSample {
                    x: bx as f32 / w as f32,
                    y: by as f32 / h as f32,
                    radius: 0.018,
                });
            }
        }
    }
    out
}

/// Morphological opening + star-mask inpainting separates smooth Milky Way/nebula background
/// from compact star layer without neural weights.
fn apply_starless_enhancement(
    pixels: &mut [[f32; 3]],
    w: usize,
    h: usize,
    star_mask: &[f32],
    starless_stretch: f32,
    star_color_boost: f32,
    layer_view: &str,
) {
    if w < 5 || h < 5 || star_mask.len() != w * h {
        return;
    }
    // 3x3 morphological erosion -> dilation (opening) removes star spikes to form smooth base
    let mut eroded = vec![[0.0f32; 3]; w * h];
    eroded.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        let y0 = y.saturating_sub(2);
        let y1 = (y + 2).min(h - 1);
        for x in 0..w {
            let x0 = x.saturating_sub(2);
            let x1 = (x + 2).min(w - 1);
            let mut mn = [f32::MAX; 3];
            for ny in (y0..=y1).step_by(2) {
                for nx in (x0..=x1).step_by(2) {
                    let p = pixels[ny * w + nx];
                    mn[0] = mn[0].min(p[0]);
                    mn[1] = mn[1].min(p[1]);
                    mn[2] = mn[2].min(p[2]);
                }
            }
            row[x] = mn;
        }
    });
    let mut bg_layer = vec![[0.0f32; 3]; w * h];
    bg_layer.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        let y0 = y.saturating_sub(2);
        let y1 = (y + 2).min(h - 1);
        for x in 0..w {
            let x0 = x.saturating_sub(2);
            let x1 = (x + 2).min(w - 1);
            let mut mx = [0.0f32; 3];
            for ny in (y0..=y1).step_by(2) {
                for nx in (x0..=x1).step_by(2) {
                    let p = eroded[ny * w + nx];
                    mx[0] = mx[0].max(p[0]);
                    mx[1] = mx[1].max(p[1]);
                    mx[2] = mx[2].max(p[2]);
                }
            }
            let m = (star_mask[y * w + x] * 1.25).clamp(0.0, 1.0);
            let orig = pixels[y * w + x];
            row[x] = [
                orig[0] * (1.0 - m) + mx[0] * m,
                orig[1] * (1.0 - m) + mx[1] * m,
                orig[2] * (1.0 - m) + mx[2] * m,
            ];
        }
    });

    let stretch_k = (starless_stretch / 100.0).clamp(-0.5, 1.0);
    let star_sat_k = 1.0 + (star_color_boost / 100.0).clamp(-0.5, 1.5);
    let view_starless = layer_view == "starless";
    let view_stars = layer_view == "starsOnly";

    pixels
        .par_iter_mut()
        .zip(bg_layer.par_iter())
        .for_each(|(p, bg)| {
            let star = [
                (p[0] - bg[0]).max(0.0),
                (p[1] - bg[1]).max(0.0),
                (p[2] - bg[2]).max(0.0),
            ];
            let mut bg_out = *bg;
            if stretch_k.abs() > 0.005 {
                let l = lum(bg_out).max(1e-6);
                let nl = if stretch_k > 0.0 {
                    apply_ghs(l.clamp(0.0, 1.0), stretch_k * 5.0, 1.8, 0.08)
                } else {
                    (l * (1.0 + stretch_k * 0.6)).max(0.0)
                };
                let sc = nl / l;
                bg_out = [
                    (bg_out[0] * sc).clamp(0.0, 1.5),
                    (bg_out[1] * sc).clamp(0.0, 1.5),
                    (bg_out[2] * sc).clamp(0.0, 1.5),
                ];
            }
            let mut star_out = star;
            if (star_sat_k - 1.0).abs() > 0.01 {
                let sl = lum(star_out);
                star_out = [
                    (sl + (star_out[0] - sl) * star_sat_k).max(0.0),
                    (sl + (star_out[1] - sl) * star_sat_k).max(0.0),
                    (sl + (star_out[2] - sl) * star_sat_k).max(0.0),
                ];
            }
            *p = if view_starless {
                bg_out
            } else if view_stars {
                star_out
            } else {
                // Screen-like soft recombination avoids clipping bright stars on stretched nebula
                [
                    (bg_out[0] + star_out[0]).max(0.0),
                    (bg_out[1] + star_out[1]).max(0.0),
                    (bg_out[2] + star_out[2]).max(0.0),
                ]
            };
        });
}

fn apply_vignette(pixels: &mut [[f32; 3]], w: usize, h: usize, amount: f32, midpoint: f32) {
    let amt = (amount / 100.0).clamp(-1.0, 1.0);
    let mid = (midpoint / 100.0).clamp(0.1, 0.95);
    let cx = w as f32 * 0.5;
    let cy = h as f32 * 0.5;
    let max_r = cx.hypot(cy).max(1.0);
    pixels.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        let dy = y as f32 - cy;
        for (x, p) in row.iter_mut().enumerate() {
            let r = (x as f32 - cx).hypot(dy) / max_r;
            let falloff = smoothstep(mid * 0.35, 1.05, r);
            let gain = (1.0 + amt * falloff * 0.85).clamp(0.15, 2.2);
            p[0] = (p[0] * gain).clamp(0.0, 1.0);
            p[1] = (p[1] * gain).clamp(0.0, 1.0);
            p[2] = (p[2] * gain).clamp(0.0, 1.0);
        }
    });
}

fn is_identity_curve(pts: &[[f32; 2]]) -> bool {
    pts.len() <= 2
        && pts.iter().all(|p| (p[0] - p[1]).abs() < 0.004)
}

fn curves_are_active(curves: &ToneCurves) -> bool {
    !is_identity_curve(&curves.master)
        || !is_identity_curve(&curves.r)
        || !is_identity_curve(&curves.g)
        || !is_identity_curve(&curves.b)
}

/// Fritsch-Carlson monotone cubic Hermite spline -> 256-entry LUT on [0, 1].
pub(crate) fn build_monotone_curve_lut(raw_pts: &[[f32; 2]]) -> [f32; 256] {
    let mut pts: Vec<[f32; 2]> = raw_pts
        .iter()
        .map(|p| [p[0].clamp(0.0, 1.0), p[1].clamp(0.0, 1.0)])
        .collect();
    pts.sort_by(|a, b| a[0].total_cmp(&b[0]));
    pts.dedup_by(|a, b| (a[0] - b[0]).abs() < 1e-3);
    if pts.len() < 2 {
        let mut id = [0.0f32; 256];
        for (i, v) in id.iter_mut().enumerate() {
            *v = i as f32 / 255.0;
        }
        return id;
    }
    let n = pts.len();
    let mut dx = vec![0.0f32; n - 1];
    let mut m = vec![0.0f32; n - 1];
    for i in 0..(n - 1) {
        dx[i] = (pts[i + 1][0] - pts[i][0]).max(1e-5);
        m[i] = (pts[i + 1][1] - pts[i][1]) / dx[i];
    }
    let mut t = vec![0.0f32; n];
    t[0] = m[0];
    t[n - 1] = m[n - 2];
    for i in 1..(n - 1) {
        if m[i - 1] * m[i] <= 0.0 {
            t[i] = 0.0;
        } else {
            t[i] = 0.5 * (m[i - 1] + m[i]);
        }
    }
    for i in 0..(n - 1) {
        if m[i].abs() < 1e-6 {
            t[i] = 0.0;
            t[i + 1] = 0.0;
        } else {
            let a = t[i] / m[i];
            let b = t[i + 1] / m[i];
            let s = a * a + b * b;
            if s > 9.0 {
                let k = 3.0 / s.sqrt();
                t[i] = k * a * m[i];
                t[i + 1] = k * b * m[i];
            }
        }
    }
    let mut lut = [0.0f32; 256];
    let mut seg = 0usize;
    for i in 0..256 {
        let x = i as f32 / 255.0;
        if x <= pts[0][0] {
            lut[i] = pts[0][1];
            continue;
        }
        if x >= pts[n - 1][0] {
            lut[i] = pts[n - 1][1];
            continue;
        }
        while seg + 1 < n - 1 && x > pts[seg + 1][0] {
            seg += 1;
        }
        let h = dx[seg];
        let u = ((x - pts[seg][0]) / h).clamp(0.0, 1.0);
        let u2 = u * u;
        let u3 = u2 * u;
        let h00 = 2.0 * u3 - 3.0 * u2 + 1.0;
        let h10 = u3 - 2.0 * u2 + u;
        let h01 = -2.0 * u3 + 3.0 * u2;
        let h11 = u3 - u2;
        lut[i] = (h00 * pts[seg][1] + h10 * h * t[seg] + h01 * pts[seg + 1][1] + h11 * h * t[seg + 1])
            .clamp(0.0, 1.0);
    }
    lut
}

fn sample_lut(lut: &[f32; 256], x: f32) -> f32 {
    let idx = x.clamp(0.0, 1.0) * 255.0;
    let i0 = idx.floor() as usize;
    let i1 = (i0 + 1).min(255);
    let f = idx - i0 as f32;
    lut[i0] * (1.0 - f) + lut[i1] * f
}

fn apply_tone_curves(pixels: &mut [[f32; 3]], curves: &ToneCurves) {
    let lm = build_monotone_curve_lut(&curves.master);
    let lr = build_monotone_curve_lut(&curves.r);
    let lg = build_monotone_curve_lut(&curves.g);
    let lb = build_monotone_curve_lut(&curves.b);
    let luts = [&lr, &lg, &lb];
    pixels.par_iter_mut().for_each(|p| {
        for c in 0..3 {
            let s = linear_to_srgb(p[c].clamp(0.0, 1.0));
            let v = sample_lut(&lm, sample_lut(luts[c], s));
            p[c] = crate::imaging::srgb_to_linear(v);
        }
    });
}

fn apply_rotate_and_crop(img: LinearImage, rotate_deg: f32, crop_rect: [f32; 4]) -> LinearImage {
    let angle = rotate_deg.clamp(-15.0, 15.0);
    let x0 = crop_rect[0].clamp(0.0, 0.95);
    let y0 = crop_rect[1].clamp(0.0, 0.95);
    let x1 = crop_rect[2].clamp(x0 + 0.05, 1.0);
    let y1 = crop_rect[3].clamp(y0 + 0.05, 1.0);
    let has_rot = angle.abs() > 0.02;
    let has_crop = x0 > 0.002 || y0 > 0.002 || x1 < 0.998 || y1 < 0.998;
    if !has_rot && !has_crop {
        return img;
    }

    let sw = img.width as usize;
    let sh = img.height as usize;
    let rotated = if has_rot {
        let rad = -angle.to_radians();
        let cos_a = rad.cos();
        let sin_a = rad.sin();
        let cx = sw as f32 * 0.5;
        let cy = sh as f32 * 0.5;
        let mut px = vec![[0.0f32; 3]; sw * sh];
        px.par_chunks_mut(sw).enumerate().for_each(|(y, row)| {
            let dy = y as f32 - cy;
            for x in 0..sw {
                let dx = x as f32 - cx;
                let sx = cx + dx * cos_a - dy * sin_a;
                let sy = cy + dx * sin_a + dy * cos_a;
                if sx < 0.0 || sy < 0.0 || sx > (sw - 1) as f32 || sy > (sh - 1) as f32 {
                    continue;
                }
                let ix = sx.floor() as usize;
                let iy = sy.floor() as usize;
                let ix1 = (ix + 1).min(sw - 1);
                let iy1 = (iy + 1).min(sh - 1);
                let fx = sx - ix as f32;
                let fy = sy - iy as f32;
                let p00 = img.pixels[iy * sw + ix];
                let p10 = img.pixels[iy * sw + ix1];
                let p01 = img.pixels[iy1 * sw + ix];
                let p11 = img.pixels[iy1 * sw + ix1];
                let mut out = [0.0f32; 3];
                for c in 0..3 {
                    let top = p00[c] * (1.0 - fx) + p10[c] * fx;
                    let bot = p01[c] * (1.0 - fx) + p11[c] * fx;
                    out[c] = top * (1.0 - fy) + bot * fy;
                }
                row[x] = out;
            }
        });
        LinearImage { width: img.width, height: img.height, pixels: px }
    } else {
        img
    };

    if !has_crop {
        return rotated;
    }
    let px0 = (x0 * sw as f32).round() as usize;
    let py0 = (y0 * sh as f32).round() as usize;
    let cw = (((x1 - x0) * sw as f32).round() as usize).max(16).min(sw - px0);
    let ch = (((y1 - y0) * sh as f32).round() as usize).max(16).min(sh - py0);
    let mut cropped = vec![[0.0f32; 3]; cw * ch];
    for y in 0..ch {
        let src_start = (py0 + y) * sw + px0;
        let dst_start = y * cw;
        cropped[dst_start..dst_start + cw].copy_from_slice(&rotated.pixels[src_start..src_start + cw]);
    }
    LinearImage {
        width: cw as u32,
        height: ch as u32,
        pixels: cropped,
    }
}

pub(crate) fn apply_processing(
    src: &LinearImage,
    params: &ProcessingParams,
    sky_fraction: f64,
) -> LinearImage {
    apply_processing_split(src, params, sky_fraction, |_, _, _| Ok(()))
        .map(|(_, out, _)| out)
        .unwrap_or_else(|_| src.clone())
}

fn compute_histogram(img: &LinearImage) -> [Vec<u32>; 3] {
    let mut r_bins = vec![0u32; 256];
    let mut g_bins = vec![0u32; 256];
    let mut b_bins = vec![0u32; 256];
    let step = (img.pixels.len() / 200_000).max(1);
    for p in img.pixels.iter().step_by(step) {
        let ri = (linear_to_srgb(p[0]) * 255.0).round().clamp(0.0, 255.0) as usize;
        let gi = (linear_to_srgb(p[1]) * 255.0).round().clamp(0.0, 255.0) as usize;
        let bi = (linear_to_srgb(p[2]) * 255.0).round().clamp(0.0, 255.0) as usize;
        r_bins[ri] += 1;
        g_bins[gi] += 1;
        b_bins[bi] += 1;
    }
    [r_bins, g_bins, b_bins]
}

fn analyze_linear_sky(img: &LinearImage, sky_fraction: f64) -> AutoAnalysisResult {
    let w = img.width as usize;
    let h = img.height as usize;
    let sky_h = (((h as f64) * sky_fraction.clamp(0.3, 1.0)).round() as usize)
        .min(h)
        .max(8);
    let step_x = (w / 64).max(1);
    let step_y = (sky_h / 64).max(1);

    let mut ch = [Vec::new(), Vec::new(), Vec::new()];
    let mut lums = Vec::new();
    for y in (0..sky_h).step_by(step_y) {
        for x in (0..w).step_by(step_x) {
            let p = img.pixels[y * w + x];
            ch[0].push(p[0]);
            ch[1].push(p[1]);
            ch[2].push(p[2]);
            lums.push(lum(p));
        }
    }

    let r_med = median_f32(&mut ch[0]);
    let g_med = median_f32(&mut ch[1]);
    let b_med = median_f32(&mut ch[2]);
    let sky_median = median_f32(&mut lums);
    let mut devs: Vec<f32> = lums.iter().map(|&v| (v - sky_median).abs()).collect();
    let sky_sigma = (1.4826 * median_f32(&mut devs)).max(1e-4);

    let mtf_shadow = (sky_median - 2.8 * sky_sigma).clamp(0.0, 0.85);
    let target_bg = 0.18f32;
    let norm_med = ((sky_median - mtf_shadow) / (1.0 - mtf_shadow).max(1e-4)).clamp(0.001, 0.95);
    let mtf_midtone = if norm_med >= target_bg {
        0.5
    } else {
        let num = norm_med * (target_bg - 1.0);
        let den = (2.0 * target_bg - 1.0) * norm_med - target_bg;
        (num / den).clamp(0.0005, 0.5)
    };

    let min_ch = r_med.min(g_med).min(b_med);
    let bg_offset = [
        (r_med - min_ch).max(0.0) * 0.92,
        (g_med - min_ch).max(0.0) * 0.92,
        (b_med - min_ch).max(0.0) * 0.78,
    ];

    AutoAnalysisResult {
        mtf_shadow,
        mtf_midtone,
        bg_offset,
        sky_median,
        sky_sigma,
    }
}

fn write_fast_png(path: &Path, img: &LinearImage) -> Result<(), String> {
    let rgb8 = linear_to_rgb8(img);
    let writer = BufWriter::new(fs::File::create(path).map_err(|e| e.to_string())?);
    PngEncoder::new_with_quality(writer, CompressionType::Fast, FilterType::Sub)
        .write_image(
            rgb8.as_raw(),
            rgb8.width(),
            rgb8.height(),
            image::ExtendedColorType::Rgb8,
        )
        .map_err(|e| e.to_string())
}

fn cleanup_old_previews(dir: &Path, prefixes: &[&str]) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if prefixes.iter().any(|p| name.starts_with(p)) && name.ends_with(".png") {
            let _ = fs::remove_file(entry.path());
        }
    }
}

async fn get_cached_preview_linear(
    state: &State<'_, Workspace>,
    asset: &ImageAsset,
    use_raw_linear: bool,
) -> Result<(Arc<CachedPreviewLinear>, bool), String> {
    let is_internal_linear = asset.original_path.ends_with("linear.tif");
    let want_raw = is_internal_linear || (asset.is_raw && use_raw_linear);
    let load_path = if want_raw || !Path::new(&asset.preview_path).is_file() {
        asset.original_path.clone()
    } else {
        asset.preview_path.clone()
    };
    let cache_key = if want_raw {
        format!("{}:raw2400", asset.id)
    } else {
        format!("{}:prev2400", asset.id)
    };

    if let Some(hit) = state
        .preview_cache
        .lock()
        .map_err(|_| lock_error())?
        .get(&cache_key)
    {
        let used = hit.used_raw_linear;
        return Ok((hit, used));
    }

    let loaded = tauri::async_runtime::spawn_blocking(move || {
        load_linear_f32(Path::new(&load_path), Some(2400), want_raw)
    })
    .await
    .map_err(|e| e.to_string())??;
    let arc = Arc::new(CachedPreviewLinear {
        width: loaded.0.width,
        height: loaded.0.height,
        pixels: loaded.0.pixels,
        used_raw_linear: loaded.1,
    });
    state
        .preview_cache
        .lock()
        .map_err(|_| lock_error())?
        .insert(cache_key, arc.clone());
    Ok((arc, loaded.1))
}

#[tauri::command]
pub(crate) async fn auto_analyze_image(
    state: State<'_, Workspace>,
    asset_id: String,
    sky_fraction: f64,
    use_raw_linear: Option<bool>,
) -> Result<AutoAnalysisResult, String> {
    let asset = state
        .assets
        .lock()
        .map_err(|_| lock_error())?
        .get(&asset_id)
        .cloned()
        .ok_or("照片已关闭")?;
    let (base_arc, _) = get_cached_preview_linear(&state, &asset, use_raw_linear.unwrap_or(false)).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let img = LinearImage {
            width: base_arc.width,
            height: base_arc.height,
            pixels: base_arc.pixels.clone(),
        };
        Ok(analyze_linear_sky(&img, sky_fraction))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn check_denoise_cancelled(cancelled: &Arc<Mutex<HashSet<String>>>, job_id: Option<&str>) -> Result<(), String> {
    if let Some(id) = job_id {
        if cancelled.lock().map_err(|_| lock_error())?.contains(id) {
            return Err("已取消降噪".into());
        }
    }
    Ok(())
}

fn emit_denoise_progress(
    app: &tauri::AppHandle,
    job_id: Option<&str>,
    stage: &str,
    msg: &str,
    progress: u8,
    start: Instant,
) {
    if let Some(id) = job_id {
        let _ = app.emit(
            "denoise-progress",
            DenoiseProgressEvent {
                job_id: id.to_owned(),
                stage: stage.into(),
                message: msg.into(),
                progress,
                elapsed_ms: start.elapsed().as_millis() as u64,
            },
        );
    }
}

#[tauri::command]
pub(crate) async fn process_preview(
    app: tauri::AppHandle,
    state: State<'_, Workspace>,
    asset_id: String,
    params: ProcessingParams,
    sky_fraction: f64,
    job_id: Option<String>,
) -> Result<ProcessPreviewResult, String> {
    let asset = state
        .assets
        .lock()
        .map_err(|_| lock_error())?
        .get(&asset_id)
        .cloned()
        .ok_or("照片已关闭")?;

    let preview_dir: PathBuf = storage(&app)?.join("images").join(&asset_id);
    let _ = fs::create_dir_all(&preview_dir);

    let cancelled = state.cancelled.clone();
    let start = Instant::now();
    emit_denoise_progress(&app, job_id.as_deref(), "decoding", "正在加载高分辨率线性图像…", 4, start);

    let (base_arc, used_raw_linear) =
        get_cached_preview_linear(&state, &asset, params.use_raw_linear).await?;
    check_denoise_cancelled(&cancelled, job_id.as_deref())?;

    let app_worker = app.clone();
    let jid_worker = job_id.clone();
    let cancel_worker = cancelled.clone();
    let is_raw_asset = asset.is_raw;
    let res = tauri::async_runtime::spawn_blocking(move || {
        let src = LinearImage {
            width: base_arc.width,
            height: base_arc.height,
            pixels: base_arc.pixels.clone(),
        };

        let source_preview_path = if is_raw_asset && used_raw_linear {
            let raw_src_path = preview_dir.join("source_linear_preview.png");
            if !raw_src_path.is_file() {
                write_fast_png(&raw_src_path, &src)?;
            }
            Some(raw_src_path.to_string_lossy().into_owned())
        } else {
            None
        };

        let (denoised_base, processed, metrics) =
            apply_processing_split(&src, &params, sky_fraction, |stage, msg, pct| {
                check_denoise_cancelled(&cancel_worker, jid_worker.as_deref())?;
                emit_denoise_progress(&app_worker, jid_worker.as_deref(), stage, msg, pct, start);
                Ok(())
            })?;

        check_denoise_cancelled(&cancel_worker, jid_worker.as_deref())?;
        emit_denoise_progress(&app_worker, jid_worker.as_deref(), "encoding", "正在生成无损预览图层…", 96, start);

        let histogram = compute_histogram(&processed);
        let seq = PREVIEW_SEQ.fetch_add(1, Ordering::Relaxed);
        cleanup_old_previews(&preview_dir, &["denoised_preview_", "denoised_base_", "dbe_bg_"]);
        let preview_path = preview_dir.join(format!("denoised_preview_{seq}.png"));
        let base_path = preview_dir.join(format!("denoised_base_{seq}.png"));

        let dbe_background_path = if params.dbe_enabled && params.dbe_samples.len() >= 3 {
            if let Some(bg) = compute_dbe_background_map(
                &src.pixels,
                src.width as usize,
                src.height as usize,
                &params.dbe_samples,
                params.dbe_smoothing,
            ) {
                let mut vis = bg.clone();
                let mut mx = 0.0f32;
                let mut mn = f32::MAX;
                for p in &vis.pixels {
                    let l = lum(*p);
                    if l > mx { mx = l; }
                    if l < mn { mn = l; }
                }
                let span = (mx - mn).max(1e-4);
                for p in &mut vis.pixels {
                    for c in 0..3 {
                        p[c] = ((p[c] - mn) / span).clamp(0.0, 1.0);
                    }
                }
                let bg_path = preview_dir.join(format!("dbe_bg_{seq}.png"));
                let _ = write_fast_png(&bg_path, &vis);
                Some(bg_path.to_string_lossy().into_owned())
            } else {
                None
            }
        } else {
            None
        };

        write_fast_png(&preview_path, &processed)?;
        write_fast_png(&base_path, &denoised_base)?;
        emit_denoise_progress(&app_worker, jid_worker.as_deref(), "complete", "降噪完成", 100, start);

        Ok::<_, String>(ProcessPreviewResult {
            preview_path: preview_path.to_string_lossy().into_owned(),
            denoised_base_path: base_path.to_string_lossy().into_owned(),
            source_preview_path,
            dbe_background_path,
            width: processed.width,
            height: processed.height,
            histogram,
            used_raw_linear,
            elapsed_ms: start.elapsed().as_millis() as u64,
            metrics,
        })
    })
    .await
    .map_err(|e| e.to_string())?;

    if let Some(ref id) = job_id {
        if let Ok(mut set) = state.cancelled.lock() {
            set.remove(id);
        }
    }
    res
}

#[tauri::command]
pub(crate) async fn export_processed(
    state: State<'_, Workspace>,
    asset_id: String,
    params: ProcessingParams,
    sky_fraction: f64,
    output_path: String,
    format: String,
) -> Result<ExportProcessedResult, String> {
    let asset = state
        .assets
        .lock()
        .map_err(|_| lock_error())?
        .get(&asset_id)
        .cloned()
        .ok_or("照片已关闭")?;
    tauri::async_runtime::spawn_blocking(move || {
        let start = Instant::now();
        let (src, _) = load_linear_f32(Path::new(&asset.original_path), None, params.use_raw_linear)?;
        let processed = apply_processing(&src, &params, sky_fraction);
        let out_path = Path::new(&output_path);
        match format.to_ascii_lowercase().as_str() {
            "tiff" | "tif" | "tiff16" => {
                save_tiff16(out_path, &processed, false)?;
            }
            "jpg" | "jpeg" => {
                let rgb8 = linear_to_rgb8(&processed);
                let writer = BufWriter::new(fs::File::create(out_path).map_err(|e| e.to_string())?);
                JpegEncoder::new_with_quality(writer, 95)
                    .encode(
                        rgb8.as_raw(),
                        rgb8.width(),
                        rgb8.height(),
                        image::ExtendedColorType::Rgb8,
                    )
                    .map_err(|e| e.to_string())?;
            }
            _ => {
                let rgb8 = linear_to_rgb8(&processed);
                let writer = BufWriter::new(fs::File::create(out_path).map_err(|e| e.to_string())?);
                PngEncoder::new_with_quality(writer, CompressionType::Fast, FilterType::Sub)
                    .write_image(
                        rgb8.as_raw(),
                        rgb8.width(),
                        rgb8.height(),
                        image::ExtendedColorType::Rgb8,
                    )
                    .map_err(|e| e.to_string())?;
            }
        }
        let bytes = fs::metadata(out_path).map(|m| m.len()).unwrap_or(0);
        Ok(ExportProcessedResult {
            path: output_path,
            width: processed.width,
            height: processed.height,
            format,
            bytes,
            elapsed_ms: start.elapsed().as_millis() as u64,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn commit_processed_asset(
    app: tauri::AppHandle,
    state: State<'_, Workspace>,
    asset_id: String,
    params: ProcessingParams,
    sky_fraction: f64,
) -> Result<ImageAsset, String> {
    let asset = state
        .assets
        .lock()
        .map_err(|_| lock_error())?
        .get(&asset_id)
        .cloned()
        .ok_or("照片已关闭")?;
    tauri::async_runtime::spawn_blocking(move || {
        let (src, _) = load_linear_f32(Path::new(&asset.original_path), None, params.use_raw_linear)?;
        let processed = apply_processing(&src, &params, sky_fraction);
        let stem = Path::new(&asset.name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("astrolabe");
        let new_name = format!("{stem}_后期.tif");
        let workspace = app.state::<Workspace>();
        register_generated_asset(&app, &workspace, new_name, &processed, "proc", asset.camera)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn generate_dbe_samples(
    state: State<'_, Workspace>,
    asset_id: String,
    sky_fraction: f64,
    cols: Option<usize>,
    rows: Option<usize>,
    use_raw_linear: Option<bool>,
) -> Result<Vec<DbeSample>, String> {
    let asset = state
        .assets
        .lock()
        .map_err(|_| lock_error())?
        .get(&asset_id)
        .cloned()
        .ok_or("照片已关闭")?;
    let (base_arc, _) = get_cached_preview_linear(&state, &asset, use_raw_linear.unwrap_or(false)).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let img = LinearImage {
            width: base_arc.width,
            height: base_arc.height,
            pixels: base_arc.pixels.clone(),
        };
        Ok(auto_generate_dbe_samples(
            &img,
            sky_fraction,
            cols.unwrap_or(7),
            rows.unwrap_or(5),
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BatchProgressEvent {
    job_id: String,
    current: usize,
    total: usize,
    name: String,
    progress: u8,
}

#[tauri::command]
pub(crate) async fn batch_process_export(
    app: tauri::AppHandle,
    state: State<'_, Workspace>,
    asset_ids: Vec<String>,
    params: ProcessingParams,
    sky_fraction: f64,
    output_dir: String,
    format: String,
    job_id: String,
) -> Result<Vec<String>, String> {
    if asset_ids.is_empty() {
        return Err("没有可批量处理的照片".into());
    }
    let assets: Vec<ImageAsset> = {
        let map = state.assets.lock().map_err(|_| lock_error())?;
        asset_ids
            .iter()
            .filter_map(|id| map.get(id).cloned())
            .collect()
    };
    let cancelled = state.cancelled.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&output_dir);
        fs::create_dir_all(dir).map_err(|e| format!("无法创建输出目录：{e}"))?;
        let ext = match format.to_ascii_lowercase().as_str() {
            "tiff" | "tif" | "tiff16" => "tif",
            "jpg" | "jpeg" => "jpg",
            _ => "png",
        };
        let total = assets.len();
        let mut saved = Vec::with_capacity(total);
        for (i, asset) in assets.iter().enumerate() {
            if cancelled.lock().map_err(|_| lock_error())?.contains(&job_id) {
                return Err("批量处理已取消".into());
            }
            let _ = app.emit(
                "batch-progress",
                BatchProgressEvent {
                    job_id: job_id.clone(),
                    current: i + 1,
                    total,
                    name: asset.name.clone(),
                    progress: (((i as f32) / total as f32) * 100.0).round() as u8,
                },
            );
            let (src, _) = load_linear_f32(Path::new(&asset.original_path), None, params.use_raw_linear)?;
            let processed = apply_processing(&src, &params, sky_fraction);
            let stem = Path::new(&asset.name)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("photo");
            let out_path = dir.join(format!("{stem}_后期.{ext}"));
            match ext {
                "tif" => save_tiff16(&out_path, &processed, false)?,
                "jpg" => {
                    let rgb8 = linear_to_rgb8(&processed);
                    let w = BufWriter::new(fs::File::create(&out_path).map_err(|e| e.to_string())?);
                    JpegEncoder::new_with_quality(w, 95)
                        .encode(rgb8.as_raw(), rgb8.width(), rgb8.height(), image::ExtendedColorType::Rgb8)
                        .map_err(|e| e.to_string())?;
                }
                _ => write_fast_png(&out_path, &processed)?,
            }
            saved.push(out_path.to_string_lossy().into_owned());
        }
        Ok(saved)
    })
    .await
    .map_err(|e| e.to_string())?;
    res
}

#[tauri::command]
pub(crate) async fn export_comparison_collage(
    state: State<'_, Workspace>,
    asset_id: String,
    params: ProcessingParams,
    sky_fraction: f64,
    output_path: String,
    layout: Option<String>,
) -> Result<ExportProcessedResult, String> {
    let asset = state
        .assets
        .lock()
        .map_err(|_| lock_error())?
        .get(&asset_id)
        .cloned()
        .ok_or("照片已关闭")?;
    let (base_arc, _) = get_cached_preview_linear(&state, &asset, params.use_raw_linear).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let start = Instant::now();
        let src = LinearImage {
            width: base_arc.width,
            height: base_arc.height,
            pixels: base_arc.pixels.clone(),
        };
        let proc_img = apply_processing(&src, &ProcessingParams { crop_rect: [0.0, 0.0, 1.0, 1.0], rotate_deg: 0.0, ..params }, sky_fraction);
        let w = src.width as usize;
        let h = src.height as usize;
        let side = layout.as_deref() == Some("sideBySide");
        let (out_w, out_h, pixels) = if side {
            let gap = 4usize;
            let ow = w * 2 + gap;
            let mut px = vec![[0.65f32, 0.85, 0.92]; ow * h];
            for y in 0..h {
                for x in 0..w {
                    px[y * ow + x] = src.pixels[y * w + x];
                    px[y * ow + w + gap + x] = proc_img.pixels[y * w + x];
                }
            }
            (ow as u32, h as u32, px)
        } else {
            let split = w / 2;
            let mut px = vec![[0.0f32; 3]; w * h];
            for y in 0..h {
                for x in 0..w {
                    px[y * w + x] = if (x as isize - split as isize).abs() <= 1 {
                        [0.72, 0.90, 0.96]
                    } else if x < split {
                        src.pixels[y * w + x]
                    } else {
                        proc_img.pixels[y * w + x]
                    };
                }
            }
            (w as u32, h as u32, px)
        };
        let out_img = LinearImage { width: out_w, height: out_h, pixels };
        write_fast_png(Path::new(&output_path), &out_img)?;
        let bytes = fs::metadata(&output_path).map(|m| m.len()).unwrap_or(0);
        Ok(ExportProcessedResult {
            path: output_path,
            width: out_w,
            height: out_h,
            format: "png".into(),
            bytes,
            elapsed_ms: start.elapsed().as_millis() as u64,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oklab_roundtrip_is_accurate() {
        for sample in [
            [0.02, 0.06, 0.14],
            [0.45, 0.28, 0.19],
            [0.85, 0.88, 0.95],
        ] {
            let back = oklab_to_rgb(rgb_to_oklab(sample));
            for c in 0..3 {
                assert!(
                    (sample[c] - back[c]).abs() < 1e-4,
                    "roundtrip mismatch: {sample:?} vs {back:?}"
                );
            }
        }
    }

    #[test]
    fn scnr_removes_excess_green_preserving_luminance() {
        let img = LinearImage {
            width: 4,
            height: 4,
            pixels: vec![[0.2, 0.6, 0.2]; 16],
        };
        let orig_l = lum(img.pixels[0]);
        let out = apply_processing(
            &img,
            &ProcessingParams {
                scnr: 100.0,
                ..Default::default()
            },
            1.0,
        );
        let p = out.pixels[0];
        assert!(p[1] <= 0.5 * (p[0] + p[2]) + 1e-4, "green={}", p[1]);
        assert!((lum(p) - orig_l).abs() < 0.02, "luminance shifted: {} vs {}", lum(p), orig_l);
    }

    #[test]
    fn abe_flattens_light_pollution_gradient() {
        let w = 64u32;
        let h = 48u32;
        let mut pixels = vec![[0.0f32; 3]; (w * h) as usize];
        for y in 0..h {
            for x in 0..w {
                let grad = 0.04 + 0.16 * (x as f32 / w as f32) + 0.12 * (y as f32 / h as f32);
                pixels[(y * w + x) as usize] = [grad * 1.1, grad, grad * 0.85];
            }
        }
        let img = LinearImage { width: w, height: h, pixels };
        let out = apply_processing(
            &img,
            &ProcessingParams {
                light_pollution: 100.0,
                ..Default::default()
            },
            1.0,
        );
        let top_left = out.pixels[0][1];
        let bot_right = out.pixels[(h * w - 1) as usize][1];
        assert!(
            (bot_right - top_left).abs() < 0.05,
            "gradient not flattened: tl={top_left}, br={bot_right}"
        );
    }

    #[test]
    fn wavelet_nlm_denoise_preserves_star_and_blue_sky_without_purple_cast() {
        let w = 64usize;
        let h = 64usize;
        let mut pixels = vec![[0.0f32; 3]; w * h];
        for y in 0..h {
            for x in 0..w {
                let sign_l = if (x + y) % 2 == 0 { 0.018 } else { -0.018 };
                let sign_c = if (x / 2 + y / 2) % 2 == 0 { 0.012 } else { -0.012 };
                let dx = x as f32 - 32.0;
                let dy = y as f32 - 32.0;
                let star = 0.72 * (-(dx * dx + dy * dy) / 2.2).exp();
                pixels[y * w + x] = [
                    (0.025 + sign_l + sign_c + star).max(0.0),
                    (0.050 + sign_l + star).max(0.0),
                    (0.110 + sign_l - sign_c + star).max(0.0),
                ];
            }
        }
        let img = LinearImage {
            width: w as u32,
            height: h as u32,
            pixels,
        };
        let (_, out, metrics) = apply_processing_split(
            &img,
            &ProcessingParams {
                luma_denoise: 75.0,
                chroma_denoise: 90.0,
                star_protect: 88.0,
                ..Default::default()
            },
            1.0,
            |_, _, _| Ok(()),
        )
        .unwrap();
        let peak = lum(out.pixels[32 * w + 32]);
        assert!(peak > 0.65, "star peak blurred too much: {peak}");
        let sky = out.pixels[8 * w + 8];
        assert!(sky[1] > sky[0] && sky[2] > sky[1], "purple shift detected: {sky:?}");
        let bg_diff = (lum(out.pixels[8 * w + 8]) - lum(out.pixels[8 * w + 9])).abs();
        assert!(bg_diff < 0.008, "luma noise not reduced: {bg_diff}");
        assert!(metrics.stars_protected >= 1, "expected at least 1 star peak protected");
        assert!(metrics.noise_reduction_pct > 50.0, "metrics={metrics:?}");
    }

    #[test]
    fn apsc_6scale_nlm_crushes_pink_noise_and_chroma_mottle_keeping_stars() {
        let w = 128usize;
        let h = 128usize;
        let mut pixels = vec![[0.0f32; 3]; w * h];
        for y in 0..h {
            for x in 0..w {
                // Multi-scale pink/blotchy APS-C noise (fine grain + 16px blotches + chroma mottle)
                let xf = x as f32;
                let yf = y as f32;
                let fine = 0.010 * ((xf * 1.9 + yf * 2.3).sin() + (xf * 3.1 - yf * 1.7).cos()) * 0.5;
                let coarse = 0.011 * (xf * 0.25).sin() * (yf * 0.22).cos();
                let blotch_r = 0.012 * ((xf * 0.18 + yf * 0.14).cos());
                let blotch_b = -0.012 * ((xf * 0.16 - yf * 0.21).sin());
                let dx = xf - 64.0;
                let dy = yf - 64.0;
                let star = 0.78 * (-(dx * dx + dy * dy) / 2.6).exp();
                pixels[y * w + x] = [
                    (0.015 + fine + coarse + blotch_r + star).max(0.0),
                    (0.032 + fine + coarse + star).max(0.0),
                    (0.088 + fine + coarse + blotch_b + star).max(0.0),
                ];
            }
        }
        let img = LinearImage {
            width: w as u32,
            height: h as u32,
            pixels,
        };
        let (_, out, metrics) = apply_processing_split(
            &img,
            &ProcessingParams {
                luma_denoise: 75.0,
                chroma_denoise: 90.0,
                hot_pixel_removal: 65.0,
                star_protect: 86.0,
                ..Default::default()
            },
            1.0,
            |_, _, _| Ok(()),
        )
        .unwrap();

        let star_out = lum(out.pixels[64 * w + 64]);
        let star_in = lum(img.pixels[64 * w + 64]);
        assert!(star_out >= star_in * 0.90, "star dimmed: {star_out} vs {star_in}");
        assert!(
            metrics.noise_reduction_pct >= 65.0,
            "luma reduction too low: {}",
            metrics.noise_reduction_pct
        );
        assert!(
            metrics.chroma_reduction_pct >= 75.0,
            "chroma reduction too low: {}",
            metrics.chroma_reduction_pct
        );
    }

    #[test]
    fn cold_and_hot_pixel_filter_cleans_both_polarities() {
        let w = 9usize;
        let h = 9usize;
        let mut pixels = vec![[0.18f32; 3]; w * h];
        pixels[3 * w + 3] = [0.95, 0.95, 0.95]; // hot pixel
        pixels[5 * w + 5] = [0.005, 0.005, 0.005]; // cold pixel
        let out = hot_pixel_pass(&pixels, w, h, 100.0);
        assert!((out[3 * w + 3][1] - 0.18).abs() < 0.01, "hot pixel survived");
        assert!((out[5 * w + 5][1] - 0.18).abs() < 0.01, "cold pixel survived");
    }

    #[test]
    fn protection_mask_ignores_background_shot_noise() {
        let w = 64usize;
        let h = 64usize;
        let mut lab = vec![[0.30f32, -0.01, -0.04]; w * h];
        for y in 0..h {
            for x in 0..w {
                lab[y * w + x][0] += if (x + y) % 2 == 0 { 0.008 } else { -0.008 };
            }
        }
        // Single real star
        for y in 28..=36 {
            for x in 28..=36 {
                let d2 = ((x as f32 - 32.0).powi(2) + (y as f32 - 32.0).powi(2)) / 2.2;
                lab[y * w + x][0] += 0.55 * (-d2).exp();
            }
        }
        let masks = compute_astro_protection_masks(&lab, w, h);
        let unprotected = masks.star_mask.iter().filter(|&&m| m < 0.05).count();
        assert!(
            unprotected as f32 / (w * h) as f32 > 0.96,
            "too many background pixels protected: {}/{}",
            unprotected,
            w * h
        );
        assert!(masks.star_mask[32 * w + 32] > 0.95, "real star not protected");
        assert_eq!(masks.stars_protected, 1);
    }

    #[test]
    fn banding_reduction_removes_horizontal_stripes() {
        let w = 32usize;
        let h = 32usize;
        let mut pixels = vec![[0.08f32; 3]; w * h];
        for y in 0..h {
            let stripe = if y % 2 == 0 { 0.025 } else { -0.025 };
            for x in 0..w {
                pixels[y * w + x] = [0.08 + stripe, 0.08 + stripe, 0.08 + stripe];
            }
        }
        let img = LinearImage {
            width: w as u32,
            height: h as u32,
            pixels,
        };
        let out = apply_processing(
            &img,
            &ProcessingParams {
                banding_reduction: 100.0,
                ..Default::default()
            },
            1.0,
        );
        let diff = (out.pixels[10 * w + 5][1] - out.pixels[11 * w + 5][1]).abs();
        assert!(diff < 0.01, "banding stripe remained: {diff}");
    }

    #[test]
    fn ghs_and_auto_stf_lift_faint_signal() {
        let mut pixels = vec![[0.02f32; 3]; 256];
        for (i, p) in pixels.iter_mut().enumerate() {
            let n = if i % 2 == 0 { 0.003 } else { -0.003 };
            *p = [0.02 + n, 0.02 + n, 0.02 + n];
        }
        let img = LinearImage {
            width: 16,
            height: 16,
            pixels,
        };
        let analysis = analyze_linear_sky(&img, 1.0);
        let stretched = apply_processing(
            &img,
            &ProcessingParams {
                mtf_shadow: analysis.mtf_shadow,
                mtf_midtone: analysis.mtf_midtone,
                ..Default::default()
            },
            1.0,
        );
        let avg = stretched.pixels.iter().map(|p| p[1]).sum::<f32>() / 256.0;
        assert!((avg - 0.18).abs() < 0.04, "auto-stf={avg}");

        let ghs = apply_ghs(0.05, 6.0, 2.0, 0.05);
        assert!(ghs > 0.22 && ghs < 0.95, "ghs={ghs}");
    }

    #[test]
    fn defringe_suppresses_purple_halo() {
        let w = 9usize;
        let h = 9usize;
        let mut pixels = vec![[0.02f32; 3]; w * h];
        pixels[4 * w + 4] = [0.95, 0.95, 0.95];
        pixels[4 * w + 5] = [0.65, 0.15, 0.65];
        let img = LinearImage {
            width: w as u32,
            height: h as u32,
            pixels,
        };
        let out = apply_processing(
            &img,
            &ProcessingParams {
                defringe: 100.0,
                ..Default::default()
            },
            1.0,
        );
        let halo = out.pixels[4 * w + 5];
        assert!(halo[0] - halo[1] < 0.22, "purple halo not suppressed: {halo:?}");
    }

    #[test]
    #[ignore = "Requires real Nikon Z30 APS-C photos under E:\\nikon\\102NZ_30"]
    fn real_nikon_z30_apsc_denoise_benchmark() {
        let scratch = Path::new(r"C:\Users\Administrator\.gemini\antigravity\brain\df43d03c-e76a-4b16-9fa0-65a282092016\scratch");
        let _ = fs::create_dir_all(scratch);

        fn measure_y_cb_cr_scales(img: &LinearImage) -> ([f32; 6], [f32; 6]) {
            let rgb = linear_to_rgb8(img);
            let w = rgb.width() as usize;
            let h = rgb.height() as usize;
            let sky_h = (h * 2) / 3;
            let raw = rgb.as_raw();
            let mut y_arr = vec![0.0f32; w * sky_h];
            let mut c_arr = vec![[0.0f32; 2]; w * sky_h];
            for y in 0..sky_h {
                for x in 0..w {
                    let i = (y * w + x) * 3;
                    let r = raw[i] as f32;
                    let g = raw[i + 1] as f32;
                    let b = raw[i + 2] as f32;
                    let yy = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                    y_arr[y * w + x] = yy;
                    c_arr[y * w + x] = [b - yy, r - yy];
                }
            }
            let radii = [1usize, 2, 4, 8, 16, 32];
            let mut y_stds = [0.0f32; 6];
            let mut c_stds = [0.0f32; 6];
            for (ri, &r) in radii.iter().enumerate() {
                let mut dy = Vec::new();
                let mut dc = Vec::new();
                let step = ((w * sky_h) / 40_000).max(1);
                for y in 0..sky_h {
                    for x in (0..(w - r)).step_by(step) {
                        let i0 = y * w + x;
                        let i1 = i0 + r;
                        let d_l = (y_arr[i0] - y_arr[i1]).abs();
                        if d_l < 15.0 {
                            dy.push(d_l);
                            dc.push((c_arr[i0][0] - c_arr[i1][0]).abs() + (c_arr[i0][1] - c_arr[i1][1]).abs());
                        }
                    }
                }
                y_stds[ri] = (1.4826 * median_f32(&mut dy) * std::f32::consts::FRAC_1_SQRT_2 * 100.0).round() / 100.0;
                c_stds[ri] = (1.4826 * median_f32(&mut dc) * 0.5 * std::f32::consts::FRAC_1_SQRT_2 * 100.0).round() / 100.0;
            }
            (y_stds, c_stds)
        }

        fn star_retention(orig: &LinearImage, denoised: &LinearImage) -> (usize, f32) {
            let w = orig.width as usize;
            let h = orig.height as usize;
            let sky_h = (h * 2) / 3;
            let mut peaks: Vec<(f32, usize)> = Vec::new();
            for y in 2..(sky_h - 2) {
                for x in 2..(w - 2) {
                    let idx = y * w + x;
                    let c = lum(orig.pixels[idx]);
                    if c < 0.22 {
                        continue;
                    }
                    let mut is_max = true;
                    for dy in -1isize..=1 {
                        for dx in -1isize..=1 {
                            if dy == 0 && dx == 0 {
                                continue;
                            }
                            if lum(orig.pixels[((y as isize + dy) as usize) * w + (x as isize + dx) as usize]) > c {
                                is_max = false;
                                break;
                            }
                        }
                        if !is_max {
                            break;
                        }
                    }
                    if is_max {
                        peaks.push((c, idx));
                    }
                }
            }
            peaks.sort_by(|a, b| b.0.total_cmp(&a.0));
            let top = peaks.iter().take(30).collect::<Vec<_>>();
            if top.is_empty() {
                return (0, 100.0);
            }
            let sum_ratio: f32 = top
                .iter()
                .map(|&&(in_l, idx)| (lum(denoised.pixels[idx]) / in_l.max(1e-4)) * 100.0)
                .sum();
            (top.len(), sum_ratio / top.len() as f32)
        }

        fn write_side_by_side(orig: &LinearImage, denoised: &LinearImage, out_path: &Path) {
            let a = linear_to_rgb8(orig);
            let b = linear_to_rgb8(denoised);
            let w = a.width() as usize;
            let h = a.height() as usize;
            let cw = 280.min(w / 2);
            let ch = 220.min(h / 3);
            let x_sky = w / 3;
            let y_sky = h / 6;
            let x_low = w / 3;
            let y_low = (h * 2) / 3;
            let zoom = 2usize;
            let out_w = cw * 2 * zoom + 4;
            let out_h = ch * 2 * zoom + 4;
            let mut canvas = image::RgbImage::new(out_w as u32, out_h as u32);
            for p in canvas.pixels_mut() {
                *p = image::Rgb([220, 235, 242]);
            }
            let blit = |canvas: &mut image::RgbImage, src: &image::RgbImage, sx0: usize, sy0: usize, dx0: usize, dy0: usize| {
                for py in 0..ch {
                    for px in 0..cw {
                        let pix = *src.get_pixel((sx0 + px) as u32, (sy0 + py) as u32);
                        for zy in 0..zoom {
                            for zx in 0..zoom {
                                canvas.put_pixel((dx0 + px * zoom + zx) as u32, (dy0 + py * zoom + zy) as u32, pix);
                            }
                        }
                    }
                }
            };
            blit(&mut canvas, &a, x_sky, y_sky, 0, 0);
            blit(&mut canvas, &b, x_sky, y_sky, cw * zoom + 4, 0);
            blit(&mut canvas, &a, x_low, y_low, 0, ch * zoom + 4);
            blit(&mut canvas, &b, x_low, y_low, cw * zoom + 4, ch * zoom + 4);
            canvas.save(out_path).unwrap();
        }

        let params = ProcessingParams {
            luma_denoise: 75.0,
            chroma_denoise: 90.0,
            hot_pixel_removal: 65.0,
            banding_reduction: 35.0,
            star_protect: 86.0,
            denoise_detail_preserve: 20.0,
            ..Default::default()
        };

        for (label, path_str, raw_linear, out_name) in [
            ("DSC_0251.JPG_2400", r"E:\nikon\102NZ_30\DSC_0251.JPG", false, "apsc_denoise_compare_jpg.png"),
            ("DSC_0253.NEF_RAW2400", r"E:\nikon\102NZ_30\DSC_0253.NEF", true, "apsc_denoise_compare_nef.png"),
        ] {
            let p = Path::new(path_str);
            if !p.is_file() {
                println!("SKIP missing {path_str}");
                continue;
            }
            let (src, used_raw) = load_linear_f32(p, Some(2400), raw_linear).unwrap();
            let (y0, c0) = measure_y_cb_cr_scales(&src);
            let t0 = Instant::now();
            let (_, out, metrics) = apply_processing_split(&src, &params, 0.78, |_, _, _| Ok(())).unwrap();
            let elapsed_ms = t0.elapsed().as_millis();
            let (y1, c1) = measure_y_cb_cr_scales(&out);
            let (n_stars, retention) = star_retention(&src, &out);
            println!("=== {label} ({}x{}, used_raw={used_raw}) elapsed={elapsed_ms} ms ===", src.width, src.height);
            println!("Metrics: {metrics:?}");
            println!("Y  noise (r=1,2,4,8,16,32) BEFORE={y0:?} -> AFTER={y1:?}");
            println!("CbCr noise (r=1,2,4,8,16,32) BEFORE={c0:?} -> AFTER={c1:?}");
            println!("Top {n_stars} star peak avg retention = {retention:.2}%");
            write_side_by_side(&src, &out, &scratch.join(out_name));
        }
    }

    #[test]
    fn dbe_tps_removes_linear_and_radial_gradient() {
        let w = 80usize;
        let h = 60usize;
        let mut pixels = vec![[0.0f32; 3]; w * h];
        for y in 0..h {
            for x in 0..w {
                let fx = x as f32 / w as f32;
                let fy = y as f32 / h as f32;
                let r2 = (fx - 0.5).powi(2) + (fy - 0.5).powi(2);
                let g = 0.05 + 0.14 * fx + 0.10 * fy + 0.12 * (-r2 * 5.0).exp();
                pixels[y * w + x] = [g * 1.1, g, g * 0.9];
            }
        }
        let samples = auto_generate_dbe_samples(
            &LinearImage { width: w as u32, height: h as u32, pixels: pixels.clone() },
            1.0,
            6,
            5,
        );
        assert!(samples.len() >= 12);
        let mut out = pixels.clone();
        compute_and_apply_dbe_tps(&mut out, w, h, 1.0, &samples, 100.0, 20.0, "subtract").unwrap();
        let spread = |arr: &[[f32; 3]]| {
            let mut vals: Vec<f32> = arr.iter().step_by(7).map(|p| p[1]).collect();
            vals.sort_by(|a, b| a.total_cmp(b));
            vals[(vals.len() * 9) / 10] - vals[vals.len() / 10]
        };
        assert!(spread(&out) < spread(&pixels) * 0.35, "before={}, after={}", spread(&pixels), spread(&out));
    }

    #[test]
    fn starless_separation_preserves_flux_sum() {
        let w = 32usize;
        let h = 32usize;
        let mut pixels = vec![[0.08f32; 3]; w * h];
        let mut mask = vec![0.0f32; w * h];
        for y in 14..=18 {
            for x in 14..=18 {
                let d2 = ((x as f32 - 16.0).powi(2) + (y as f32 - 16.0).powi(2)) as f32;
                let s = 0.7 * (-d2 / 2.0).exp();
                pixels[y * w + x] = [0.08 + s, 0.08 + s * 0.9, 0.08 + s * 0.8];
                mask[y * w + x] = (-d2 / 2.5).exp();
            }
        }
        let mut starless = pixels.clone();
        apply_starless_enhancement(&mut starless, w, h, &mask, 0.0, 0.0, "starless");
        let mut stars_only = pixels.clone();
        apply_starless_enhancement(&mut stars_only, w, h, &mask, 0.0, 0.0, "starsOnly");
        assert!(starless[16 * w + 16][0] < 0.2, "starless center should drop: {}", starless[16 * w + 16][0]);
        assert!(stars_only[16 * w + 16][0] > 0.5, "stars_only center should keep star: {}", stars_only[16 * w + 16][0]);
        assert!(stars_only[2 * w + 2][0] < 0.02, "stars_only bg should be black");
        let recon = starless[16 * w + 16][0] + stars_only[16 * w + 16][0];
        assert!((recon - pixels[16 * w + 16][0]).abs() < 0.02);
    }

    #[test]
    fn monotone_curve_lut_is_monotonic_and_accurate() {
        let lut = build_monotone_curve_lut(&[[0.0, 0.0], [0.25, 0.42], [0.75, 0.88], [1.0, 1.0]]);
        assert!((lut[0] - 0.0).abs() < 1e-4);
        assert!((lut[255] - 1.0).abs() < 1e-4);
        assert!(lut[64] > 0.38 && lut[64] < 0.46, "mid-low={}", lut[64]);
        for i in 1..256 {
            assert!(lut[i] + 1e-5 >= lut[i - 1], "non-monotonic at {i}: {} < {}", lut[i], lut[i - 1]);
        }
    }

    #[test]
    fn vignette_and_crop_transform_bounds() {
        let mut px = vec![[0.4f32; 3]; 40 * 30];
        apply_vignette(&mut px, 40, 30, 80.0, 40.0);
        assert!(px[0][0] > px[15 * 40 + 20][0] + 0.08);
        let cropped = apply_rotate_and_crop(
            LinearImage { width: 40, height: 30, pixels: px },
            2.0,
            [0.1, 0.1, 0.9, 0.9],
        );
        assert_eq!((cropped.width, cropped.height), (32, 24));
    }
}
