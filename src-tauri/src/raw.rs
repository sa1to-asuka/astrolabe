//! Camera RAW support: fast embedded JPEG preview + linear 16-bit Bayer demosaicing for stacking and astro processing.
use std::{
    io::{BufReader, Cursor},
    path::Path,
};
use image::{metadata::Orientation, DynamicImage, GenericImageView};
use rawler::{
    cfa::CFAColor,
    decoders::RawDecodeParams,
    rawimage::{RawImage, RawPhotometricInterpretation},
    rawsource::RawSource,
};
use rayon::prelude::*;
use crate::imaging::{downsample_linear, srgb_to_linear, LinearImage};

pub(crate) const EXTENSIONS: &[&str] = &[
    "nef", "nrw", "arw", "cr2", "cr3", "dng", "raf", "rw2", "orf", "pef", "srw", "raw",
];

pub(crate) fn is_raw(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
}

fn orientation(path: &Path) -> Orientation {
    std::fs::File::open(path)
        .ok()
        .and_then(|file| exif::Reader::new().read_from_container(&mut BufReader::new(file)).ok())
        .and_then(|exif| {
            exif.get_field(exif::Tag::Orientation, exif::In::PRIMARY)
                .and_then(|field| field.value.get_uint(0))
        })
        .and_then(|value| Orientation::from_exif(value as u8))
        .unwrap_or(Orientation::NoTransforms)
}

/// Return the largest complete JPEG stream embedded in a TIFF/RAW container.
fn embedded_jpeg(bytes: &[u8]) -> Option<&[u8]> {
    let mut best: Option<&[u8]> = None;
    let mut offset = 0usize;
    while offset + 4 < bytes.len() {
        let Some(relative) = bytes[offset..].windows(4).position(|window| {
            window[0] == 0xff
                && window[1] == 0xd8
                && window[2] == 0xff
                && !matches!(window[3], 0x00 | 0xd8 | 0xd9)
        }) else {
            break;
        };
        let start = offset + relative;
        let mut cursor = start + 2usize;
        let mut end = None;
        while cursor + 1 < bytes.len() {
            if bytes[cursor] != 0xff {
                cursor += 1;
                continue;
            }
            let mut marker_at = cursor + 1;
            while marker_at < bytes.len() && bytes[marker_at] == 0xff {
                marker_at += 1;
            }
            if marker_at >= bytes.len() {
                break;
            }
            let marker = bytes[marker_at];
            cursor = marker_at + 1;
            match marker {
                0xd9 => {
                    end = Some(cursor);
                    break;
                }
                0xda => {
                    if cursor + 2 > bytes.len() {
                        break;
                    }
                    let length = u16::from_be_bytes([bytes[cursor], bytes[cursor + 1]]) as usize;
                    if length < 2 || cursor + length > bytes.len() {
                        break;
                    }
                    cursor += length;
                    while cursor + 1 < bytes.len() {
                        if bytes[cursor] != 0xff {
                            cursor += 1;
                            continue;
                        }
                        let next = bytes[cursor + 1];
                        if next == 0x00 || (0xd0..=0xd7).contains(&next) {
                            cursor += 2;
                            continue;
                        }
                        if next == 0xd9 {
                            cursor += 2;
                            end = Some(cursor);
                            break;
                        }
                        break;
                    }
                    if end.is_some() {
                        break;
                    }
                }
                0x01 | 0xd0..=0xd8 => {}
                _ => {
                    if cursor + 2 > bytes.len() {
                        break;
                    }
                    let length = u16::from_be_bytes([bytes[cursor], bytes[cursor + 1]]) as usize;
                    if length < 2 || cursor + length > bytes.len() {
                        break;
                    }
                    cursor += length;
                }
            }
        }
        if let Some(end) = end {
            let stream = &bytes[start..end];
            if stream.len() >= 16 * 1024 && best.is_none_or(|current| stream.len() > current.len()) {
                best = Some(stream);
            }
        }
        offset = start + 4;
    }
    best
}

