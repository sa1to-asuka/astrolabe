//! TAN optical-center re-projection and cross-validated polynomial distortion refinement.
use crate::{
    models::{SolveAnchor, SolveQuality},
    wcs::{CorrectionCoefficient, PixelCorrection, WcsSolution},
};
use std::{collections::HashMap, f64::consts::PI, fs, path::Path};

const MIN_MATCHES: usize = 16;
const MIN_MATCH_WEIGHT: f64 = 0.50;
const MAX_ITERATIONS: usize = 12;
const MAX_TERMS: usize = 10;

const EXPONENTS: [(usize, usize); MAX_TERMS] = [
    (0, 0),
    (1, 0),
    (0, 1),
    (2, 0),
    (1, 1),
    (0, 2),
    (3, 0),
    (2, 1),
    (1, 2),
    (0, 3),
];

fn term_count(degree: usize) -> usize {
    match degree {
        1 => 3,
        2 => 6,
        3 => 10,
        _ => 6,
    }
}

#[derive(Clone, Debug)]
struct Correspondence {
    predicted: [f64; 2],
    measured: [f64; 2],
    weight: f64,
    sky: Option<[f64; 2]>,
}

#[derive(Clone, Debug)]
struct Model {
    degree: usize,
    coefficients: [[f64; MAX_TERMS]; 2],
}

pub(crate) struct RefinementOutcome {
    pub(crate) quality: SolveQuality,
    pub(crate) correction: Option<PixelCorrection>,
    pub(crate) anchors: Vec<SolveAnchor>,
}

#[derive(Clone, Copy)]
struct FitsLayout {
    data_start: usize,
    row_bytes: usize,
    rows: usize,
    columns: [(usize, char); 13],
}

fn parse_card_value(card: &str) -> Option<(&str, &str)> {
    if card.len() < 10 || &card[8..10] != "= " {
        return None;
    }
    Some((
        card[..8].trim(),
        card[10..]
            .split('/')
            .next()
            .unwrap_or("")
            .trim()
            .trim_matches('\'')
            .trim(),
    ))
}

fn parse_layout(bytes: &[u8]) -> Result<FitsLayout, String> {
    let mut header_start = 0usize;
    loop {
        if header_start + 80 > bytes.len() {
            return Err("对应星点表缺少 FITS 头".into());
        }
        let mut cards = HashMap::new();
        let mut header_end = None;
        for offset in (header_start..bytes.len()).step_by(80) {
            if offset + 80 > bytes.len() {
                break;
            }
            let card = String::from_utf8_lossy(&bytes[offset..offset + 80]);
            if card.starts_with("END") {
                header_end = Some(offset);
                break;
            }
            if let Some((key, value)) = parse_card_value(&card) {
                cards.insert(key.to_owned(), value.to_owned());
            }
        }
        let end = header_end.ok_or("对应星点表头未结束")?;
        let header_bytes = end + 80 - header_start;
        let data_start = header_start + header_bytes.div_ceil(2880) * 2880;
        let rows = cards
            .get("NAXIS2")
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);
        if cards
            .get("XTENSION")
            .is_some_and(|s| s.contains("BINTABLE"))
        {
            let row_bytes = cards
                .get("NAXIS1")
                .and_then(|s| s.parse::<usize>().ok())
                .ok_or("对应星点表缺少行宽")?;
            let field_count = cards
                .get("TFIELDS")
                .and_then(|s| s.parse::<usize>().ok())
                .ok_or("对应星点表缺少列数")?;
            if field_count != 13 {
                return Err("对应星点表格式已变化".into());
            }
            let mut columns = [(0usize, '?'); 13];
            let mut column_offset = 0usize;
            for column in 0..field_count {
                let form = cards
                    .get(&format!("TFORM{}", column + 1))
                    .ok_or("对应星点表缺少列格式")?;
                let kind = form
                    .chars()
                    .find(|character| character.is_ascii_alphabetic())
                    .ok_or("对应星点表列格式为空")?;
                let width = match kind {
                    'D' => 8,
                    'J' | 'E' => 4,
                    _ => return Err("对应星点表包含未知列类型".into()),
                };
                columns[column] = (column_offset, kind);
                column_offset += width;
            }
            if column_offset != row_bytes
                || data_start + row_bytes.saturating_mul(rows) > bytes.len()
            {
                return Err("对应星点表数据长度异常".into());
            }
            return Ok(FitsLayout {
                data_start,
                row_bytes,
                rows,
                columns,
            });
        }
        let row_bytes = cards
            .get("NAXIS1")
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);
        header_start = data_start + row_bytes.saturating_mul(rows).div_ceil(2880) * 2880;
    }
}

fn read_f64(row: &[u8], offset: usize, kind: char) -> Option<f64> {
    let value = match kind {
        'D' => f64::from_be_bytes(row.get(offset..offset + 8)?.try_into().ok()?),
        'J' => f64::from(i32::from_be_bytes(row.get(offset..offset + 4)?.try_into().ok()?)),
        'E' => f64::from(f32::from_be_bytes(row.get(offset..offset + 4)?.try_into().ok()?)),
        _ => return None,
    };
    value.is_finite().then_some(value)
}

fn read_correspondences(path: &Path) -> Result<Vec<Correspondence>, String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    parse_correspondences(&bytes)
}

