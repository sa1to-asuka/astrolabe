//! Native Rust astrophotography multi-frame calibration, star alignment, drizzle, and stacking engine.
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{Arc, Mutex},
    time::Instant,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State};
use uuid::Uuid;
use crate::{
    imaging::{load_linear_f32, register_generated_asset, LinearImage},
    models::*,
    runtime::lock_error,
};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StackRequest {
    pub(crate) job_id: String,
    pub(crate) light_ids: Vec<String>,
    #[serde(default)]
    pub(crate) dark_ids: Vec<String>,
    #[serde(default)]
    pub(crate) flat_ids: Vec<String>,
    #[serde(default)]
    pub(crate) bias_ids: Vec<String>,
    #[serde(default = "default_method")]
    pub(crate) method: String,
    #[serde(default = "default_sigma")]
    pub(crate) sigma_low: f32,
    #[serde(default = "default_sigma")]
    pub(crate) sigma_high: f32,
    #[serde(default = "default_true")]
    pub(crate) align_stars: bool,
    #[serde(default)]
    pub(crate) drizzle_2x: bool,
    #[serde(default = "default_sky_fraction")]
    pub(crate) sky_fraction: f64,
    #[serde(default = "default_true")]
    pub(crate) use_raw_linear: bool,
    #[serde(default)]
    pub(crate) full_resolution: bool,
}