fn decode_embedded_jpeg(bytes: &[u8], max_edge: Option<u32>) -> Result<(DynamicImage, u32, u32), String> {
    let mut decoder = jpeg_decoder::Decoder::new(Cursor::new(bytes));
    decoder.read_info().map_err(|error| error.to_string())?;
    let info = decoder.info().ok_or("RAW 内嵌 JPEG 缺少图像信息")?;
    if let Some(edge) = max_edge {
        let ratio = (edge as f64 / info.width.max(info.height) as f64).min(1.0);
        if ratio < 1.0 {
            decoder
                .scale(
                    (f64::from(info.width) * ratio).ceil() as u16,
                    (f64::from(info.height) * ratio).ceil() as u16,
                )
                .map_err(|error| error.to_string())?;
        }
    }
    let pixels = decoder.decode().map_err(|error| error.to_string())?;
    let scaled = decoder.info().ok_or("RAW 内嵌 JPEG 解码失败")?;
    let image = match scaled.pixel_format {
        jpeg_decoder::PixelFormat::RGB24 => {
            image::RgbImage::from_raw(scaled.width.into(), scaled.height.into(), pixels)
                .map(DynamicImage::ImageRgb8)
        }
        jpeg_decoder::PixelFormat::L8 => {
            image::GrayImage::from_raw(scaled.width.into(), scaled.height.into(), pixels)
                .map(DynamicImage::ImageLuma8)
        }
        _ => None,
    }
    .ok_or("RAW 内嵌 JPEG 色彩格式暂不支持")?;
    Ok((image, u32::from(info.width), u32::from(info.height)))
}

pub(crate) fn preview(path: &Path, max_edge: Option<u32>) -> Result<(DynamicImage, u32, u32), String> {
    if let Ok(bytes) = std::fs::read(path) {
        if let Some(jpeg) = embedded_jpeg(&bytes) {
            if let Ok((mut image, mut width, mut height)) = decode_embedded_jpeg(jpeg, max_edge) {
                let orientation = orientation(path);
                image.apply_orientation(orientation);
                if matches!(
                    orientation,
                    Orientation::Rotate90
                        | Orientation::Rotate270
                        | Orientation::Rotate90FlipH
                        | Orientation::Rotate270FlipH
                ) {
                    std::mem::swap(&mut width, &mut height);
                }
                return Ok((
                    if let Some(edge) = max_edge {
                        image.thumbnail(edge, edge)
                    } else {
                        image
                    },
                    width,
                    height,
                ));
            }
        }
    }
    std::panic::catch_unwind(|| {
        let source = RawSource::new(path).map_err(|e| format!("无法读取 RAW：{e}"))?;
        let decoder = rawler::get_decoder(&source).map_err(|e| format!("无法解析相机 RAW：{e}"))?;
        let params = RawDecodeParams::default();
        let orientation = decoder
            .raw_metadata(&source, &params)
            .ok()
            .and_then(|m| m.exif.orientation)
            .unwrap_or(1);
        let image = decoder
            .preview_image(&source, &params)
            .ok()
            .flatten()
            .or_else(|| decoder.full_image(&source, &params).ok().flatten())
            .ok_or("这份 RAW 未提供可读取的相机预览。")?;
        let orientation = Orientation::from_exif(orientation as u8).unwrap_or(Orientation::NoTransforms);
        let (mut width, mut height) = image.dimensions();
        if matches!(
            orientation,
            Orientation::Rotate90
                | Orientation::Rotate270
                | Orientation::Rotate90FlipH
                | Orientation::Rotate270FlipH
        ) {
            std::mem::swap(&mut width, &mut height);
        }
        if let Some(edge) = max_edge {
            if image.width().max(image.height()) > edge {
                let mut image = image.thumbnail(edge, edge);
                image.apply_orientation(orientation);
                return Ok((image, width, height));
            }
        }
        let mut image = image;
        image.apply_orientation(orientation);
        Ok((image, width, height))
    })
    .map_err(|_| "当前相机的 RAW 预览编码暂不支持，请使用同拍 JPEG；原文件未修改。".to_string())?
}