fn parse_correspondences(bytes: &[u8]) -> Result<Vec<Correspondence>, String> {
    let layout = parse_layout(bytes)?;
    let mut matches = Vec::new();
    for index in 0..layout.rows {
        let start = layout.data_start + index * layout.row_bytes;
        let row = &bytes[start..start + layout.row_bytes];
        let value = |column: usize| read_f64(row, layout.columns[column].0, layout.columns[column].1);
        let (Some(field_x), Some(field_y), Some(index_x), Some(index_y), Some(weight)) =
            (value(0), value(1), value(4), value(5), value(10))
        else {
            continue;
        };
        if weight < MIN_MATCH_WEIGHT {
            continue;
        }
        let sky = match (value(6), value(7)) {
            (Some(ra), Some(dec)) => Some([ra, dec]),
            _ => None,
        };
        matches.push(Correspondence {
            predicted: [index_x, index_y],
            measured: [field_x, field_y],
            weight,
            sky,
        });
    }
    Ok(matches)
}

fn radec_to_vec(ra_deg: f64, dec_deg: f64) -> [f64; 3] {
    let rad = PI / 180.0;
    let a = ra_deg * rad;
    let d = dec_deg * rad;
    [d.cos() * a.cos(), d.cos() * a.sin(), d.sin()]
}

fn camera_basis(ra0_deg: f64, dec0_deg: f64, roll_deg: f64) -> ([f64; 3], [f64; 3], [f64; 3]) {
    let rad = PI / 180.0;
    let a = ra0_deg * rad;
    let d = dec0_deg * rad;
    let r = roll_deg * rad;
    let z = [d.cos() * a.cos(), d.cos() * a.sin(), d.sin()];
    let east = [-a.sin(), a.cos(), 0.0];
    let north = [-d.sin() * a.cos(), -d.sin() * a.sin(), d.cos()];
    let cr = r.cos();
    let sr = r.sin();
    let x = [
        cr * east[0] + sr * north[0],
        cr * east[1] + sr * north[1],
        cr * east[2] + sr * north[2],
    ];
    let y = [
        -sr * east[0] + cr * north[0],
        -sr * east[1] + cr * north[1],
        -sr * east[2] + cr * north[2],
    ];
    (x, y, z)
}

fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn project_centered_pinhole(
    params: [f64; 4],
    vec: [f64; 3],
    cx: f64,
    cy: f64,
    flip_y: f64,
) -> Option<[f64; 2]> {
    let (x, y, z) = camera_basis(params[0], params[1], params[2]);
    let pz = dot3(vec, z);
    if pz <= 0.1 {
        return None;
    }
    let px = dot3(vec, x);
    let py = dot3(vec, y) * flip_y;
    Some([cx + params[3] * px / pz, cy + params[3] * py / pz])
}

fn solve_4x4(mut mat: [[f64; 5]; 4]) -> Option<[f64; 4]> {
    for col in 0..4 {
        let pivot = (col..4).max_by(|&a, &b| mat[a][col].abs().total_cmp(&mat[b][col].abs()))?;
        if mat[pivot][col].abs() < 1e-14 {
            return None;
        }
        if pivot != col {
            mat.swap(pivot, col);
        }
        let div = mat[col][col];
        for item in col..5 {
            mat[col][item] /= div;
        }
        for row in 0..4 {
            if row == col {
                continue;
            }
            let factor = mat[row][col];
            for item in col..5 {
                mat[row][item] -= factor * mat[col][item];
            }
        }
    }
    Some([mat[0][4], mat[1][4], mat[2][4], mat[3][4]])
}

fn robust_residual_stats(wcs: &WcsSolution, points: &[([f64; 2], [f64; 2])]) -> Option<(f64, f64)> {
    let mut errs = Vec::with_capacity(points.len());
    for &(sky, measured) in points {
        let p = wcs.sky_to_tan_pixel(sky[0], sky[1])?;
        errs.push((p[0] - measured[0]).hypot(p[1] - measured[1]));
    }
    if errs.is_empty() {
        return None;
    }
    errs.sort_by(f64::total_cmp);
    let median = errs[errs.len() / 2];
    let keep_n = ((errs.len() * 9) / 10).max(errs.len().min(6));
    let trimmed_rms = (errs[..keep_n].iter().map(|e| e * e).sum::<f64>() / keep_n as f64).sqrt();
    Some((median, trimmed_rms))
}