fn default_method() -> String {
    "winsorized".into()
}
fn default_sigma() -> f32 {
    2.5
}
fn default_true() -> bool {
    true
}
fn default_sky_fraction() -> f64 {
    1.0
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FrameAlignmentReport {
    pub(crate) asset_id: String,
    pub(crate) name: String,
    pub(crate) accepted: bool,
    pub(crate) is_reference: bool,
    pub(crate) matched_stars: usize,
    pub(crate) dx_px: f64,
    pub(crate) dy_px: f64,
    pub(crate) rotation_deg: f64,
    pub(crate) rms_px: f64,
    pub(crate) reason: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StackResult {
    pub(crate) asset: ImageAsset,
    pub(crate) method: String,
    pub(crate) frames_total: usize,
    pub(crate) frames_accepted: usize,
    pub(crate) frames_rejected: usize,
    pub(crate) average_rms_px: f64,
    pub(crate) used_raw_linear: bool,
    pub(crate) elapsed_ms: u64,
    pub(crate) reports: Vec<FrameAlignmentReport>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StackProgressEvent {
    job_id: String,
    stage: String,
    message: String,
    progress: u8,
    current_frame: usize,
    total_frames: usize,
    elapsed_ms: u64,
}

fn emit_stack(
    app: &tauri::AppHandle,
    job_id: &str,
    stage: &str,
    message: &str,
    progress: u8,
    current_frame: usize,
    total_frames: usize,
    start: Instant,
) {
    let _ = app.emit(
        "stack-progress",
        StackProgressEvent {
            job_id: job_id.to_owned(),
            stage: stage.to_owned(),
            message: message.to_owned(),
            progress,
            current_frame,
            total_frames,
            elapsed_ms: start.elapsed().as_millis() as u64,
        },
    );
}

fn check_cancelled(cancelled: &Arc<Mutex<HashSet<String>>>, job_id: &str) -> Result<(), String> {
    if cancelled
        .lock()
        .map_err(|_| lock_error())?
        .contains(job_id)
    {
        Err("堆栈任务已取消".into())
    } else {
        Ok(())
    }
}

#[derive(Clone, Copy, Debug)]
struct StarPoint {
    x: f64,
    y: f64,
    flux: f64,
}

/// Affine mapping from Reference coordinates (rx, ry) -> Target coordinates (tx, ty).
#[derive(Clone, Copy, Debug)]
struct Transform2D {
    a: f64,
    b: f64,
    tx: f64,
    c: f64,
    d: f64,
    ty: f64,
}

impl Transform2D {
    fn identity() -> Self {
        Self {
            a: 1.0,
            b: 0.0,
            tx: 0.0,
            c: 0.0,
            d: 1.0,
            ty: 0.0,
        }
    }

    #[inline]
    fn apply(&self, x: f64, y: f64) -> (f64, f64) {
        (
            self.a * x + self.b * y + self.tx,
            self.c * x + self.d * y + self.ty,
        )
    }

    fn rotation_deg(&self) -> f64 {
        self.c.atan2(self.a).to_degrees()
    }
}

fn median_f32_inplace(vals: &mut [f32]) -> f32 {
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

fn median_stack_frames(frames: &[LinearImage], w: u32, h: u32) -> LinearImage {
    let n = frames.len();
    if n == 1 {
        return frames[0].clone();
    }
    let len = (w as usize) * (h as usize);
    let mut pixels = vec![[0.0f32; 3]; len];
    pixels.par_iter_mut().enumerate().for_each(|(idx, out)| {
        let mut buf = [0.0f32; 64];
        for c in 0..3 {
            if n <= 64 {
                for (fi, frame) in frames.iter().enumerate() {
                    buf[fi] = frame.pixels[idx][c];
                }
                out[c] = median_f32_inplace(&mut buf[..n]);
            } else {
                let mut vec: Vec<f32> = frames.iter().map(|f| f.pixels[idx][c]).collect();
                out[c] = median_f32_inplace(&mut vec);
            }
        }
    });
    LinearImage {
        width: w,
        height: h,
        pixels,
    }
}

fn detect_stars(img: &LinearImage, sky_fraction: f64) -> Vec<StarPoint> {
    let w = img.width as usize;
    let h = img.height as usize;
    if w < 32 || h < 32 {
        return Vec::new();
    }
    let sky_h = ((h as f64) * sky_fraction.clamp(0.3, 1.0)).round() as usize;
    let sky_h = sky_h.min(h).max(32);

    let lum: Vec<f32> = img
        .pixels
        .par_iter()
        .map(|p| 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2])
        .collect();

    // Sample sky background median & MAD on an evenly spaced grid
    let step_x = (w / 32).max(2);
    let step_y = (sky_h / 32).max(2);
    let mut bg_samples = Vec::with_capacity(1200);
    for y in (4..sky_h.saturating_sub(4)).step_by(step_y) {
        for x in (4..w.saturating_sub(4)).step_by(step_x) {
            bg_samples.push(lum[y * w + x]);
        }
    }
    let bg = median_f32_inplace(&mut bg_samples);
    let mut devs: Vec<f32> = bg_samples.iter().map(|&v| (v - bg).abs()).collect();
    let mad = median_f32_inplace(&mut devs);
    let sigma = (1.4826 * mad).max(1e-4);
    let peak_thresh = bg + 5.5 * sigma;
    let neighbor_thresh = bg + 1.8 * sigma;

    let margin = 10usize;
    let y_end = sky_h.saturating_sub(margin);
    let x_end = w.saturating_sub(margin);
    if y_end <= margin || x_end <= margin {
        return Vec::new();
    }

    let mut stars: Vec<StarPoint> = (margin..y_end)
        .into_par_iter()
        .flat_map_iter(|y| {
            let mut row_stars = Vec::new();
            for x in margin..x_end {
                let c = lum[y * w + x];
                if c <= peak_thresh {
                    continue;
                }
                // Check 4-neighbor support to reject single-pixel hot pixels
                let support = [
                    lum[(y - 1) * w + x],
                    lum[(y + 1) * w + x],
                    lum[y * w + x - 1],
                    lum[y * w + x + 1],
                ]
                .into_iter()
                .filter(|&v| v > neighbor_thresh)
                .count();
                if support < 2 {
                    continue;
                }
                // Local maximum in 5x5 window
                let mut is_max = true;
                'win: for dy in -2isize..=2 {
                    for dx in -2isize..=2 {
                        if dy == 0 && dx == 0 {
                            continue;
                        }
                        let ny = (y as isize + dy) as usize;
                        let nx = (x as isize + dx) as usize;
                        let nv = lum[ny * w + nx];
                        if nv > c || (nv == c && (ny < y || (ny == y && nx < x))) {
                            is_max = false;
                            break 'win;
                        }
                    }
                }
                if !is_max {
                    continue;
                }
                // Sub-pixel intensity-weighted centroid in 5x5 window
                let mut sum_w = 0.0f64;
                let mut sum_x = 0.0f64;
                let mut sum_y = 0.0f64;
                for dy in -2isize..=2 {
                    for dx in -2isize..=2 {
                        let ny = (y as isize + dy) as usize;
                        let nx = (x as isize + dx) as usize;
                        let wv = ((lum[ny * w + nx] - bg) as f64).max(0.0);
                        sum_w += wv;
                        sum_x += wv * (nx as f64);
                        sum_y += wv * (ny as f64);
                    }
                }
                if sum_w > 0.0 {
                    row_stars.push(StarPoint {
                        x: sum_x / sum_w,
                        y: sum_y / sum_w,
                        flux: sum_w,
                    });
                }
            }
            row_stars
        })
        .collect();

    stars.sort_by(|a, b| b.flux.total_cmp(&a.flux));
    stars.truncate(120);
    stars
}

#[derive(Clone, Copy)]
struct Triangle {
    r1: f64, // b / a
    r2: f64, // c / a
    a_len: f64,
    // Indices into star slice ordered opposite to longest, middle, shortest sides
    v_long: usize,
    v_mid: usize,
    v_short: usize,
}

fn build_triangles(stars: &[StarPoint], limit: usize) -> Vec<Triangle> {
    let n = stars.len().min(limit);
    let mut tris = Vec::new();
    for i in 0..n {
        for j in (i + 1)..n {
            for k in (j + 1)..n {
                let dij = ((stars[i].x - stars[j].x).powi(2) + (stars[i].y - stars[j].y).powi(2)).sqrt();
                let djk = ((stars[j].x - stars[k].x).powi(2) + (stars[j].y - stars[k].y).powi(2)).sqrt();
                let dki = ((stars[k].x - stars[i].x).powi(2) + (stars[k].y - stars[i].y).powi(2)).sqrt();
                // Side opposite i is djk, opposite j is dki, opposite k is dij
                let mut sides = [(djk, i), (dki, j), (dij, k)];
                sides.sort_by(|x, y| y.0.total_cmp(&x.0));
                let a = sides[0].0;
                let b = sides[1].0;
                let c = sides[2].0;
                if a < 22.0 || c / a < 0.14 || (b - c).abs() / a < 0.025 || (a - b).abs() / a < 0.025 {
                    continue;
                }
                tris.push(Triangle {
                    r1: b / a,
                    r2: c / a,
                    a_len: a,
                    v_long: sides[0].1,
                    v_mid: sides[1].1,
                    v_short: sides[2].1,
                });
            }
        }
    }
    tris.sort_by(|x, y| x.r1.total_cmp(&y.r1));
    tris
}

fn fit_similarity(pairs: &[(StarPoint, StarPoint)]) -> Option<Transform2D> {
    let n = pairs.len();
    if n < 2 {
        return None;
    }
    let mut rxm = 0.0;
    let mut rym = 0.0;
    let mut txm = 0.0;
    let mut tym = 0.0;
    for (r, t) in pairs {
        rxm += r.x;
        rym += r.y;
        txm += t.x;
        tym += t.y;
    }
    rxm /= n as f64;
    rym /= n as f64;
    txm /= n as f64;
    tym /= n as f64;

    let mut denom = 0.0;
    let mut num_a = 0.0;
    let mut num_c = 0.0;
    for (r, t) in pairs {
        let xr = r.x - rxm;
        let yr = r.y - rym;
        let xt = t.x - txm;
        let yt = t.y - tym;
        denom += xr * xr + yr * yr;
        num_a += xr * xt + yr * yt;
        num_c += xr * yt - yr * xt;
    }
    if denom < 1e-6 {
        return None;
    }
    let a = num_a / denom;
    let c = num_c / denom;
    let scale = (a * a + c * c).sqrt();
    if !(0.85..=1.18).contains(&scale) {
        return None;
    }
    let tx = txm - (a * rxm - c * rym);
    let ty = tym - (c * rxm + a * rym);
    Some(Transform2D {
        a,
        b: -c,
        tx,
        c,
        d: a,
        ty,
    })
}

fn solve_3x3(mut m: [[f64; 4]; 3]) -> Option<[f64; 3]> {
    for col in 0..3 {
        let mut pivot = col;
        for row in (col + 1)..3 {
            if m[row][col].abs() > m[pivot][col].abs() {
                pivot = row;
            }
        }
        m.swap(col, pivot);
        let div = m[col][col];
        if div.abs() < 1e-12 {
            return None;
        }
        for k in col..4 {
            m[col][k] /= div;
        }
        for row in 0..3 {
            if row == col {
                continue;
            }
            let factor = m[row][col];
            for k in col..4 {
                m[row][k] -= factor * m[col][k];
            }
        }
    }
    Some([m[0][3], m[1][3], m[2][3]])
}

fn fit_affine(pairs: &[(StarPoint, StarPoint)]) -> Option<Transform2D> {
    if pairs.len() < 6 {
        return fit_similarity(pairs);
    }
    let mut sx = [[0.0f64; 4]; 3];
    let mut sy = [[0.0f64; 4]; 3];
    for (r, t) in pairs {
        let v = [r.x, r.y, 1.0];
        for i in 0..3 {
            for j in 0..3 {
                sx[i][j] += v[i] * v[j];
                sy[i][j] += v[i] * v[j];
            }
            sx[i][3] += v[i] * t.x;
            sy[i][3] += v[i] * t.y;
        }
    }
    let cx = solve_3x3(sx)?;
    let cy = solve_3x3(sy)?;
    let det = cx[0] * cy[1] - cx[1] * cy[0];
    if !(0.78..=1.25).contains(&det) {
        return fit_similarity(pairs);
    }
    Some(Transform2D {
        a: cx[0],
        b: cx[1],
        tx: cx[2],
        c: cy[0],
        d: cy[1],
        ty: cy[2],
    })
}

fn estimate_alignment(
    ref_stars: &[StarPoint],
    tgt_stars: &[StarPoint],
    width: u32,
    height: u32,
) -> Result<(Transform2D, usize, f64), String> {
    if ref_stars.len() < 6 || tgt_stars.len() < 6 {
        return Err("可用星点少于 6 颗，无法配准".into());
    }
    let ref_tris = build_triangles(ref_stars, 30);
    let tgt_tris = build_triangles(tgt_stars, 30);
    if ref_tris.is_empty() || tgt_tris.is_empty() {
        return Err("未能构成有效的星点几何三角形".into());
    }

    let tol = 0.015;
    let mut votes: HashMap<(usize, usize), usize> = HashMap::new();
    let mut r_start = 0usize;
    for tt in &tgt_tris {
        while r_start < ref_tris.len() && ref_tris[r_start].r1 < tt.r1 - tol {
            r_start += 1;
        }
        for rt in &ref_tris[r_start..] {
            if rt.r1 > tt.r1 + tol {
                break;
            }
            if (rt.r2 - tt.r2).abs() <= tol {
                let scale = tt.a_len / rt.a_len;
                if (0.94..=1.06).contains(&scale) {
                    *votes.entry((rt.v_long, tt.v_long)).or_insert(0) += 1;
                    *votes.entry((rt.v_mid, tt.v_mid)).or_insert(0) += 1;
                    *votes.entry((rt.v_short, tt.v_short)).or_insert(0) += 1;
                }
            }
        }
    }

    let mut ranked: Vec<((usize, usize), usize)> = votes.into_iter().collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1));
    ranked.truncate(70);
    if ranked.len() < 4 {
        return Err("星点三角匹配不足".into());
    }

    let thresh = 2.6 * (width.max(height) as f64 / 1600.0).max(1.0);
    let mut best_inliers: Vec<(StarPoint, StarPoint)> = Vec::new();
    let mut best_err_sum = f64::INFINITY;

    let max_pairs = ranked.len().min(32);
    for i in 0..max_pairs {
        for j in (i + 1)..max_pairs {
            let (r1_idx, t1_idx) = ranked[i].0;
            let (r2_idx, t2_idx) = ranked[j].0;
            if r1_idx == r2_idx || t1_idx == t2_idx {
                continue;
            }
            let Some(model) = fit_similarity(&[
                (ref_stars[r1_idx], tgt_stars[t1_idx]),
                (ref_stars[r2_idx], tgt_stars[t2_idx]),
            ]) else {
                continue;
            };
            let mut inliers = Vec::new();
            let mut err_sum = 0.0;
            // Match each reference star to nearest target star under candidate model
            let mut used_tgt = vec![false; tgt_stars.len()];
            for &r_star in ref_stars {
                let (px, py) = model.apply(r_star.x, r_star.y);
                let mut best_ti = None;
                let mut best_d2 = thresh * thresh;
                for (ti, t_star) in tgt_stars.iter().enumerate() {
                    if used_tgt[ti] {
                        continue;
                    }
                    let d2 = (px - t_star.x).powi(2) + (py - t_star.y).powi(2);
                    if d2 < best_d2 {
                        best_d2 = d2;
                        best_ti = Some(ti);
                    }
                }
                if let Some(ti) = best_ti {
                    used_tgt[ti] = true;
                    inliers.push((r_star, tgt_stars[ti]));
                    err_sum += best_d2;
                }
            }
            if inliers.len() > best_inliers.len()
                || (inliers.len() == best_inliers.len() && err_sum < best_err_sum)
            {
                best_inliers = inliers;
                best_err_sum = err_sum;
            }
        }
    }

    if best_inliers.len() < 4 {
        return Err(format!("星点配准内点不足（仅 {} 颗）", best_inliers.len()));
    }
    let refined = fit_affine(&best_inliers).ok_or("星点变换拟合奇异")?;

    // Re-collect inliers with refined model
    let mut final_inliers = Vec::new();
    let mut sq_sum = 0.0;
    let mut used_tgt = vec![false; tgt_stars.len()];
    for &r_star in ref_stars {
        let (px, py) = refined.apply(r_star.x, r_star.y);
        let mut best_ti = None;
        let mut best_d2 = thresh * thresh;
        for (ti, t_star) in tgt_stars.iter().enumerate() {
            if used_tgt[ti] {
                continue;
            }
            let d2 = (px - t_star.x).powi(2) + (py - t_star.y).powi(2);
            if d2 < best_d2 {
                best_d2 = d2;
                best_ti = Some(ti);
            }
        }
        if let Some(ti) = best_ti {
            used_tgt[ti] = true;
            final_inliers.push((r_star, tgt_stars[ti]));
            sq_sum += best_d2;
        }
    }
    let final_model = fit_affine(&final_inliers).unwrap_or(refined);
    let rms = (sq_sum / final_inliers.len().max(1) as f64).sqrt();
    if final_inliers.len() < 4 || rms > 4.5 {
        return Err(format!(
            "配准残差过大（{} 星, RMS {:.2} px）",
            final_inliers.len(),
            rms
        ));
    }
    Ok((final_model, final_inliers.len(), rms))
}

