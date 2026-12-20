//! Pure Rust zero-dependency FITS reader and writer with TAN / TAN-SIP WCS support.
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::Path,
};
use crate::{
    imaging::LinearImage,
    models::CameraMetadata,
    wcs::WcsSolution,
};

const FITS_BLOCK: usize = 2880;
const FITS_CARD: usize = 80;

pub(crate) fn is_fits_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "fits" | "fit" | "fts"))
}

fn pad_to_block(len: usize) -> usize {
    let rem = len % FITS_BLOCK;
    if rem == 0 {
        0
    } else {
        FITS_BLOCK - rem
    }
}

fn parse_fits_card(chunk: &[u8]) -> Option<(String, String)> {
    let line = std::str::from_utf8(chunk).ok()?;
    let key = line[..8].trim().to_ascii_uppercase();
    if key.is_empty() || key == "COMMENT" || key == "HISTORY" {
        return None;
    }
    if key == "END" {
        return Some(("END".into(), String::new()));
    }
    if line.len() < 10 || &line[8..10] != "= " {
        return None;
    }
    let rhs = &line[10..];
    let val = if rhs.trim_start().starts_with('\'') {
        let s = rhs.trim_start();
        let inner = &s[1..];
        let mut out = String::new();
        let mut chars = inner.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '\'' {
                if chars.peek() == Some(&'\'') {
                    out.push('\'');
                    chars.next();
                } else {
                    break;
                }
            } else {
                out.push(c);
            }
        }
        out.trim().to_owned()
    } else {
        rhs.split('/').next().unwrap_or("").trim().to_owned()
    };
    Some((key, val))
}

fn read_header(reader: &mut impl Read) -> Result<Option<HashMap<String, String>>, String> {
    let mut cards = HashMap::new();
    let mut block = [0u8; FITS_BLOCK];
    let mut read_any = false;
    loop {
        match reader.read_exact(&mut block) {
            Ok(()) => read_any = true,
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof && !read_any => {
                return Ok(None);
            }
            Err(e) => return Err(format!("读取 FITS 头失败：{e}")),
        }
        for chunk in block.chunks_exact(FITS_CARD) {
            if let Some((k, v)) = parse_fits_card(chunk) {
                if k == "END" {
                    return Ok(Some(cards));
                }
                cards.insert(k, v);
            }
        }
    }
}

fn hdu_num(cards: &HashMap<String, String>, key: &str) -> Option<f64> {
    cards
        .get(key)
        .and_then(|v| v.replace('D', "E").parse::<f64>().ok())
        .filter(|n| n.is_finite())
}

fn hdu_int(cards: &HashMap<String, String>, key: &str) -> Option<i64> {
    cards.get(key).and_then(|v| v.parse::<i64>().ok())
}

fn extract_camera_metadata(cards: &HashMap<String, String>) -> CameraMetadata {
    let model = cards
        .get("INSTRUME")
        .or_else(|| cards.get("CAMERA"))
        .cloned()
        .filter(|s| !s.is_empty());
    let exposure_seconds = hdu_num(cards, "EXPTIME")
        .or_else(|| hdu_num(cards, "EXPOSURE"))
        .filter(|&v| v > 0.0);
    let iso = hdu_num(cards, "ISOSPEED")
        .or_else(|| hdu_num(cards, "ISO"))
        .or_else(|| hdu_num(cards, "GAIN"))
        .filter(|&v| v > 0.0)
        .map(|v| v.round() as u32);
    let focal_length_mm = hdu_num(cards, "FOCALLEN").filter(|&v| v > 0.0);
    let aperture = hdu_num(cards, "APTDIA")
        .zip(focal_length_mm)
        .and_then(|(d, f)| (d > 0.0).then(|| f / d))
        .or_else(|| hdu_num(cards, "FNUMBER"));
    let captured_at = cards
        .get("DATE-OBS")
        .map(|s| s.trim().to_owned())
        .filter(|s| s.len() >= 10);

    CameraMetadata {
        model,
        exposure_seconds,
        iso,
        focal_length_mm,
        aperture,
        captured_at,
        ..CameraMetadata::default()
    }
}