/// Re-center a gnomonic (`TAN`) WCS tangent point (`crval`, `crpix`, `cd`) to the image
/// optical center `(width/2, height/2)` via a Huber-weighted 4-parameter pinhole fit.
/// Eliminates projective keystone distortion caused by `solve-field` anchoring `CRPIX`
/// on an off-axis quad centroid; gated strictly by correspondence residual improvement so
/// cropped images whose optical axis lies outside the frame are left untouched.
fn recenter_tan_wcs(wcs: &mut WcsSolution, matches: &[Correspondence]) -> bool {
    if wcs.a.is_some() || wcs.b.is_some() {
        return false;
    }
    let sky_pts: Vec<([f64; 2], [f64; 2], [f64; 3], f64)> = matches
        .iter()
        .filter_map(|m| {
            let sky = m.sky?;
            Some((sky, m.measured, radec_to_vec(sky[0], sky[1]), m.weight.max(0.1)))
        })
        .collect();
    if sky_pts.len() < 8 {
        return false;
    }
    let w = f64::from(wcs.width);
    let h = f64::from(wcs.height);
    let (cx, cy) = (w / 2.0, h / 2.0);
    let Some([ra0_init, dec0_init]) = wcs.pixel_to_tan_sky(cx, cy) else {
        return false;
    };
    let rad = PI / 180.0;
    let scale_deg = wcs.cd[0][0].hypot(wcs.cd[1][0]);
    if scale_deg <= 1e-9 || !scale_deg.is_finite() {
        return false;
    }
    let f_init = 1.0 / (scale_deg * rad);
    let roll_init = wcs.cd[1][0].atan2(wcs.cd[0][0]).to_degrees();
    let det = wcs.cd[0][0] * wcs.cd[1][1] - wcs.cd[0][1] * wcs.cd[1][0];
    let det_flip = if det > 0.0 { 1.0 } else { -1.0 };

    // Choose parity matching the input CD matrix, verifying against both signs in case of shear.
    let eval_huber_cost = |params: [f64; 4], flip_y: f64| -> f64 {
        let mut sum = 0.0;
        for &(_, measured, vec, weight) in &sky_pts {
            let Some(p) = project_centered_pinhole(params, vec, cx, cy, flip_y) else {
                return 1e12;
            };
            let d = (p[0] - measured[0]).hypot(p[1] - measured[1]);
            sum += weight * d.min(20.0).powi(2);
        }
        (sum / sky_pts.len() as f64).sqrt()
    };
    let flip_y = if eval_huber_cost([ra0_init, dec0_init, roll_init, f_init], det_flip)
        <= eval_huber_cost([ra0_init, dec0_init, roll_init, f_init], -det_flip)
    {
        det_flip
    } else {
        -det_flip
    };

    let mut params = [ra0_init, dec0_init, roll_init, f_init];
    let mut lambda = 1e-3;
    let eps = [1e-5, 1e-5, 1e-5, (f_init * 1e-5).max(1e-2)];

    for _ in 0..35 {
        let mut r0 = Vec::with_capacity(sky_pts.len());
        let mut ok = true;
        for &(_, measured, vec, _) in &sky_pts {
            let Some(p) = project_centered_pinhole(params, vec, cx, cy, flip_y) else {
                ok = false;
                break;
            };
            r0.push([p[0] - measured[0], p[1] - measured[1]]);
        }
        if !ok {
            break;
        }
        let mut j_cols = [Vec::new(), Vec::new(), Vec::new(), Vec::new()];
        for idx in 0..4 {
            let mut p2 = params;
            p2[idx] += eps[idx];
            j_cols[idx].reserve(sky_pts.len());
            for (k, &(_, measured, vec, _)) in sky_pts.iter().enumerate() {
                let Some(p) = project_centered_pinhole(p2, vec, cx, cy, flip_y) else {
                    ok = false;
                    break;
                };
                j_cols[idx].push([
                    (p[0] - measured[0] - r0[k][0]) / eps[idx],
                    (p[1] - measured[1] - r0[k][1]) / eps[idx],
                ]);
            }
            if !ok {
                break;
            }
        }
        if !ok {
            break;
        }
        let mut jtj = [[0.0; 4]; 4];
        let mut jtr = [0.0; 4];
        for (k, &(_, _, _, base_w)) in sky_pts.iter().enumerate() {
            let d = r0[k][0].hypot(r0[k][1]);
            let huber = if d < 4.0 {
                1.0
            } else if d < 20.0 {
                4.0 / d
            } else {
                0.05
            };
            let wt = base_w * huber;
            for i in 0..4 {
                jtr[i] += wt * (j_cols[i][k][0] * r0[k][0] + j_cols[i][k][1] * r0[k][1]);
                for j in i..4 {
                    jtj[i][j] += wt
                        * (j_cols[i][k][0] * j_cols[j][k][0]
                            + j_cols[i][k][1] * j_cols[j][k][1]);
                }
            }
        }
        for i in 0..4 {
            for j in 0..i {
                jtj[i][j] = jtj[j][i];
            }
            jtj[i][i] = jtj[i][i] * (1.0 + lambda) + 1e-12;
        }
        let mut aug = [[0.0; 5]; 4];
        for i in 0..4 {
            aug[i][..4].copy_from_slice(&jtj[i]);
            aug[i][4] = -jtr[i];
        }
        let Some(delta) = solve_4x4(aug) else {
            break;
        };
        let next = [
            params[0] + delta[0],
            (params[1] + delta[1]).clamp(-89.999, 89.999),
            params[2] + delta[2],
            (params[3] + delta[3]).max(10.0),
        ];
        if eval_huber_cost(next, flip_y) < eval_huber_cost(params, flip_y) {
            params = next;
            lambda = (lambda * 0.5).max(1e-7);
            if delta.iter().all(|v| v.abs() < 1e-7) {
                break;
            }
        } else {
            lambda *= 4.0;
            if lambda > 1e6 {
                break;
            }
        }
    }

    let deg_per_px = 1.0 / (params[3] * rad);
    let r = params[2] * rad;
    let candidate = WcsSolution {
        crval: [params[0].rem_euclid(360.0), params[1]],
        crpix: [cx + 1.0, cy + 1.0],
        cd: [
            [r.cos() * deg_per_px, -flip_y * r.sin() * deg_per_px],
            [r.sin() * deg_per_px, flip_y * r.cos() * deg_per_px],
        ],
        a: None,
        b: None,
        pixel_correction: None,
        width: wcs.width,
        height: wcs.height,
    };

    let pairs: Vec<_> = sky_pts
        .iter()
        .map(|&(sky, measured, _, _)| (sky, measured))
        .collect();
    let Some((before_med, before_rms)) = robust_residual_stats(wcs, &pairs) else {
        return false;
    };
    let Some((after_med, after_rms)) = robust_residual_stats(&candidate, &pairs) else {
        return false;
    };
    // Accept only when centering the optical tangent point strictly reduces residual error.
    let improved = (after_rms < before_rms * 0.90 && after_med <= before_med * 1.02)
        || (after_med < before_med * 0.85 && after_rms <= before_rms * 1.02);
    if !improved {
        return false;
    }

    *wcs = candidate;
    true
}