fn warp_frame(
    img: &LinearImage,
    transform: Transform2D,
    out_w: u32,
    out_h: u32,
    scale_factor: f64,
    drizzle: bool,
) -> (Vec<[f32; 3]>, Vec<u8>) {
    let sw = img.width as usize;
    let sh = img.height as usize;
    let dw = out_w as usize;
    let dh = out_h as usize;
    let mut out_px = vec![[0.0f32; 3]; dw * dh];
    let mut valid = vec![0u8; dw * dh];

    out_px
        .par_chunks_mut(dw)
        .zip(valid.par_chunks_mut(dw))
        .enumerate()
        .for_each(|(oy, (row_out, row_valid))| {
            let ry = (oy as f64 + 0.5) / scale_factor - 0.5;
            for ox in 0..dw {
                let rx = (ox as f64 + 0.5) / scale_factor - 0.5;
                let (tx, ty) = transform.apply(rx, ry);
                if drizzle {
                    // Area-weighted drizzle drop gather (pixfrac = 0.72)
                    let half = 0.36;
                    let x0 = (tx - half).floor() as isize;
                    let x1 = (tx + half).ceil() as isize;
                    let y0 = (ty - half).floor() as isize;
                    let y1 = (ty + half).ceil() as isize;
                    let mut sum = [0.0f32; 3];
                    let mut wsum = 0.0f32;
                    for iy in y0..=y1 {
                        if iy < 0 || iy >= sh as isize {
                            continue;
                        }
                        let wy = (0.5 + half - (ty - iy as f64).abs()).clamp(0.0, 1.0) as f32;
                        if wy <= 0.0 {
                            continue;
                        }
                        for ix in x0..=x1 {
                            if ix < 0 || ix >= sw as isize {
                                continue;
                            }
                            let wx = (0.5 + half - (tx - ix as f64).abs()).clamp(0.0, 1.0) as f32;
                            let w = wx * wy;
                            if w > 0.0 {
                                let p = img.pixels[(iy as usize) * sw + (ix as usize)];
                                sum[0] += p[0] * w;
                                sum[1] += p[1] * w;
                                sum[2] += p[2] * w;
                                wsum += w;
                            }
                        }
                    }
                    if wsum > 0.0 {
                        row_out[ox] = [sum[0] / wsum, sum[1] / wsum, sum[2] / wsum];
                        row_valid[ox] = 1;
                    }
                } else {
                    if tx < 0.0 || ty < 0.0 || tx > (sw - 1) as f64 || ty > (sh - 1) as f64 {
                        continue;
                    }
                    let x0 = tx.floor() as usize;
                    let y0 = ty.floor() as usize;
                    let x1 = (x0 + 1).min(sw - 1);
                    let y1 = (y0 + 1).min(sh - 1);
                    let fx = (tx - x0 as f64) as f32;
                    let fy = (ty - y0 as f64) as f32;
                    let p00 = img.pixels[y0 * sw + x0];
                    let p10 = img.pixels[y0 * sw + x1];
                    let p01 = img.pixels[y1 * sw + x0];
                    let p11 = img.pixels[y1 * sw + x1];
                    let mut c = [0.0f32; 3];
                    for k in 0..3 {
                        let top = p00[k] * (1.0 - fx) + p10[k] * fx;
                        let bot = p01[k] * (1.0 - fx) + p11[k] * fx;
                        c[k] = top * (1.0 - fy) + bot * fy;
                    }
                    row_out[ox] = c;
                    row_valid[ox] = 1;
                }
            }
        });

    (out_px, valid)
}