pub(crate) fn read_fits_linear(path: &Path) -> Result<(LinearImage, CameraMetadata), String> {
    let mut file = fs::File::open(path).map_err(|e| format!("无法打开 FITS 文件：{e}"))?;
    let mut primary_meta = CameraMetadata::default();

    let (cards, bitpix, naxis1, naxis2, naxis3) = loop {
        let Some(cards) = read_header(&mut file)? else {
            return Err("FITS 文件未包含有效图像 HDU".into());
        };
        let meta = extract_camera_metadata(&cards);
        if primary_meta.model.is_none() {
            primary_meta.model = meta.model;
        }
        if primary_meta.exposure_seconds.is_none() {
            primary_meta.exposure_seconds = meta.exposure_seconds;
        }
        if primary_meta.iso.is_none() {
            primary_meta.iso = meta.iso;
        }
        if primary_meta.focal_length_mm.is_none() {
            primary_meta.focal_length_mm = meta.focal_length_mm;
        }
        if primary_meta.captured_at.is_none() {
            primary_meta.captured_at = meta.captured_at;
        }

        let bitpix = hdu_int(&cards, "BITPIX").ok_or("FITS 缺少 BITPIX")?;
        let naxis = hdu_int(&cards, "NAXIS").unwrap_or(0).max(0) as usize;
        if naxis == 0 {
            continue;
        }
        let n1 = hdu_int(&cards, "NAXIS1").unwrap_or(0).max(0) as usize;
        let n2 = if naxis >= 2 {
            hdu_int(&cards, "NAXIS2").unwrap_or(0).max(0) as usize
        } else {
            1
        };
        let n3 = if naxis >= 3 {
            hdu_int(&cards, "NAXIS3").unwrap_or(1).max(1) as usize
        } else {
            1
        };
        let byte_per_sample = (bitpix.unsigned_abs() / 8) as usize;
        if byte_per_sample == 0 {
            return Err(format!("不支持的 FITS BITPIX：{bitpix}"));
        }
        let data_bytes = n1
            .checked_mul(n2)
            .and_then(|v| v.checked_mul(n3))
            .and_then(|v| v.checked_mul(byte_per_sample))
            .ok_or("FITS 尺寸溢出")?;
        if naxis >= 2 && (n3 == 1 || n3 == 3) && n1 > 0 && n2 > 0 {
            break (cards, bitpix, n1, n2, n3);
        }
        // Skip unsupported HDU payload
        let skip = data_bytes + pad_to_block(data_bytes);
        let mut remaining = skip as u64;
        let mut sink = [0u8; 8192];
        while remaining > 0 {
            let chunk = remaining.min(sink.len() as u64) as usize;
            file.read_exact(&mut sink[..chunk])
                .map_err(|e| format!("跳过 FITS 扩展 HDU 失败：{e}"))?;
            remaining -= chunk as u64;
        }
    };

    let sample_count = naxis1 * naxis2 * naxis3;
    if naxis1 as u64 * naxis2 as u64 > 120_000_000 {
        return Err("FITS 图像超过 1.2 亿像素".into());
    }
    let bpp = (bitpix.unsigned_abs() / 8) as usize;
    let payload_len = sample_count * bpp;
    let mut raw = vec![0u8; payload_len];
    file.read_exact(&mut raw)
        .map_err(|e| format!("读取 FITS 像素数据失败：{e}"))?;

    let bzero = hdu_num(&cards, "BZERO").unwrap_or(0.0);
    let bscale = hdu_num(&cards, "BSCALE").unwrap_or(1.0);
    let mut values = Vec::with_capacity(sample_count);

    match bitpix {
        8 => {
            for &b in &raw {
                let v = (b as f64) * bscale + bzero;
                values.push((v / 255.0) as f32);
            }
        }
        16 => {
            for c in raw.chunks_exact(2) {
                let s = i16::from_be_bytes([c[0], c[1]]) as f64;
                let v = s * bscale + bzero;
                values.push((v / 65535.0) as f32);
            }
        }
        32 => {
            for c in raw.chunks_exact(4) {
                let s = i32::from_be_bytes([c[0], c[1], c[2], c[3]]) as f64;
                let v = s * bscale + bzero;
                values.push((v / 4_294_967_295.0) as f32);
            }
        }
        -32 => {
            for c in raw.chunks_exact(4) {
                let s = f32::from_be_bytes([c[0], c[1], c[2], c[3]]) as f64;
                let v = s * bscale + bzero;
                values.push(if v.is_finite() { v as f32 } else { 0.0 });
            }
        }
        -64 => {
            for c in raw.chunks_exact(8) {
                let s = f64::from_be_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]);
                let v = s * bscale + bzero;
                values.push(if v.is_finite() { v as f32 } else { 0.0 });
            }
        }
        _ => return Err(format!("不支持的 FITS BITPIX：{bitpix}")),
    }

    // Normalize out-of-range floating-point FITS data (e.g., ADU 0..65535 stored as f32).
    if matches!(bitpix, -32 | -64) {
        let max_val = values
            .iter()
            .copied()
            .filter(|v| v.is_finite())
            .fold(0.0f32, f32::max);
        let min_val = values
            .iter()
            .copied()
            .filter(|v| v.is_finite())
            .fold(0.0f32, f32::min);
        if max_val > 1.5 {
            let span = (max_val - min_val).max(1e-6);
            for v in &mut values {
                *v = ((*v - min_val) / span).clamp(0.0, 1.0);
            }
        } else {
            for v in &mut values {
                *v = v.clamp(0.0, 1.0);
            }
        }
    } else {
        for v in &mut values {
            *v = v.clamp(0.0, 1.0);
        }
    }

    let top_down = cards
        .get("ROWORDER")
        .is_some_and(|s| s.to_ascii_uppercase().contains("TOP-DOWN"));
    let plane_len = naxis1 * naxis2;
    let mut pixels = vec![[0.0f32; 3]; plane_len];

    for y in 0..naxis2 {
        let src_y = if top_down { y } else { naxis2 - 1 - y };
        for x in 0..naxis1 {
            let src_idx = src_y * naxis1 + x;
            let dst_idx = y * naxis1 + x;
            if naxis3 == 3 {
                pixels[dst_idx] = [
                    values[src_idx],
                    values[plane_len + src_idx],
                    values[plane_len * 2 + src_idx],
                ];
            } else {
                let v = values[src_idx];
                pixels[dst_idx] = [v, v, v];
            }
        }
    }

    Ok((
        LinearImage {
            width: naxis1 as u32,
            height: naxis2 as u32,
            pixels,
        },
        primary_meta,
    ))
}