fn basis(x: f64, y: f64, degree: usize) -> [f64; MAX_TERMS] {
    let mut values = [0.0; MAX_TERMS];
    values[0] = 1.0;
    if degree >= 1 {
        values[1] = x;
        values[2] = y;
    }
    if degree >= 2 {
        values[3] = x * x;
        values[4] = x * y;
        values[5] = y * y;
    }
    if degree >= 3 {
        values[6] = x * x * x;
        values[7] = x * x * y;
        values[8] = x * y * y;
        values[9] = y * y * y;
    }
    values
}

fn solve_system(mut matrix: [[f64; MAX_TERMS + 2]; MAX_TERMS], n_terms: usize) -> Option<[[f64; MAX_TERMS]; 2]> {
    for column in 0..n_terms {
        let pivot = (column..n_terms)
            .max_by(|&a, &b| matrix[a][column].abs().total_cmp(&matrix[b][column].abs()))?;
        if matrix[pivot][column].abs() < 1e-12 {
            return None;
        }
        if pivot != column {
            matrix.swap(pivot, column);
        }
        let divisor = matrix[column][column];
        for item in column..(MAX_TERMS + 2) {
            matrix[column][item] /= divisor;
        }
        for row in 0..n_terms {
            if row == column {
                continue;
            }
            let factor = matrix[row][column];
            if factor == 0.0 {
                continue;
            }
            for item in column..(MAX_TERMS + 2) {
                matrix[row][item] -= factor * matrix[column][item];
            }
        }
    }
    let mut coefficients = [[0.0; MAX_TERMS]; 2];
    for row in 0..n_terms {
        coefficients[0][row] = matrix[row][MAX_TERMS];
        coefficients[1][row] = matrix[row][MAX_TERMS + 1];
    }
    Some(coefficients)
}

fn fit_model(matches: &[Correspondence], solver: [f64; 2], degree: usize, ridge: f64) -> Option<Model> {
    let n_terms = term_count(degree);
    if matches.len() <= n_terms + 2 {
        return None;
    }
    let mut normal = [[0.0; MAX_TERMS]; MAX_TERMS];
    let mut target = [[0.0; MAX_TERMS]; 2];
    for correspondence in matches {
        let x = (correspondence.predicted[0] / solver[0] - 0.5) * 2.0;
        let y = (correspondence.predicted[1] / solver[1] - 0.5) * 2.0;
        let terms = basis(x, y, degree);
        let weight = correspondence.weight.max(0.01);
        let dx = (correspondence.measured[0] - correspondence.predicted[0]) / solver[0];
        let dy = (correspondence.measured[1] - correspondence.predicted[1]) / solver[1];
        for row in 0..n_terms {
            if terms[row] == 0.0 {
                continue;
            }
            target[0][row] += weight * terms[row] * dx;
            target[1][row] += weight * terms[row] * dy;
            for column in row..n_terms {
                normal[row][column] += weight * terms[row] * terms[column];
            }
        }
    }
    for row in 0..n_terms {
        for column in 0..row {
            normal[row][column] = normal[column][row];
        }
    }
    if degree >= 2 {
        let penalty = ridge * matches.len() as f64 / 25.0;
        for term in 3..n_terms {
            normal[term][term] += penalty;
        }
    }
    let mut augmented = [[0.0; MAX_TERMS + 2]; MAX_TERMS];
    for row in 0..n_terms {
        augmented[row][..n_terms].copy_from_slice(&normal[row][..n_terms]);
        augmented[row][MAX_TERMS] = target[0][row];
        augmented[row][MAX_TERMS + 1] = target[1][row];
    }
    Some(Model {
        degree,
        coefficients: solve_system(augmented, n_terms)?,
    })
}

fn correction(model: &Model, x: f64, y: f64) -> [f64; 2] {
    let n_terms = term_count(model.degree);
    let terms = basis(x, y, model.degree);
    [0, 1].map(|axis| {
        terms[..n_terms]
            .iter()
            .zip(&model.coefficients[axis][..n_terms])
            .map(|(term, coefficient)| term * coefficient)
            .sum()
    })
}