fn estimate_channel_medians(pixels: &[[f32; 3]], valid: &[u8], w: usize, h: usize) -> [f32; 3] {
    let step_x = (w / 32).max(1);
    let step_y = (h / 32).max(1);
    let mut ch = [Vec::new(), Vec::new(), Vec::new()];
    for y in (0..h).step_by(step_y) {
        for x in (0..w).step_by(step_x) {
            let idx = y * w + x;
            if valid[idx] == 1 {
                let p = pixels[idx];
                ch[0].push(p[0]);
                ch[1].push(p[1]);
                ch[2].push(p[2]);
            }
        }
    }
    [
        median_f32_inplace(&mut ch[0]),
        median_f32_inplace(&mut ch[1]),
        median_f32_inplace(&mut ch[2]),
    ]
}

fn integrate_pixels(
    warped: &[(Vec<[f32; 3]>, Vec<u8>)],
    out_w: u32,
    out_h: u32,
    method: &str,
    sigma_low: f32,
    sigma_high: f32,
) -> LinearImage {
    let len = (out_w as usize) * (out_h as usize);
    let mut out = vec![[0.0f32; 3]; len];
    let n_frames = warped.len();

    out.par_iter_mut().enumerate().for_each(|(idx, dst)| {
        let mut samples = Vec::with_capacity(n_frames);
        for c in 0..3 {
            samples.clear();
            for (px, mask) in warped {
                if mask[idx] == 1 {
                    samples.push(px[idx][c]);
                }
            }
            let k = samples.len();
            if k == 0 {
                dst[c] = 0.0;
                continue;
            }
            if k == 1 {
                dst[c] = samples[0];
                continue;
            }
            dst[c] = match method {
                "mean" => samples.iter().sum::<f32>() / k as f32,
                "maximum" => samples.iter().copied().fold(0.0f32, f32::max),
                "median" => median_f32_inplace(&mut samples),
                "sigmaClip" => {
                    if k < 3 {
                        samples.iter().sum::<f32>() / k as f32
                    } else {
                        let mut active = samples.clone();
                        for _ in 0..2 {
                            let n = active.len() as f32;
                            let mean = active.iter().sum::<f32>() / n;
                            let var = active.iter().map(|&v| (v - mean).powi(2)).sum::<f32>() / n;
                            let std = var.sqrt().max(1e-6);
                            let lo = mean - sigma_low * std;
                            let hi = mean + sigma_high * std;
                            let filtered: Vec<f32> = active
                                .iter()
                                .copied()
                                .filter(|&v| v >= lo && v <= hi)
                                .collect();
                            if filtered.len() >= 2 {
                                active = filtered;
                            } else {
                                break;
                            }
                        }
                        active.iter().sum::<f32>() / active.len() as f32
                    }
                }
                _ => {
                    // Winsorized Sigma Clipping (default)
                    if k < 3 {
                        samples.iter().sum::<f32>() / k as f32
                    } else {
                        let mut work = samples.clone();
                        for _ in 0..2 {
                            let mut sorted = work.clone();
                            let med = median_f32_inplace(&mut sorted);
                            let mut devs: Vec<f32> = work.iter().map(|&v| (v - med).abs()).collect();
                            let mad = median_f32_inplace(&mut devs);
                            let sigma = (1.4826 * mad).max(1e-6);
                            let lo = med - sigma_low * sigma;
                            let hi = med + sigma_high * sigma;
                            for v in &mut work {
                                if *v < lo {
                                    *v = lo;
                                } else if *v > hi {
                                    *v = hi;
                                }
                            }
                        }
                        work.iter().sum::<f32>() / work.len() as f32
                    }
                }
            };
        }
    });

    LinearImage {
        width: out_w,
        height: out_h,
        pixels: out,
    }
}