fn push_card(buf: &mut Vec<u8>, key: &str, value: &str, comment: Option<&str>) {
    let mut card = String::with_capacity(FITS_CARD);
    card.push_str(&format!("{key:<8}= {value}"));
    if let Some(c) = comment {
        if card.len() + 3 + c.len() <= FITS_CARD {
            card.push_str(" / ");
            card.push_str(c);
        }
    }
    let bytes = card.as_bytes();
    let copy_len = bytes.len().min(FITS_CARD);
    let mut slot = [b' '; FITS_CARD];
    slot[..copy_len].copy_from_slice(&bytes[..copy_len]);
    buf.extend_from_slice(&slot);
}

fn fits_str(s: &str) -> String {
    let clean: String = s
        .chars()
        .filter(|c| c.is_ascii() && !c.is_ascii_control())
        .take(64)
        .collect::<String>()
        .replace('\'', "''");
    format!("'{clean:<8}'")
}

pub(crate) fn write_fits_f32(
    path: &Path,
    img: &LinearImage,
    camera: Option<&CameraMetadata>,
    wcs: Option<&WcsSolution>,
    bitpix16: bool,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
        }
    }

    let mut header = Vec::with_capacity(FITS_BLOCK);
    push_card(&mut header, "SIMPLE", "T", Some("Standard FITS format"));
    push_card(
        &mut header,
        "BITPIX",
        &format!("{:>20}", if bitpix16 { 16 } else { -32 }),
        Some(if bitpix16 {
            "16-bit unsigned via BZERO"
        } else {
            "32-bit IEEE float"
        }),
    );
    push_card(&mut header, "NAXIS", &format!("{:>20}", 3), None);
    push_card(&mut header, "NAXIS1", &format!("{:>20}", img.width), Some("Width in pixels"));
    push_card(&mut header, "NAXIS2", &format!("{:>20}", img.height), Some("Height in pixels"));
    push_card(&mut header, "NAXIS3", &format!("{:>20}", 3), Some("RGB planes"));
    push_card(&mut header, "EXTEND", "T", None);
    if bitpix16 {
        push_card(&mut header, "BZERO", &format!("{:>20}", 32768.0), None);
        push_card(&mut header, "BSCALE", &format!("{:>20}", 1.0), None);
    }
    push_card(&mut header, "ROWORDER", &fits_str("TOP-DOWN"), Some("Image row order"));
    push_card(&mut header, "SWCREATE", &fits_str("Astrolabe 1.0"), None);

    if let Some(cam) = camera {
        if let Some(model) = &cam.model {
            push_card(&mut header, "INSTRUME", &fits_str(model), None);
        }
        if let Some(exp) = cam.exposure_seconds {
            push_card(&mut header, "EXPTIME", &format!("{exp:>20.6}"), Some("Exposure time (s)"));
        }
        if let Some(iso) = cam.iso {
            push_card(&mut header, "ISOSPEED", &format!("{iso:>20}"), Some("ISO sensitivity"));
        }
        if let Some(fl) = cam.focal_length_mm {
            push_card(&mut header, "FOCALLEN", &format!("{fl:>20.3}"), Some("Focal length (mm)"));
        }
        if let Some(dt) = &cam.captured_at {
            push_card(&mut header, "DATE-OBS", &fits_str(dt), None);
        }
    }

    if let Some(w) = wcs {
        let has_sip = w.a.is_some() && w.b.is_some();
        push_card(
            &mut header,
            "CTYPE1",
            &fits_str(if has_sip { "RA---TAN-SIP" } else { "RA---TAN" }),
            None,
        );
        push_card(
            &mut header,
            "CTYPE2",
            &fits_str(if has_sip { "DEC--TAN-SIP" } else { "DEC--TAN" }),
            None,
        );
        push_card(&mut header, "EQUINOX", &format!("{:>20.1}", 2000.0), None);
        push_card(&mut header, "CRVAL1", &format!("{:>20.10}", w.crval[0]), Some("RA at ref pixel"));
        push_card(&mut header, "CRVAL2", &format!("{:>20.10}", w.crval[1]), Some("Dec at ref pixel"));
        push_card(&mut header, "CRPIX1", &format!("{:>20.6}", w.crpix[0]), None);
        push_card(&mut header, "CRPIX2", &format!("{:>20.6}", w.crpix[1]), None);
        push_card(&mut header, "CD1_1", &format!("{:>20.12E}", w.cd[0][0]), None);
        push_card(&mut header, "CD1_2", &format!("{:>20.12E}", w.cd[0][1]), None);
        push_card(&mut header, "CD2_1", &format!("{:>20.12E}", w.cd[1][0]), None);
        push_card(&mut header, "CD2_2", &format!("{:>20.12E}", w.cd[1][1]), None);
        if let Some(poly) = &w.a {
            push_card(&mut header, "A_ORDER", &format!("{:>20}", poly.order), None);
            for (i, j, v) in &poly.coefficients {
                push_card(&mut header, &format!("A_{i}_{j}"), &format!("{v:>20.12E}"), None);
            }
        }
        if let Some(poly) = &w.b {
            push_card(&mut header, "B_ORDER", &format!("{:>20}", poly.order), None);
            for (i, j, v) in &poly.coefficients {
                push_card(&mut header, &format!("B_{i}_{j}"), &format!("{v:>20.12E}"), None);
            }
        }
    }

    let mut end_card = [b' '; FITS_CARD];
    end_card[..3].copy_from_slice(b"END");
    header.extend_from_slice(&end_card);
    let hpad = pad_to_block(header.len());
    if hpad > 0 {
        header.resize(header.len() + hpad, b' ');
    }

    let mut file = fs::File::create(path).map_err(|e| format!("创建 FITS 文件失败：{e}"))?;
    file.write_all(&header)
        .map_err(|e| format!("写入 FITS 头失败：{e}"))?;

    let plane_len = img.pixels.len();
    let bpp = if bitpix16 { 2 } else { 4 };
    let data_bytes = plane_len * 3 * bpp;
    let mut plane_buf = Vec::with_capacity(plane_len * bpp);

    for c in 0..3 {
        plane_buf.clear();
        if bitpix16 {
            for p in &img.pixels {
                let u = (p[c].clamp(0.0, 1.0) * 65535.0).round() as i32;
                let s = (u - 32768).clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                plane_buf.extend_from_slice(&s.to_be_bytes());
            }
        } else {
            for p in &img.pixels {
                let v = p[c].clamp(0.0, 1.0);
                plane_buf.extend_from_slice(&v.to_be_bytes());
            }
        }
        file.write_all(&plane_buf)
            .map_err(|e| format!("写入 FITS 像素失败：{e}"))?;
    }

    let dpad = pad_to_block(data_bytes);
    if dpad > 0 {
        file.write_all(&vec![0u8; dpad])
            .map_err(|e| format!("写入 FITS 对齐填充失败：{e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wcs::parse_wcs;
    use uuid::Uuid;

    fn temp_fits_path(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("astrolabe_{}_{name}.fits", Uuid::new_v4().simple()))
    }

    #[test]
    fn fits_rgb_f32_and_wcs_round_trip() {
        let path = temp_fits_path("f32_wcs");
        let wcs = parse_wcs(include_bytes!("../tests/fixtures/sample.wcs"), 8, 6).unwrap();
        let cam = CameraMetadata {
            model: Some("NIKON Z 30".into()),
            exposure_seconds: Some(15.0),
            iso: Some(1250),
            focal_length_mm: Some(21.0),
            captured_at: Some("2026-10-01T22:15:30".into()),
            ..CameraMetadata::default()
        };
        let mut pixels = Vec::with_capacity(48);
        for i in 0..48 {
            let t = i as f32 / 47.0;
            pixels.push([t, (1.0 - t) * 0.8, 0.25 + 0.5 * t]);
        }
        let img = LinearImage { width: 8, height: 6, pixels: pixels.clone() };
        write_fits_f32(&path, &img, Some(&cam), Some(&wcs), false).unwrap();

        let bytes = fs::read(&path).unwrap();
        assert_eq!(bytes.len() % FITS_BLOCK, 0, "FITS file must be 2880-byte aligned");
        let parsed_wcs = parse_wcs(&bytes, 8, 6).unwrap();
        assert!((parsed_wcs.crval[0] - wcs.crval[0]).abs() < 1e-6);
        assert!(parsed_wcs.a.is_some());

        let (loaded, meta) = read_fits_linear(&path).unwrap();
        assert_eq!((loaded.width, loaded.height), (8, 6));
        assert_eq!(meta.model.as_deref(), Some("NIKON Z 30"));
        assert_eq!(meta.iso, Some(1250));
        assert!((meta.exposure_seconds.unwrap() - 15.0).abs() < 1e-4);
        for (a, b) in loaded.pixels.iter().zip(pixels.iter()) {
            assert!((a[0] - b[0]).abs() < 1e-5);
            assert!((a[1] - b[1]).abs() < 1e-5);
            assert!((a[2] - b[2]).abs() < 1e-5);
        }
        let _ = fs::remove_file(path);
    }

    #[test]
    fn fits_rgb_i16_round_trip() {
        let path = temp_fits_path("i16");
        let pixels: Vec<[f32; 3]> = (0..16)
            .map(|i| {
                let v = i as f32 / 15.0;
                [v, v * 0.5, 1.0 - v]
            })
            .collect();
        let img = LinearImage { width: 4, height: 4, pixels: pixels.clone() };
        write_fits_f32(&path, &img, None, None, true).unwrap();

        let (loaded, _) = read_fits_linear(&path).unwrap();
        for (a, b) in loaded.pixels.iter().zip(pixels.iter()) {
            assert!((a[0] - b[0]).abs() < 2e-4);
            assert!((a[1] - b[1]).abs() < 2e-4);
            assert!((a[2] - b[2]).abs() < 2e-4);
        }
        let _ = fs::remove_file(path);
    }

    #[test]
    fn fits_mono_reads_as_grayscale_rgb() {
        let path = temp_fits_path("mono");
        let mut header = Vec::new();
        push_card(&mut header, "SIMPLE", "T", None);
        push_card(&mut header, "BITPIX", &format!("{:>20}", -32), None);
        push_card(&mut header, "NAXIS", &format!("{:>20}", 2), None);
        push_card(&mut header, "NAXIS1", &format!("{:>20}", 2), None);
        push_card(&mut header, "NAXIS2", &format!("{:>20}", 2), None);
        let mut end = [b' '; FITS_CARD];
        end[..3].copy_from_slice(b"END");
        header.extend_from_slice(&end);
        header.resize(header.len() + pad_to_block(header.len()), b' ');
        let mut data = Vec::new();
        for v in [0.1f32, 0.2, 0.8, 0.9] {
            data.extend_from_slice(&v.to_be_bytes());
        }
        data.resize(data.len() + pad_to_block(data.len()), 0);
        header.extend_from_slice(&data);
        fs::write(&path, header).unwrap();

        let (loaded, _) = read_fits_linear(&path).unwrap();
        assert_eq!((loaded.width, loaded.height), (2, 2));
        // Default FITS row order is BOTTOM-UP so row 0 in output is [0.8, 0.9]
        assert!((loaded.pixels[0][0] - 0.8).abs() < 1e-5);
        assert!((loaded.pixels[0][1] - 0.8).abs() < 1e-5);
        assert!((loaded.pixels[2][0] - 0.1).abs() < 1e-5);
        let _ = fs::remove_file(path);
    }
}