fn capped_correction(model: &Model, point: [f64; 2], solver: [f64; 2], cap: f64) -> [f64; 2] {
    let x = (point[0] / solver[0] - 0.5) * 2.0;
    let y = (point[1] / solver[1] - 0.5) * 2.0;
    let mut delta = correction(model, x, y);
    let magnitude = (delta[0] * solver[0]).hypot(delta[1] * solver[1]);
    if magnitude > cap && magnitude > 0.0 {
        delta[0] *= cap / magnitude;
        delta[1] *= cap / magnitude;
    }
    delta
}

fn corrected_rms(
    model: &Model,
    matches: &[Correspondence],
    solver: [f64; 2],
    output: [f64; 2],
    cap: f64,
) -> f64 {
    let sum = matches
        .iter()
        .map(|correspondence| {
            let delta = [
                (correspondence.measured[0] - correspondence.predicted[0]) / solver[0],
                (correspondence.measured[1] - correspondence.predicted[1]) / solver[1],
            ];
            let correction = capped_correction(model, correspondence.predicted, solver, cap);
            ((delta[0] - correction[0]) * output[0])
                .hypot((delta[1] - correction[1]) * output[1])
                .powi(2)
        })
        .sum::<f64>();
    (sum / matches.len() as f64).sqrt()
}

fn corrected_residuals(
    model: &Model,
    matches: &[Correspondence],
    solver: [f64; 2],
    output: [f64; 2],
    cap: f64,
) -> Vec<f64> {
    matches
        .iter()
        .map(|correspondence| {
            let delta = [
                (correspondence.measured[0] - correspondence.predicted[0]) / solver[0],
                (correspondence.measured[1] - correspondence.predicted[1]) / solver[1],
            ];
            let correction = capped_correction(model, correspondence.predicted, solver, cap);
            ((delta[0] - correction[0]) * output[0]).hypot((delta[1] - correction[1]) * output[1])
        })
        .collect()
}

fn robust_fit(
    matches: &[Correspondence],
    solver: [f64; 2],
    output: [f64; 2],
    degree: usize,
    ridge: f64,
    cap: f64,
) -> Option<(Model, Vec<bool>)> {
    let minimum = term_count(degree) * 2 + 6;
    let mut keep = vec![true; matches.len()];
    for _ in 0..MAX_ITERATIONS {
        let training: Vec<_> = matches
            .iter()
            .zip(&keep)
            .filter_map(|(item, kept)| kept.then_some(item.clone()))
            .collect();
        if training.len() < minimum {
            return None;
        }
        let model = fit_model(&training, solver, degree, ridge)?;
        let residual = corrected_residuals(&model, matches, solver, output, cap);
        let sorted: Vec<_> = residual
            .iter()
            .zip(&keep)
            .filter_map(|(value, kept)| kept.then_some(*value))
            .collect();
        if sorted.is_empty() {
            return None;
        }
        let mut ordered = sorted.clone();
        ordered.sort_by(f64::total_cmp);
        let median = ordered[ordered.len() / 2];
        let mut deviations: Vec<_> = ordered.iter().map(|value| (value - median).abs()).collect();
        deviations.sort_by(f64::total_cmp);
        let mad = deviations[deviations.len() / 2] * 1.4826;
        let threshold = 1.25_f64.max(median + 2.5 * mad.max(0.15));
        let next: Vec<_> = residual.iter().map(|value| *value <= threshold).collect();
        let count = next.iter().filter(|value| **value).count();
        if count < minimum {
            return None;
        }
        if next == keep {
            return Some((model, keep));
        }
        keep = next;
    }
    let training: Vec<_> = matches
        .iter()
        .zip(&keep)
        .filter_map(|(item, kept)| kept.then_some(item.clone()))
        .collect();
    Some((fit_model(&training, solver, degree, ridge)?, keep))
}

fn robust_leave_one_out_rms(
    matches: &[Correspondence],
    solver: [f64; 2],
    output: [f64; 2],
    degree: usize,
    ridge: f64,
    cap: f64,
    keep: &[bool],
) -> Option<f64> {
    let indices: Vec<_> = keep
        .iter()
        .enumerate()
        .filter_map(|(index, kept)| kept.then_some(index))
        .collect();
    let minimum = term_count(degree) * 2 + 6;
    if indices.len() < minimum {
        return None;
    }
    let mut squared = 0.0;
    let mut used = 0usize;
    for held_out in indices {
        let training: Vec<_> = matches
            .iter()
            .enumerate()
            .filter_map(|(index, item)| (keep[index] && index != held_out).then_some(item.clone()))
            .collect();
        let model = fit_model(&training, solver, degree, ridge)?;
        let item = &matches[held_out];
        let delta = [
            (item.measured[0] - item.predicted[0]) / solver[0],
            (item.measured[1] - item.predicted[1]) / solver[1],
        ];
        let correction = capped_correction(&model, item.predicted, solver, cap);
        squared += ((delta[0] - correction[0]) * output[0])
            .hypot((delta[1] - correction[1]) * output[1])
            .powi(2);
        used += 1;
    }
    (used > 0).then(|| (squared / used as f64).sqrt())
}