fn calibrate_light(
    light: &mut LinearImage,
    bias: Option<&LinearImage>,
    dark: Option<&LinearImage>,
    flat: Option<&LinearImage>,
) {
    light.pixels.par_iter_mut().enumerate().for_each(|(i, p)| {
        for c in 0..3 {
            let mut v = p[c];
            if let Some(b) = bias {
                v -= b.pixels[i][c];
            }
            if let Some(d) = dark {
                v -= d.pixels[i][c];
            }
            v = v.max(0.0);
            if let Some(f) = flat {
                v /= f.pixels[i][c].max(0.05);
            }
            p[c] = v.clamp(0.0, 2.0);
        }
    });
}

fn build_master_calibration(
    assets: &[ImageAsset],
    max_edge: Option<u32>,
    use_raw_linear: bool,
    ref_w: u32,
    ref_h: u32,
    kind: &str,
) -> Result<Option<LinearImage>, String> {
    if assets.is_empty() {
        return Ok(None);
    }
    let mut loaded = Vec::with_capacity(assets.len());
    for item in assets {
        let (img, _) = load_linear_f32(Path::new(&item.original_path), max_edge, use_raw_linear)?;
        if img.width != ref_w || img.height != ref_h {
            return Err(format!(
                "{kind}「{}」尺寸 ({}×{}) 与亮场 ({}×{}) 不一致",
                item.name, img.width, img.height, ref_w, ref_h
            ));
        }
        loaded.push(img);
    }
    Ok(Some(median_stack_frames(&loaded, ref_w, ref_h)))
}