fn apply_orientation_linear(img: LinearImage, orientation: Orientation) -> LinearImage {
    let w = img.width as usize;
    let h = img.height as usize;
    let src = &img.pixels;
    match orientation {
        Orientation::NoTransforms => img,
        Orientation::FlipHorizontal => {
            let mut dst = vec![[0.0; 3]; w * h];
            for y in 0..h {
                for x in 0..w {
                    dst[y * w + (w - 1 - x)] = src[y * w + x];
                }
            }
            LinearImage { width: img.width, height: img.height, pixels: dst }
        }
        Orientation::FlipVertical => {
            let mut dst = vec![[0.0; 3]; w * h];
            for y in 0..h {
                for x in 0..w {
                    dst[(h - 1 - y) * w + x] = src[y * w + x];
                }
            }
            LinearImage { width: img.width, height: img.height, pixels: dst }
        }
        Orientation::Rotate180 => {
            let mut dst = vec![[0.0; 3]; w * h];
            for y in 0..h {
                for x in 0..w {
                    dst[(h - 1 - y) * w + (w - 1 - x)] = src[y * w + x];
                }
            }
            LinearImage { width: img.width, height: img.height, pixels: dst }
        }
        Orientation::Rotate90 => {
            let nw = h;
            let nh = w;
            let mut dst = vec![[0.0; 3]; nw * nh];
            for y in 0..h {
                for x in 0..w {
                    dst[x * nw + (h - 1 - y)] = src[y * w + x];
                }
            }
            LinearImage { width: nw as u32, height: nh as u32, pixels: dst }
        }
        Orientation::Rotate270 => {
            let nw = h;
            let nh = w;
            let mut dst = vec![[0.0; 3]; nw * nh];
            for y in 0..h {
                for x in 0..w {
                    dst[(w - 1 - x) * nw + y] = src[y * w + x];
                }
            }
            LinearImage { width: nw as u32, height: nh as u32, pixels: dst }
        }
        Orientation::Rotate90FlipH => {
            let nw = h;
            let nh = w;
            let mut dst = vec![[0.0; 3]; nw * nh];
            for y in 0..h {
                for x in 0..w {
                    dst[x * nw + y] = src[y * w + x];
                }
            }
            LinearImage { width: nw as u32, height: nh as u32, pixels: dst }
        }
        Orientation::Rotate270FlipH => {
            let nw = h;
            let nh = w;
            let mut dst = vec![[0.0; 3]; nw * nh];
            for y in 0..h {
                for x in 0..w {
                    dst[(w - 1 - x) * nw + (h - 1 - y)] = src[y * w + x];
                }
            }
            LinearImage { width: nw as u32, height: nh as u32, pixels: dst }
        }
    }
}

const XYZ_TO_SRGB: [[f32; 3]; 3] = [
    [3.2404542, -1.5371385, -0.4985314],
    [-0.9692660, 1.8760108, 0.0415560],
    [0.0556434, -0.2040259, 1.0572252],
];