fn baseline_rms(matches: &[Correspondence], solver: [f64; 2], output: [f64; 2]) -> f64 {
    let sum = matches
        .iter()
        .map(|correspondence| {
            ((correspondence.measured[0] - correspondence.predicted[0]) * output[0] / solver[0])
                .hypot(
                    (correspondence.measured[1] - correspondence.predicted[1]) * output[1]
                        / solver[1],
                )
                .powi(2)
        })
        .sum::<f64>();
    (sum / matches.len() as f64).sqrt()
}

pub(crate) fn analyze(
    path: &Path,
    wcs: &mut WcsSolution,
    solver_size: [u32; 2],
) -> RefinementOutcome {
    let direct = |matched_stars, residual| RefinementOutcome {
        quality: SolveQuality {
            status: "direct".into(),
            matched_stars,
            residual_before_px: residual,
            residual_after_px: residual,
            cross_validation_px: 0.0,
        },
        correction: None,
        anchors: Vec::new(),
    };
    let mut matches = match read_correspondences(path) {
        Ok(value) => value,
        Err(_) => return direct(0, 0.0),
    };
    if matches.len() < MIN_MATCHES {
        return direct(matches.len(), 0.0);
    }

    let full = [f64::from(wcs.width), f64::from(wcs.height)];
    let sx = full[0] / f64::from(solver_size[0]).max(1.0);
    let sy = full[1] / f64::from(solver_size[1]).max(1.0);
    for item in &mut matches {
        item.predicted = [
            (item.predicted[0] - 0.5) * sx - 0.5,
            (item.predicted[1] - 0.5) * sy - 0.5,
        ];
        item.measured = [
            (item.measured[0] - 0.5) * sx - 0.5,
            (item.measured[1] - 0.5) * sy - 0.5,
        ];
    }

    if recenter_tan_wcs(wcs, &matches) {
        for item in &mut matches {
            if let Some(sky) = item.sky {
                if let Some(reprojected) = wcs.sky_to_tan_pixel(sky[0], sky[1]) {
                    item.predicted = reprojected;
                }
            }
        }
    }

    let before = baseline_rms(&matches, full, full);
    let cap = (before * 2.5).clamp(24.0, 120.0);
    let x_range = matches
        .iter()
        .map(|m| m.predicted[0])
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), v| {
            (lo.min(v), hi.max(v))
        });
    let y_range = matches
        .iter()
        .map(|m| m.predicted[1])
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), v| {
            (lo.min(v), hi.max(v))
        });
    if (x_range.1 - x_range.0) / full[0] < 0.45 || (y_range.1 - y_range.0) / full[1] < 0.45 {
        return RefinementOutcome {
            quality: SolveQuality {
                status: "rejected".into(),
                matched_stars: matches.len(),
                residual_before_px: before,
                residual_after_px: before,
                cross_validation_px: 0.0,
            },
            correction: None,
            anchors: Vec::new(),
        };
    }

    let candidates: &[(usize, f64)] = &[
        (1, 0.0),
        (2, 0.0),
        (2, 0.003),
        (2, 0.01),
        (2, 0.03),
        (2, 0.1),
    ];
    let mut best: (Option<Model>, Vec<bool>, f64) = (None, vec![false; matches.len()], f64::INFINITY);
    for &(degree, ridge) in candidates {
        let Some((model, keep)) = robust_fit(&matches, full, full, degree, ridge, cap) else {
            continue;
        };
        let Some(cv) = robust_leave_one_out_rms(&matches, full, full, degree, ridge, cap, &keep)
        else {
            continue;
        };
        if cv < best.2 {
            best = (Some(model), keep, cv);
        }
    }

    // Only upgrade solved.corr polynomial to cubic degree 3 when enough correspondences exist
    // across wide span and cross-validation improves materially over the best degree-2 model.
    if matches.len() >= 40 && (x_range.1 - x_range.0) / full[0] >= 0.55 && (y_range.1 - y_range.0) / full[1] >= 0.55 {
        let cv_target = best.2 * 0.90;
        for &(degree, ridge) in &[(3usize, 0.003), (3, 0.01), (3, 0.03)] {
            let Some((model, keep)) = robust_fit(&matches, full, full, degree, ridge, cap) else {
                continue;
            };
            let inliers = keep.iter().filter(|k| **k).count();
            if inliers < 40 {
                continue;
            }
            let Some(cv) = robust_leave_one_out_rms(&matches, full, full, degree, ridge, cap, &keep)
            else {
                continue;
            };
            if cv < cv_target && cv < best.2 {
                best = (Some(model), keep, cv);
            }
        }
    }

    let (Some(model), keep, cross_validation) = best else {
        return direct(matches.len(), before);
    };
    let anchors: Vec<_> = matches
        .iter()
        .zip(&keep)
        .map(|(match_, inlier)| SolveAnchor {
            x: match_.predicted[0],
            y: match_.predicted[1],
            target_x: match_.measured[0],
            target_y: match_.measured[1],
            inlier: *inlier,
        })
        .collect();
    let matched_stars = keep.iter().filter(|kept| **kept).count();
    let avg_scale = (sx + sy) * 0.5;
    let min_improvement_px = 0.75 * avg_scale;
    let accepted = cross_validation <= before * 0.72
        && before - cross_validation >= min_improvement_px
        && matched_stars >= 18;
    if !accepted {
        return RefinementOutcome {
            quality: SolveQuality {
                status: "rejected".into(),
                matched_stars,
                residual_before_px: before,
                residual_after_px: before,
                cross_validation_px: cross_validation,
            },
            correction: None,
            anchors,
        };
    }
    let inliers: Vec<_> = matches
        .iter()
        .zip(&keep)
        .filter_map(|(item, kept)| kept.then_some(item.clone()))
        .collect();
    let after = corrected_rms(&model, &inliers, full, full, cap);
    let n_terms = term_count(model.degree);
    let coefficients = (0..n_terms)
        .map(|term| {
            let (i, j) = EXPONENTS[term];
            CorrectionCoefficient {
                i,
                j,
                dx: model.coefficients[0][term],
                dy: model.coefficients[1][term],
            }
        })
        .collect();
    RefinementOutcome {
        quality: SolveQuality {
            status: "refined".into(),
            matched_stars,
            residual_before_px: before,
            residual_after_px: after,
            cross_validation_px: cross_validation,
        },
        correction: Some(PixelCorrection {
            coefficients,
            max_correction_px: cap,
        }),
        anchors,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synthetic() -> Vec<Correspondence> {
        let solver = [1600.0, 1067.0];
        (0..25)
            .map(|index| {
                let x = 100.0 + (index % 5) as f64 * 350.0;
                let y = 100.0 + (index / 5) as f64 * 210.0;
                let u = (x / 1600.0 - 0.5) * 2.0;
                let v = (y / 1067.0 - 0.5) * 2.0;
                let dx = (0.0008 + 0.003 * u * u + 0.0012 * u * v) * solver[0];
                let dy = (-0.0004 + 0.001 * v * u + 0.002 * v * v) * solver[1];
                Correspondence {
                    predicted: [x, y],
                    measured: [x + dx, y + dy],
                    weight: 1.0,
                    sky: None,
                }
            })
            .collect()
    }

    fn build_true_wide_wcs(ra0: f64, dec0: f64, roll: f64, fov_deg: f64, w: u32, h: u32, crpix_xy: [f64; 2]) -> WcsSolution {
        let rad = PI / 180.0;
        let deg_per_px = fov_deg / f64::from(w);
        let r = roll * rad;
        WcsSolution {
            crval: [ra0, dec0],
            crpix: [crpix_xy[0] + 1.0, crpix_xy[1] + 1.0],
            cd: [
                [r.cos() * deg_per_px, -r.sin() * deg_per_px],
                [r.sin() * deg_per_px, r.cos() * deg_per_px],
            ],
            a: None,
            b: None,
            pixel_correction: None,
            width: w,
            height: h,
        }
    }

    #[test]
    fn fits_consistent_quadratic_correction() {
        let matches = synthetic();
        let solver = [1600.0, 1067.0];
        let output = [5568.0, 3712.0];
        let model = fit_model(&matches, solver, 2, 0.01).unwrap();
        let before = baseline_rms(&matches, solver, output);
        let after = corrected_rms(&model, &matches, solver, output, 30.0);
        assert!(
            after < before * 0.05,
            "{after} should be much smaller than {before}"
        );
    }

    #[test]
    fn robust_fit_rejects_outlier_correspondences() {
        let mut matches = synthetic();
        matches[7].measured[0] += 90.0;
        matches[19].measured[1] -= 75.0;
        let solver = [1600.0, 1067.0];
        let output = [5568.0, 3712.0];
        let (model, keep) = robust_fit(&matches, solver, output, 2, 0.01, 30.0).unwrap();
        assert!(!keep[7] && !keep[19]);
        let inliers: Vec<_> = matches
            .iter()
            .zip(&keep)
            .filter_map(|(item, kept)| kept.then_some(item.clone()))
            .collect();
        assert!(corrected_rms(&model, &inliers, solver, output, 30.0) < 2.0);
    }

    #[test]
    fn recenters_off_axis_tan_and_eliminates_blind_bottom_right_keystone() {
        let (w, h) = (5568u32, 3712u32);
        let true_wcs = build_true_wide_wcs(269.7, 38.45, 109.3, 64.0, w, h, [2784.0, 1856.0]);
        // Simulate solve-field putting CRPIX near upper-middle-left and tilting CD to fit top stars.
        let off_sky = true_wcs.pixel_to_tan_sky(2600.0, 1220.0).unwrap();
        let mut skewed_wcs = build_true_wide_wcs(off_sky[0], off_sky[1], 109.3, 64.0, w, h, [2600.0, 1220.0]);

        // Generate 28 correspondences concentrated 80% in the upper half (only 1 in bottom-right).
        let mut matches = Vec::new();
        for ix in 0..7 {
            for iy in 0..4 {
                let mx = 400.0 + f64::from(ix) * 760.0;
                let my = 200.0 + f64::from(iy) * 560.0;
                if mx > 2784.0 && my > 1856.0 && !(ix == 5 && iy == 3) {
                    continue;
                }
                let sky = true_wcs.pixel_to_tan_sky(mx, my).unwrap();
                let pred = skewed_wcs.sky_to_tan_pixel(sky[0], sky[1]).unwrap();
                matches.push(Correspondence {
                    predicted: pred,
                    measured: [mx, my],
                    weight: 1.0,
                    sky: Some(sky),
                });
            }
        }

        // Blind bottom-right test star before recentering has massive keystone error.
        let blind_sky = true_wcs.pixel_to_tan_sky(4400.0, 3100.0).unwrap();
        let blind_before = skewed_wcs.sky_to_tan_pixel(blind_sky[0], blind_sky[1]).unwrap();
        let err_before = (blind_before[0] - 4400.0).hypot(blind_before[1] - 3100.0);
        assert!(err_before > 40.0, "expected >40px off-axis keystone before fix, got {err_before}");

        let changed = recenter_tan_wcs(&mut skewed_wcs, &matches);
        assert!(changed, "recenter_tan_wcs should accept exact optical-center fit");

        let blind_after = skewed_wcs.sky_to_tan_pixel(blind_sky[0], blind_sky[1]).unwrap();
        let err_after = (blind_after[0] - 4400.0).hypot(blind_after[1] - 3100.0);
        assert!(err_after < 0.5, "blind corner error after recenter was {err_after}");
    }

    #[test]
    fn preserves_cropped_frame_tangent_plane_when_recenter_does_not_improve() {
        // Simulate a heavily cropped sub-frame where true tangent point is at (500, -1500),
        // far outside the 2000x1500 crop, and correspondences match the crop's exact WCS.
        let true_wcs = build_true_wide_wcs(180.0, 25.0, 15.0, 40.0, 2000, 1500, [500.0, -1500.0]);
        let mut crop_wcs = true_wcs.clone();
        let mut matches = Vec::new();
        for ix in 0..5 {
            for iy in 0..4 {
                let mx = 200.0 + f64::from(ix) * 400.0;
                let my = 150.0 + f64::from(iy) * 350.0;
                let sky = true_wcs.pixel_to_tan_sky(mx, my).unwrap();
                matches.push(Correspondence {
                    predicted: [mx, my],
                    measured: [mx, my],
                    weight: 1.0,
                    sky: Some(sky),
                });
            }
        }
        assert!(!recenter_tan_wcs(&mut crop_wcs, &matches));
        assert!((crop_wcs.crpix[0] - 501.0).abs() < 1e-6);
    }

    #[test]
    fn analyzes_optional_real_correspondence_fixture() {
        let Some(path) = std::env::var_os("ASTROLABE_CORR_FIXTURE") else {
            return;
        };
        let matches = read_correspondences(Path::new(&path)).unwrap();
        assert!(matches.len() >= 16);
        let solver = [1067.0, 1600.0];
        let output = [3712.0, 5568.0];
        let before = baseline_rms(&matches, solver, output);
        let (model, keep) = robust_fit(&matches, solver, output, 2, 0.0, 30.0)
            .expect("the real fixture must produce a quadratic refinement");
        let inliers: Vec<_> = matches
            .iter()
            .zip(&keep)
            .filter_map(|(item, kept)| kept.then_some(item.clone()))
            .collect();
        let after = corrected_rms(&model, &inliers, solver, output, 30.0);
        assert!(keep.iter().filter(|kept| **kept).count() >= 18);
        assert!(
            after < before * 0.2,
            "{after} should be much smaller than {before}"
        );
    }

    #[test]
    fn rejects_impossible_linear_system() {
        assert!(solve_system([[0.0; MAX_TERMS + 2]; MAX_TERMS], 6).is_none());
    }

    fn card(key: &str, value: &str) -> String {
        format!("{key:<8}= {value:<70}")
    }

    #[test]
    fn parses_repeat_counts_in_fits_columns() {
        let mut primary = vec![b' '; 2880];
        primary[..80].copy_from_slice(card("SIMPLE", "T").as_bytes());
        primary[80..160].copy_from_slice(card("END", "").as_bytes());
        let mut table = vec![b' '; 2880 + 88];
        let cards = [
            ("XTENSION", "BINTABLE"),
            ("NAXIS1", "88"),
            ("NAXIS2", "1"),
            ("TFIELDS", "13"),
            ("TFORM1", "1D"),
            ("TFORM2", "1D"),
            ("TFORM3", "1D"),
            ("TFORM4", "1D"),
            ("TFORM5", "1D"),
            ("TFORM6", "1D"),
            ("TFORM7", "1D"),
            ("TFORM8", "1D"),
            ("TFORM9", "1J"),
            ("TFORM10", "1J"),
            ("TFORM11", "1D"),
            ("TFORM12", "1E"),
            ("TFORM13", "1E"),
            ("END", ""),
        ];
        for (index, (key, value)) in cards.into_iter().enumerate() {
            table[index * 80..(index + 1) * 80].copy_from_slice(card(key, value).as_bytes());
        }
        let row = &mut table[2880..];
        for (offset, value) in [
            (0usize, 110.0_f64),
            (8, 220.0),
            (32, 111.0),
            (40, 219.0),
            (48, 260.0),
            (56, 35.0),
            (72, 1.0),
        ] {
            row[offset..offset + 8].copy_from_slice(&value.to_be_bytes());
        }
        let bytes = [primary, table].concat();
        let matches = parse_correspondences(&bytes).unwrap();
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].predicted, [111.0, 219.0]);
        assert_eq!(matches[0].measured, [110.0, 220.0]);
        assert_eq!(matches[0].sky, Some([260.0, 35.0]));
    }
}