fn run_stacking(
    app: tauri::AppHandle,
    workspace: &Workspace,
    req: StackRequest,
    lights: Vec<ImageAsset>,
    darks: Vec<ImageAsset>,
    flats: Vec<ImageAsset>,
    biases: Vec<ImageAsset>,
) -> Result<StackResult, String> {
    let start = Instant::now();
    let total = lights.len();
    let max_edge = if req.full_resolution { None } else { Some(2400) };
    let sigma_low = req.sigma_low.clamp(1.0, 5.0);
    let sigma_high = req.sigma_high.clamp(1.0, 5.0);

    emit_stack(
        &app,
        &req.job_id,
        "decoding",
        "正在解码参考亮场…",
        4,
        0,
        total,
        start,
    );
    check_cancelled(&workspace.cancelled, &req.job_id)?;

    let (mut ref_img, mut any_raw_linear) =
        load_linear_f32(Path::new(&lights[0].original_path), max_edge, req.use_raw_linear)?;
    let (rw, rh) = (ref_img.width, ref_img.height);

    // Master calibration frames
    let master_bias = if !biases.is_empty() {
        emit_stack(&app, &req.job_id, "calibrating", "正在合成主偏置场 (Master Bias)…", 8, 0, total, start);
        build_master_calibration(&biases, max_edge, req.use_raw_linear, rw, rh, "偏置场")?
    } else {
        None
    };
    check_cancelled(&workspace.cancelled, &req.job_id)?;

    let mut master_dark = if !darks.is_empty() {
        emit_stack(&app, &req.job_id, "calibrating", "正在合成主暗场 (Master Dark)…", 12, 0, total, start);
        build_master_calibration(&darks, max_edge, req.use_raw_linear, rw, rh, "暗场")?
    } else {
        None
    };
    if let (Some(dark), Some(bias)) = (master_dark.as_mut(), master_bias.as_ref()) {
        dark.pixels.par_iter_mut().enumerate().for_each(|(i, p)| {
            for c in 0..3 {
                p[c] = (p[c] - bias.pixels[i][c]).max(0.0);
            }
        });
    }
    check_cancelled(&workspace.cancelled, &req.job_id)?;

    let mut master_flat = if !flats.is_empty() {
        emit_stack(&app, &req.job_id, "calibrating", "正在合成主平场并归一化 (Master Flat)…", 16, 0, total, start);
        build_master_calibration(&flats, max_edge, req.use_raw_linear, rw, rh, "平场")?
    } else {
        None
    };
    if let Some(flat) = master_flat.as_mut() {
        if let Some(bias) = master_bias.as_ref() {
            flat.pixels.par_iter_mut().enumerate().for_each(|(i, p)| {
                for c in 0..3 {
                    p[c] = (p[c] - bias.pixels[i][c]).max(0.0);
                }
            });
        }
        let full_valid = vec![1u8; flat.pixels.len()];
        let med = estimate_channel_medians(&flat.pixels, &full_valid, rw as usize, rh as usize);
        flat.pixels.par_iter_mut().for_each(|p| {
            for c in 0..3 {
                let norm = med[c].max(1e-4);
                p[c] = (p[c] / norm).max(0.05);
            }
        });
    }

    calibrate_light(
        &mut ref_img,
        master_bias.as_ref(),
        master_dark.as_ref(),
        master_flat.as_ref(),
    );

    let ref_stars = if req.align_stars {
        emit_stack(&app, &req.job_id, "detecting", "正在提取参考帧星点特征…", 20, 1, total, start);
        detect_stars(&ref_img, req.sky_fraction)
    } else {
        Vec::new()
    };

    let drizzle_scale = if req.drizzle_2x {
        let target_long = (rw.max(rh) * 2).min(4800) as f64;
        (target_long / rw.max(rh) as f64).max(1.0)
    } else {
        1.0
    };
    let out_w = ((rw as f64) * drizzle_scale).round() as u32;
    let out_h = ((rh as f64) * drizzle_scale).round() as u32;

    let mut warped_frames = Vec::new();
    let (ref_warped, ref_mask) = warp_frame(
        &ref_img,
        Transform2D::identity(),
        out_w,
        out_h,
        drizzle_scale,
        req.drizzle_2x && drizzle_scale > 1.05,
    );
    let ref_bg = estimate_channel_medians(&ref_warped, &ref_mask, out_w as usize, out_h as usize);
    warped_frames.push((ref_warped, ref_mask));

    let mut reports = vec![FrameAlignmentReport {
        asset_id: lights[0].id.clone(),
        name: lights[0].name.clone(),
        accepted: true,
        is_reference: true,
        matched_stars: ref_stars.len(),
        dx_px: 0.0,
        dy_px: 0.0,
        rotation_deg: 0.0,
        rms_px: 0.0,
        reason: None,
    }];

    let mut accepted_count = 1usize;
    let mut rejected_count = 0usize;
    let mut rms_sum = 0.0f64;

    for (idx, light) in lights.iter().enumerate().skip(1) {
        check_cancelled(&workspace.cancelled, &req.job_id)?;
        let pct = 22 + (((idx as f64) / (total as f64)) * 56.0).round() as u8;
        emit_stack(
            &app,
            &req.job_id,
            "aligning",
            &format!("正在校准并配准第 {}/{} 帧：{}", idx + 1, total, light.name),
            pct,
            idx + 1,
            total,
            start,
        );

        let (mut frame_img, used_raw) =
            load_linear_f32(Path::new(&light.original_path), max_edge, req.use_raw_linear)?;
        any_raw_linear = any_raw_linear || used_raw;
        if frame_img.width != rw || frame_img.height != rh {
            rejected_count += 1;
            reports.push(FrameAlignmentReport {
                asset_id: light.id.clone(),
                name: light.name.clone(),
                accepted: false,
                is_reference: false,
                matched_stars: 0,
                dx_px: 0.0,
                dy_px: 0.0,
                rotation_deg: 0.0,
                rms_px: 0.0,
                reason: Some(format!("尺寸不匹配 ({}×{})", frame_img.width, frame_img.height)),
            });
            continue;
        }
        calibrate_light(
            &mut frame_img,
            master_bias.as_ref(),
            master_dark.as_ref(),
            master_flat.as_ref(),
        );

        let (transform, matched_stars, rms_px) = if req.align_stars {
            let tgt_stars = detect_stars(&frame_img, req.sky_fraction);
            match estimate_alignment(&ref_stars, &tgt_stars, rw, rh) {
                Ok(res) => res,
                Err(reason) => {
                    rejected_count += 1;
                    reports.push(FrameAlignmentReport {
                        asset_id: light.id.clone(),
                        name: light.name.clone(),
                        accepted: false,
                        is_reference: false,
                        matched_stars: tgt_stars.len(),
                        dx_px: 0.0,
                        dy_px: 0.0,
                        rotation_deg: 0.0,
                        rms_px: 0.0,
                        reason: Some(reason),
                    });
                    continue;
                }
            }
        } else {
            (Transform2D::identity(), 0, 0.0)
        };

        let (mut warped_px, warped_mask) = warp_frame(
            &frame_img,
            transform,
            out_w,
            out_h,
            drizzle_scale,
            req.drizzle_2x && drizzle_scale > 1.05,
        );

        // Background median normalization so sky-glow drift doesn't trigger false sigma clipping
        if req.method != "maximum" {
            let bg = estimate_channel_medians(&warped_px, &warped_mask, out_w as usize, out_h as usize);
            let delta = [ref_bg[0] - bg[0], ref_bg[1] - bg[1], ref_bg[2] - bg[2]];
            warped_px
                .par_iter_mut()
                .zip(warped_mask.par_iter())
                .for_each(|(p, &m)| {
                    if m == 1 {
                        p[0] = (p[0] + delta[0]).max(0.0);
                        p[1] = (p[1] + delta[1]).max(0.0);
                        p[2] = (p[2] + delta[2]).max(0.0);
                    }
                });
        }

        warped_frames.push((warped_px, warped_mask));
        accepted_count += 1;
        rms_sum += rms_px;
        reports.push(FrameAlignmentReport {
            asset_id: light.id.clone(),
            name: light.name.clone(),
            accepted: true,
            is_reference: false,
            matched_stars,
            dx_px: transform.tx,
            dy_px: transform.ty,
            rotation_deg: transform.rotation_deg(),
            rms_px,
            reason: None,
        });
    }

    check_cancelled(&workspace.cancelled, &req.job_id)?;
    if warped_frames.len() < 2 {
        return Err("通过配准的有效帧不足 2 帧，无法堆栈；请检查星点清晰度或关闭自动配准重试".into());
    }

    emit_stack(
        &app,
        &req.job_id,
        "integrating",
        &format!("正在执行 {} 像素积分（{} 帧）…", req.method, warped_frames.len()),
        82,
        total,
        total,
        start,
    );
    let stacked = integrate_pixels(
        &warped_frames,
        out_w,
        out_h,
        &req.method,
        sigma_low,
        sigma_high,
    );
    drop(warped_frames);

    check_cancelled(&workspace.cancelled, &req.job_id)?;
    emit_stack(
        &app,
        &req.job_id,
        "saving",
        "正在生成 16-bit 线性堆栈图像…",
        94,
        total,
        total,
        start,
    );
    let stack_name = format!("堆栈_{}帧_{}.tif", accepted_count, req.method);
    let out_asset = register_generated_asset(
        &app,
        workspace,
        stack_name,
        &stacked,
        "stacked",
        lights[0].camera.clone(),
    )?;

    let average_rms_px = if accepted_count > 1 {
        rms_sum / (accepted_count - 1) as f64
    } else {
        0.0
    };
    emit_stack(
        &app,
        &req.job_id,
        "complete",
        &format!("堆栈完成 · {} 帧合成 · 平均配准 RMS {:.2} px", accepted_count, average_rms_px),
        100,
        total,
        total,
        start,
    );

    Ok(StackResult {
        asset: out_asset,
        method: req.method,
        frames_total: total,
        frames_accepted: accepted_count,
        frames_rejected: rejected_count,
        average_rms_px,
        used_raw_linear: any_raw_linear,
        elapsed_ms: start.elapsed().as_millis() as u64,
        reports,
    })
}