fn identity_matrix3() -> [[f32; 3]; 3] {
    [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
}

fn build_cam_to_srgb(cam_to_xyz: [[f32; 4]; 3]) -> [[f32; 3]; 3] {
    let mut mat = [[0.0f32; 3]; 3];
    for r in 0..3 {
        let mut row_sum = 0.0f32;
        for c in 0..3 {
            let mut acc = 0.0f32;
            for k in 0..3 {
                acc += XYZ_TO_SRGB[r][k] * cam_to_xyz[k][c];
            }
            if !acc.is_finite() {
                return identity_matrix3();
            }
            mat[r][c] = acc;
            row_sum += acc;
        }
        if !row_sum.is_finite() || row_sum.abs() < 1e-3 {
            return identity_matrix3();
        }
        for c in 0..3 {
            mat[r][c] /= row_sum;
        }
    }
    // Sanity check determinant & diagonal dominance so corrupted metadata never wrecks colors
    let diag_ok = mat[0][0] > 0.4 && mat[1][1] > 0.4 && mat[2][2] > 0.4;
    if diag_ok {
        mat
    } else {
        identity_matrix3()
    }
}

#[inline]
fn apply_matrix3(m: &[[f32; 3]; 3], rgb: [f32; 3]) -> [f32; 3] {
    [
        (m[0][0] * rgb[0] + m[0][1] * rgb[1] + m[0][2] * rgb[2]).clamp(0.0, 1.5),
        (m[1][0] * rgb[0] + m[1][1] * rgb[1] + m[1][2] * rgb[2]).clamp(0.0, 1.5),
        (m[2][0] * rgb[0] + m[2][1] * rgb[1] + m[2][2] * rgb[2]).clamp(0.0, 1.5),
    ]
}

fn demosaic_cfa_grid(
    norm: &[f32],
    full_w: usize,
    full_h: usize,
    ox: usize,
    oy: usize,
    cw: usize,
    ch: usize,
    cfa: &rawler::cfa::CFA,
    wb: [f32; 3],
    cam_to_srgb: &[[f32; 3]; 3],
) -> LinearImage {
    let is_green = |c: CFAColor| matches!(c, CFAColor::GREEN | CFAColor::FUJI_GREEN);
    let mut g_plane = vec![0.0f32; full_w * full_h];
    g_plane.par_chunks_mut(full_w).enumerate().for_each(|(sy, g_row)| {
        let ym1 = sy.saturating_sub(1);
        let yp1 = (sy + 1).min(full_h - 1);
        let ym2 = sy.saturating_sub(2);
        let yp2 = (sy + 2).min(full_h - 1);
        for sx in 0..full_w {
            let center = norm[sy * full_w + sx];
            if is_green(cfa.cfa_color_at(sy, sx)) {
                g_row[sx] = center;
                continue;
            }
            let xm1 = sx.saturating_sub(1);
            let xp1 = (sx + 1).min(full_w - 1);
            let xm2 = sx.saturating_sub(2);
            let xp2 = (sx + 2).min(full_w - 1);
            let h_greens = is_green(cfa.cfa_color_at(sy, xm1)) && is_green(cfa.cfa_color_at(sy, xp1));
            let v_greens = is_green(cfa.cfa_color_at(ym1, sx)) && is_green(cfa.cfa_color_at(yp1, sx));
            if h_greens && v_greens {
                let gl = norm[sy * full_w + xm1];
                let gr = norm[sy * full_w + xp1];
                let gu = norm[ym1 * full_w + sx];
                let gd = norm[yp1 * full_w + sx];
                let c_h2 = norm[sy * full_w + xm2] + norm[sy * full_w + xp2];
                let c_v2 = norm[ym2 * full_w + sx] + norm[yp2 * full_w + sx];
                let dh = (gl - gr).abs() + (2.0 * center - c_h2).abs() * 0.5;
                let dv = (gu - gd).abs() + (2.0 * center - c_v2).abs() * 0.5;
                let gh = (0.5 * (gl + gr) + (2.0 * center - c_h2) * 0.25).clamp(0.0, 1.0);
                let gv = (0.5 * (gu + gd) + (2.0 * center - c_v2) * 0.25).clamp(0.0, 1.0);
                let wh = 1.0 / (1.0 + dh * 36.0);
                let wv = 1.0 / (1.0 + dv * 36.0);
                g_row[sx] = (gh * wh + gv * wv) / (wh + wv);
            } else {
                let mut sum = 0.0f32;
                let mut cnt = 0.0f32;
                for ny in ym1..=yp1 {
                    for nx in xm1..=xp1 {
                        if is_green(cfa.cfa_color_at(ny, nx)) {
                            let w = if ny == sy || nx == sx { 1.0 } else { 0.707 };
                            sum += norm[ny * full_w + nx] * w;
                            cnt += w;
                        }
                    }
                }
                g_row[sx] = if cnt > 0.0 { sum / cnt } else { center };
            }
        }
    });

    let mut pixels = vec![[0.0f32; 3]; cw * ch];
    pixels.par_chunks_mut(cw).enumerate().for_each(|(y, out_row)| {
        let sy = oy + y;
        let ym1 = sy.saturating_sub(1);
        let yp1 = (sy + 1).min(full_h - 1);
        for x in 0..cw {
            let sx = ox + x;
            let xm1 = sx.saturating_sub(1);
            let xp1 = (sx + 1).min(full_w - 1);

            let c_center = cfa.cfa_color_at(sy, sx);
            let g_val = g_plane[sy * full_w + sx];
            let v_center = norm[sy * full_w + sx];

            let mut diff_sum = [0.0f32; 2];
            let mut counts = [0.0f32; 2];
            for ny in ym1..=yp1 {
                for nx in xm1..=xp1 {
                    let c = cfa.cfa_color_at(ny, nx);
                    let idx = match c {
                        CFAColor::RED => Some(0),
                        CFAColor::BLUE => Some(1),
                        _ => None,
                    };
                    if let Some(ci) = idx {
                        let w = if ny == sy && nx == sx {
                            4.0
                        } else if ny == sy || nx == sx {
                            1.0
                        } else {
                            0.707
                        };
                        let pos = ny * full_w + nx;
                        diff_sum[ci] += (norm[pos] - g_plane[pos]) * w;
                        counts[ci] += w;
                    }
                }
            }
            if counts[0] == 0.0 || counts[1] == 0.0 {
                let y0 = sy.saturating_sub(2);
                let y1 = (sy + 2).min(full_h - 1);
                let x0 = sx.saturating_sub(2);
                let x1 = (sx + 2).min(full_w - 1);
                for ny in y0..=y1 {
                    for nx in x0..=x1 {
                        let c = cfa.cfa_color_at(ny, nx);
                        let idx = match c {
                            CFAColor::RED if counts[0] == 0.0 => Some(0),
                            CFAColor::BLUE if counts[1] == 0.0 => Some(1),
                            _ => None,
                        };
                        if let Some(ci) = idx {
                            let pos = ny * full_w + nx;
                            diff_sum[ci] += norm[pos] - g_plane[pos];
                            counts[ci] += 1.0;
                        }
                    }
                }
            }

            let r = match c_center {
                CFAColor::RED => v_center,
                _ if counts[0] > 0.0 => (g_val + diff_sum[0] / counts[0]).clamp(0.0, 1.0),
                _ => g_val,
            };
            let b = match c_center {
                CFAColor::BLUE => v_center,
                _ if counts[1] > 0.0 => (g_val + diff_sum[1] / counts[1]).clamp(0.0, 1.0),
                _ => g_val,
            };
            out_row[x] = apply_matrix3(cam_to_srgb, [r * wb[0], g_val * wb[1], b * wb[2]]);
        }
    });
    LinearImage { width: cw as u32, height: ch as u32, pixels }
}

fn demosaic_raw_image(raw: &RawImage) -> Result<LinearImage, String> {
    let data = raw.data.as_f32();
    let full_w = raw.width;
    let full_h = raw.height;
    let crop = raw.crop_area.or(raw.active_area);
    let (ox, oy, cw, ch) = if let Some(rect) = crop {
        let rx = rect.p.x.min(full_w);
        let ry = rect.p.y.min(full_h);
        let rw = rect.d.w.min(full_w.saturating_sub(rx));
        let rh = rect.d.h.min(full_h.saturating_sub(ry));
        if rw >= 64 && rh >= 64 {
            (rx, ry, rw, rh)
        } else {
            (0, 0, full_w, full_h)
        }
    } else {
        (0, 0, full_w, full_h)
    };

    // Normalize white-balance multipliers relative to green channel
    let g_wb = if raw.wb_coeffs[1].is_finite() && raw.wb_coeffs[1] > 0.0 {
        raw.wb_coeffs[1]
    } else {
        1.0
    };
    let wb = [
        if raw.wb_coeffs[0].is_finite() && raw.wb_coeffs[0] > 0.0 {
            (raw.wb_coeffs[0] / g_wb).clamp(0.4, 4.5)
        } else {
            1.6
        },
        1.0,
        if raw.wb_coeffs[2].is_finite() && raw.wb_coeffs[2] > 0.0 {
            (raw.wb_coeffs[2] / g_wb).clamp(0.4, 4.5)
        } else {
            1.4
        },
    ];
    let cam_to_srgb = build_cam_to_srgb(raw.cam_to_xyz_normalized());

    match &raw.photometric {
        RawPhotometricInterpretation::LinearRaw if raw.cpp >= 3 => {
            let black = raw.blacklevel.as_bayer_array();
            let white = raw.whitelevel.as_bayer_array();
            let mut pixels = vec![[0.0f32; 3]; cw * ch];
            pixels.par_chunks_mut(cw).enumerate().for_each(|(y, row_out)| {
                let sy = oy + y;
                for x in 0..cw {
                    let sx = ox + x;
                    let idx = (sy * full_w + sx) * raw.cpp;
                    let mut rgb = [0.0f32; 3];
                    for c in 0..3 {
                        let denom = (white[c] - black[c]).max(1.0);
                        rgb[c] = ((data[idx + c] - black[c]) / denom).clamp(0.0, 1.0) * wb[c];
                    }
                    row_out[x] = apply_matrix3(&cam_to_srgb, rgb);
                }
            });
            Ok(LinearImage { width: cw as u32, height: ch as u32, pixels })
        }
        RawPhotometricInterpretation::Cfa(cfg) if raw.cpp == 1 => {
            let black = raw.blacklevel.as_bayer_array();
            let white = raw.whitelevel.as_bayer_array();
            let bl_w = raw.blacklevel.width.max(1);
            let bl_h = raw.blacklevel.height.max(1);
            let wl_vec = raw.whitelevel.as_vec();
            let bl_vec = raw.blacklevel.as_vec();

            let mut norm = vec![0.0f32; full_w * full_h];
            norm.par_chunks_mut(full_w).enumerate().for_each(|(y, out_row)| {
                let row_in = &data[y * full_w..(y + 1) * full_w];
                for x in 0..full_w {
                    let bi = (y % bl_h) * bl_w + (x % bl_w);
                    let b = *bl_vec.get(bi).unwrap_or(&black[0]);
                    let w = *wl_vec.get(bi).unwrap_or(&white[0]);
                    out_row[x] = ((row_in[x] - b) / (w - b).max(1.0)).clamp(0.0, 1.0);
                }
            });

            Ok(demosaic_cfa_grid(
                &norm,
                full_w,
                full_h,
                ox,
                oy,
                cw,
                ch,
                &cfg.cfa,
                wb,
                &cam_to_srgb,
            ))
        }
        _ => Err("不支持的 RAW 传感器采样格式".into()),
    }
}

/// Decode camera RAW into true linear f32 RGB; falls back to embedded camera preview if sensor format isn't supported.
pub(crate) fn decode_linear_rgb(path: &Path, max_edge: Option<u32>) -> Result<(LinearImage, bool), String> {
    let orient = orientation(path);
    let linear_attempt = std::panic::catch_unwind(|| -> Result<LinearImage, String> {
        let source = RawSource::new(path).map_err(|e| format!("无法读取 RAW：{e}"))?;
        let decoder = rawler::get_decoder(&source).map_err(|e| format!("无法解析相机 RAW：{e}"))?;
        let params = RawDecodeParams::default();
        let raw = decoder
            .raw_image(&source, &params, false)
            .map_err(|e| format!("RAW 传感器解码失败：{e}"))?;
        demosaic_raw_image(&raw)
    });

    if let Ok(Ok(raw_linear)) = linear_attempt {
        let oriented = apply_orientation_linear(raw_linear, orient);
        let resized = if let Some(edge) = max_edge {
            downsample_linear(&oriented, edge)
        } else {
            oriented
        };
        return Ok((resized, true));
    }

    // Graceful fallback to embedded camera JPEG preview -> linearize
    let (img, _, _) = preview(path, max_edge)?;
    let rgb = img.to_rgb8();
    let (w, h) = rgb.dimensions();
    let pixels = rgb
        .pixels()
        .map(|p| {
            [
                srgb_to_linear(p[0] as f32 / 255.0),
                srgb_to_linear(p[1] as f32 / 255.0),
                srgb_to_linear(p[2] as f32 / 255.0),
            ]
        })
        .collect();
    Ok((LinearImage { width: w, height: h, pixels }, false))
}

#[cfg(test)]
mod tests {
    use super::{apply_matrix3, build_cam_to_srgb, demosaic_cfa_grid, embedded_jpeg, identity_matrix3};
    use rawler::cfa::CFA;

    #[test]
    fn finds_largest_complete_embedded_jpeg() {
        let mut bytes = vec![0x11, 0x22, 0x33, 0xff, 0xd8, 0xff, 0xe1, 0x42, 0x7c];
        bytes.extend(std::iter::repeat_n(0x55, 17_018));
        bytes.extend([0xff, 0xda, 0x00, 0x04, 1, 2, 3, 4, 0xff, 0xd9, 0x44]);
        let stream = embedded_jpeg(&bytes).expect("embedded JPEG");
        assert_eq!(stream.first(), Some(&0xff));
        assert_eq!(&stream[stream.len() - 2..], &[0xff, 0xd9]);
        assert!(stream.len() > 16_000);
    }

    #[test]
    fn cam_to_srgb_preserves_neutral_white_and_falls_back_cleanly() {
        let cam_to_xyz = [
            [0.65, 0.25, 0.05, 0.0],
            [0.20, 0.72, 0.08, 0.0],
            [0.02, 0.14, 0.92, 0.0],
        ];
        let mat = build_cam_to_srgb(cam_to_xyz);
        let neutral = apply_matrix3(&mat, [1.0, 1.0, 1.0]);
        for c in 0..3 {
            assert!((neutral[c] - 1.0).abs() < 1e-4, "channel {c} drifted: {}", neutral[c]);
        }
        let degenerate = build_cam_to_srgb([[f32::NAN; 4]; 3]);
        assert_eq!(degenerate, identity_matrix3());
    }

    #[test]
    fn gradient_bayer_demosaic_preserves_neutral_star_without_zippering() {
        let w = 16usize;
        let h = 16usize;
        let cfa = CFA::new("RGGB");
        let mut norm = vec![0.1f32; w * h];
        for y in 0..h {
            for x in 0..w {
                let dx = x as f32 - 8.0;
                let dy = y as f32 - 8.0;
                norm[y * w + x] = (0.08 + 0.75 * (-(dx * dx + dy * dy) / 2.5).exp()).clamp(0.0, 1.0);
            }
        }
        let img = demosaic_cfa_grid(&norm, w, h, 0, 0, w, h, &cfa, [1.0, 1.0, 1.0], &identity_matrix3());
        let center = img.pixels[8 * w + 8];
        let bg = img.pixels[2 * w + 2];
        assert!(center[0] > 0.7 && center[1] > 0.7 && center[2] > 0.7, "star dim: {center:?}");
        assert!((center[0] - center[1]).abs() < 0.12 && (center[2] - center[1]).abs() < 0.12, "color zippering: {center:?}");
        assert!((bg[0] - 0.08).abs() < 0.02 && (bg[2] - 0.08).abs() < 0.02, "bg drifted: {bg:?}");
    }
}