#[tauri::command]
pub(crate) async fn stack_frames(
    app: tauri::AppHandle,
    state: State<'_, Workspace>,
    request: StackRequest,
) -> Result<StackResult, String> {
    Uuid::parse_str(&request.job_id).map_err(|_| "无效堆栈任务编号".to_string())?;
    if request.light_ids.len() < 2 {
        return Err("多帧堆栈至少需要 2 张亮场照片".into());
    }

    let resolve_list = |ids: &[String]| -> Result<Vec<ImageAsset>, String> {
        let map = state.assets.lock().map_err(|_| lock_error())?;
        ids.iter()
            .map(|id| {
                map.get(id)
                    .cloned()
                    .ok_or_else(|| format!("找不到照片 {id}，可能已关闭"))
            })
            .collect()
    };
    let lights = resolve_list(&request.light_ids)?;
    let darks = resolve_list(&request.dark_ids)?;
    let flats = resolve_list(&request.flat_ids)?;
    let biases = resolve_list(&request.bias_ids)?;

    {
        let mut active = state.active.lock().map_err(|_| lock_error())?;
        if !active.is_empty() {
            return Err("已有后台任务正在运行，请等待或先取消".into());
        }
        active.insert(request.job_id.clone());
    }

    let active = state.active.clone();
    let cancelled = state.cancelled.clone();
    let job_id = request.job_id.clone();

    let res = tauri::async_runtime::spawn_blocking(move || {
        let workspace = app.state::<Workspace>();
        run_stacking(app.clone(), &workspace, request, lights, darks, flats, biases)
    })
    .await
    .map_err(|e| e.to_string());

    active.lock().map_err(|_| lock_error())?.remove(&job_id);
    cancelled.lock().map_err(|_| lock_error())?.remove(&job_id);
    res?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synthetic_starfield(
        w: u32,
        h: u32,
        stars: &[(f64, f64, f64)],
        shift: (f64, f64),
        angle_deg: f64,
    ) -> LinearImage {
        let mut pixels = vec![[0.02f32; 3]; (w * h) as usize];
        let rad = angle_deg.to_radians();
        let cos_a = rad.cos();
        let sin_a = rad.sin();
        let cx = w as f64 * 0.5;
        let cy = h as f64 * 0.5;
        for &(sx, sy, amp) in stars {
            let dx = sx - cx;
            let dy = sy - cy;
            let tx = cx + dx * cos_a - dy * sin_a + shift.0;
            let ty = cy + dx * sin_a + dy * cos_a + shift.1;
            let x0 = (tx - 5.0).max(0.0) as u32;
            let x1 = (tx + 5.0).min((w - 1) as f64) as u32;
            let y0 = (ty - 5.0).max(0.0) as u32;
            let y1 = (ty + 5.0).min((h - 1) as f64) as u32;
            for y in y0..=y1 {
                for x in x0..=x1 {
                    let r2 = (x as f64 - tx).powi(2) + (y as f64 - ty).powi(2);
                    let val = (amp * (-r2 / 2.2).exp()) as f32;
                    let idx = (y * w + x) as usize;
                    pixels[idx][0] += val;
                    pixels[idx][1] += val;
                    pixels[idx][2] += val;
                }
            }
        }
        LinearImage { width: w, height: h, pixels }
    }

    #[test]
    fn aligns_shifted_and_rotated_starfield() {
        let stars: Vec<(f64, f64, f64)> = (0..26)
            .map(|i| {
                let x = 28.0 + ((i * 73) % 260) as f64;
                let y = 24.0 + ((i * 109 + i * i * 7) % 190) as f64;
                let amp = 0.4 + ((i % 5) as f64) * 0.14;
                (x, y, amp)
            })
            .collect();
        let ref_img = synthetic_starfield(320, 240, &stars, (0.0, 0.0), 0.0);
        let tgt_img = synthetic_starfield(320, 240, &stars, (7.3, -4.6), 2.4);
        let rs = detect_stars(&ref_img, 1.0);
        let ts = detect_stars(&tgt_img, 1.0);
        assert!(rs.len() >= 18 && ts.len() >= 18);
        let (tr, inliers, rms) = estimate_alignment(&rs, &ts, 320, 240).expect("alignment");
        assert!(inliers >= 14, "expected >=14 inliers, got {inliers}");
        assert!(rms < 0.35, "expected rms < 0.35, got {rms}");
        assert!((tr.rotation_deg() - 2.4).abs() < 0.3, "rot={}", tr.rotation_deg());
    }

    #[test]
    fn winsorized_rejects_satellite_streak() {
        let w = 16;
        let h = 16;
        let mut frames = Vec::new();
        for f in 0..5 {
            let mut px = vec![[0.05f32; 3]; w * h];
            if f == 2 {
                // Bright satellite streak across row 8
                for x in 0..w {
                    px[8 * w + x] = [0.95, 0.95, 0.95];
                }
            }
            frames.push((px, vec![1u8; w * h]));
        }
        let out = integrate_pixels(&frames, w as u32, h as u32, "winsorized", 2.0, 2.0);
        assert!(out.pixels[8 * w + 8][0] < 0.12, "streak should be clipped, got {}", out.pixels[8 * w + 8][0]);
    }

    #[test]
    fn calibration_recovers_uniform_signal() {
        let mut light = LinearImage { width: 4, height: 4, pixels: vec![[0.5, 0.5, 0.5]; 16] };
        let bias = LinearImage { width: 4, height: 4, pixels: vec![[0.05, 0.05, 0.05]; 16] };
        let dark = LinearImage { width: 4, height: 4, pixels: vec![[0.05, 0.05, 0.05]; 16] };
        let flat = LinearImage { width: 4, height: 4, pixels: vec![[0.8, 0.8, 0.8]; 16] };
        calibrate_light(&mut light, Some(&bias), Some(&dark), Some(&flat));
        assert!((light.pixels[0][0] - 0.5).abs() < 1e-5);
    }
}
