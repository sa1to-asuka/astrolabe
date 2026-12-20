//! Fast image import, deterministic preview caches, 16-bit linear imaging and lazy export preparation.
use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    io::{BufReader, BufWriter},
    path::{Path, PathBuf},
    time::Instant,
};
use image::{
    codecs::{
        jpeg::JpegEncoder,
        png::{CompressionType, FilterType, PngEncoder},
    },
    metadata::Orientation,
    DynamicImage, ImageDecoder, ImageEncoder, ImageFormat, ImageReader, Rgb, RgbImage,
};
use rayon::prelude::*;
use tauri::State;
use uuid::Uuid;
use crate::{fits, models::*, raw, runtime::*, wcs::WcsSolution};

#[derive(Clone)]
pub(crate) struct LinearImage {
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) pixels: Vec<[f32; 3]>,
}

#[inline]
pub(crate) fn srgb_to_linear(v: f32) -> f32 {
    let v = v.clamp(0.0, 1.0);
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

#[inline]
pub(crate) fn linear_to_srgb(v: f32) -> f32 {
    let v = v.clamp(0.0, 1.0);
    if v <= 0.0031308 {
        v * 12.92
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    }
}

pub(crate) fn downsample_linear(img: &LinearImage, max_edge: u32) -> LinearImage {
    let long = img.width.max(img.height);
    if long <= max_edge || max_edge == 0 {
        return img.clone();
    }
    let scale = max_edge as f64 / long as f64;
    let nw = ((img.width as f64) * scale).round().max(1.0) as u32;
    let nh = ((img.height as f64) * scale).round().max(1.0) as u32;
    let sw = img.width as usize;
    let sh = img.height as usize;
    let dw = nw as usize;
    let dh = nh as usize;
    let mut out = vec![[0.0f32; 3]; dw * dh];

    out.par_chunks_mut(dw).enumerate().for_each(|(dy, row_out)| {
        let sy0 = ((dy as f64) * (sh as f64) / (dh as f64)).floor() as usize;
        let sy1 = (((dy + 1) as f64) * (sh as f64) / (dh as f64))
            .ceil()
            .min(sh as f64) as usize;
        let sy1 = sy1.max(sy0 + 1).min(sh);
        for dx in 0..dw {
            let sx0 = ((dx as f64) * (sw as f64) / (dw as f64)).floor() as usize;
            let sx1 = (((dx + 1) as f64) * (sw as f64) / (dw as f64))
                .ceil()
                .min(sw as f64) as usize;
            let sx1 = sx1.max(sx0 + 1).min(sw);
            let mut sum = [0.0f32; 3];
            let mut count = 0.0f32;
            for sy in sy0..sy1 {
                let row = &img.pixels[sy * sw..(sy + 1) * sw];
                for sx in sx0..sx1 {
                    let p = row[sx];
                    sum[0] += p[0];
                    sum[1] += p[1];
                    sum[2] += p[2];
                    count += 1.0;
                }
            }
            if count > 0.0 {
                row_out[dx] = [sum[0] / count, sum[1] / count, sum[2] / count];
            }
        }
    });
    LinearImage {
        width: nw,
        height: nh,
        pixels: out,
    }
}

pub(crate) fn linear_to_rgb8(img: &LinearImage) -> RgbImage {
    let mut raw = vec![0u8; img.pixels.len() * 3];
    raw.par_chunks_mut(3)
        .zip(img.pixels.par_iter())
        .for_each(|(dst, src)| {
            dst[0] = (linear_to_srgb(src[0]) * 255.0).round().clamp(0.0, 255.0) as u8;
            dst[1] = (linear_to_srgb(src[1]) * 255.0).round().clamp(0.0, 255.0) as u8;
            dst[2] = (linear_to_srgb(src[2]) * 255.0).round().clamp(0.0, 255.0) as u8;
        });
    RgbImage::from_raw(img.width, img.height, raw).unwrap_or_else(|| RgbImage::new(1, 1))
}

pub(crate) fn dynamic_to_linear_f32(img: &DynamicImage, already_linear: bool) -> LinearImage {
    let width = img.width();
    let height = img.height();
    let pixels = match img {
        DynamicImage::ImageRgb16(buf) => buf
            .pixels()
            .map(|p| {
                let r = p[0] as f32 / 65535.0;
                let g = p[1] as f32 / 65535.0;
                let b = p[2] as f32 / 65535.0;
                if already_linear {
                    [r, g, b]
                } else {
                    [srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b)]
                }
            })
            .collect(),
        DynamicImage::ImageRgba16(buf) => buf
            .pixels()
            .map(|p| {
                let r = p[0] as f32 / 65535.0;
                let g = p[1] as f32 / 65535.0;
                let b = p[2] as f32 / 65535.0;
                if already_linear {
                    [r, g, b]
                } else {
                    [srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b)]
                }
            })
            .collect(),
        DynamicImage::ImageLuma16(buf) => buf
            .pixels()
            .map(|p| {
                let v = p[0] as f32 / 65535.0;
                let lin = if already_linear { v } else { srgb_to_linear(v) };
                [lin, lin, lin]
            })
            .collect(),
        _ => img
            .to_rgb8()
            .pixels()
            .map(|p| {
                [
                    srgb_to_linear(p[0] as f32 / 255.0),
                    srgb_to_linear(p[1] as f32 / 255.0),
                    srgb_to_linear(p[2] as f32 / 255.0),
                ]
            })
            .collect(),
    };
    LinearImage {
        width,
        height,
        pixels,
    }
}

pub(crate) fn save_tiff16(path: &Path, img: &LinearImage, linear_scale: bool) -> Result<(), String> {
    let mut raw = vec![0u16; img.pixels.len() * 3];
    raw.par_chunks_mut(3)
        .zip(img.pixels.par_iter())
        .for_each(|(dst, src)| {
            for c in 0..3 {
                let v = if linear_scale {
                    src[c].clamp(0.0, 1.0)
                } else {
                    linear_to_srgb(src[c])
                };
                dst[c] = (v * 65535.0).round().clamp(0.0, 65535.0) as u16;
            }
        });
    let buf: image::ImageBuffer<Rgb<u16>, Vec<u16>> =
        image::ImageBuffer::from_raw(img.width, img.height, raw).ok_or("TIFF 缓冲构建失败")?;
    DynamicImage::ImageRgb16(buf)
        .save_with_format(path, ImageFormat::Tiff)
        .map_err(|e| format!("保存 16-bit TIFF 失败：{e}"))
}

fn stretch_preview_for_fits(lin: &LinearImage) -> LinearImage {
    // Gentle linked MTF auto-stretch purely for previewing dark linear FITS files.
    let step = (lin.pixels.len() / 20_000).max(1);
    let mut lum: Vec<f32> = lin
        .pixels
        .iter()
        .step_by(step)
        .map(|p| 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2])
        .filter(|v| v.is_finite())
        .collect();
    if lum.is_empty() {
        return lin.clone();
    }
    lum.sort_by(|a, b| a.total_cmp(b));
    let med = lum[lum.len() / 2];
    if med >= 0.14 || med <= 1e-6 {
        return lin.clone();
    }
    let mut devs: Vec<f32> = lum.iter().map(|&v| (v - med).abs()).collect();
    devs.sort_by(|a, b| a.total_cmp(b));
    let sigma = (1.4826 * devs[devs.len() / 2]).max(1e-5);
    let shadow = (med - 2.6 * sigma).max(0.0);
    let norm_med = ((med - shadow) / (1.0 - shadow).max(1e-5)).clamp(1e-4, 0.45);
    let target = 0.20f32;
    let m = (norm_med * (target - 1.0)) / (norm_med * (2.0 * target - 1.0) - target);
    let m = m.clamp(0.005, 0.49);
    let pixels = lin
        .pixels
        .par_iter()
        .map(|p| {
            let mut out = [0.0f32; 3];
            for c in 0..3 {
                let x = ((p[c] - shadow) / (1.0 - shadow).max(1e-5)).clamp(0.0, 1.0);
                out[c] = if x <= 0.0 {
                    0.0
                } else if x >= 1.0 {
                    1.0
                } else {
                    ((m - 1.0) * x) / ((2.0 * m - 1.0) * x - m)
                };
            }
            out
        })
        .collect();
    LinearImage {
        width: lin.width,
        height: lin.height,
        pixels,
    }
}

pub(crate) fn load_linear_f32(
    path: &Path,
    max_edge: Option<u32>,
    use_raw_linear: bool,
) -> Result<(LinearImage, bool), String> {
    let is_internal_linear = path
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|n| n == "linear.tif");

    if fits::is_fits_path(path) {
        let (full, _) = fits::read_fits_linear(path)?;
        let out = match max_edge {
            Some(edge) => downsample_linear(&full, edge),
            None => full,
        };
        return Ok((out, true));
    }

    if raw::is_raw(path) {
        if use_raw_linear {
            return raw::decode_linear_rgb(path, max_edge);
        }
        let (img, _, _) = raw::preview(path, max_edge)?;
        return Ok((dynamic_to_linear_f32(&img, false), false));
    }

    let (img, _, _) = decode(path, max_edge)?;
    let is_high_depth = matches!(
        img,
        DynamicImage::ImageRgb16(_) | DynamicImage::ImageRgba16(_) | DynamicImage::ImageLuma16(_)
    );
    Ok((
        dynamic_to_linear_f32(&img, is_internal_linear),
        is_internal_linear || is_high_depth,
    ))
}

pub(crate) fn register_generated_asset(
    app: &tauri::AppHandle,
    state: &Workspace,
    name: String,
    linear: &LinearImage,
    tag: &str,
    camera: CameraMetadata,
) -> Result<ImageAsset, String> {
    let start = Instant::now();
    let id = format!("{tag}-{}", &Uuid::new_v4().simple().to_string()[..12]);
    let dir = storage(app)?.join("images").join(&id);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let linear_path = dir.join("linear.tif");
    save_tiff16(&linear_path, linear, true)?;
    let bytes = fs::metadata(&linear_path).map(|m| m.len()).unwrap_or(0);

    let preview_lin = downsample_linear(linear, 2400);
    let preview_dyn = DynamicImage::ImageRgb8(linear_to_rgb8(&preview_lin));
    let preview = dir.join("preview.jpg");
    JpegEncoder::new_with_quality(
        BufWriter::new(fs::File::create(&preview).map_err(|e| e.to_string())?),
        90,
    )
    .encode_image(&preview_dyn)
    .map_err(|e| e.to_string())?;

    let solver_dyn = preview_dyn.thumbnail(1600, 1600);
    let solver = dir.join("solver.png");
    png_fast(&solver, &solver_dyn)?;
    let thumb_path = write_thumb(&dir, &preview_dyn);

    let asset = ImageAsset {
        id: id.clone(),
        name,
        path: dir.join("export.png").to_string_lossy().into(),
        preview_path: preview.to_string_lossy().into(),
        thumb_path,
        solver_path: solver.to_string_lossy().into(),
        original_path: linear_path.to_string_lossy().into(),
        width: linear.width,
        height: linear.height,
        bytes,
        is_raw: false,
        import_ms: start.elapsed().as_millis() as u64,
        cache_hit: false,
        cache_version: 4,
        kind: Some(tag.to_owned()),
        camera,
    };
    fs::write(
        dir.join("asset.json"),
        serde_json::to_vec(&asset).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    state
        .assets
        .lock()
        .map_err(|_| lock_error())?
        .insert(id, asset.clone());
    Ok(asset)
}

fn exif_number(field: Option<&exif::Field>) -> Option<f64> {
    let value = &field?.value;
    let number = match value {
        exif::Value::Rational(values) => values
            .first()
            .and_then(|value| (value.denom != 0).then(|| value.num as f64 / value.denom as f64)),
        exif::Value::SRational(values) => values
            .first()
            .and_then(|value| (value.denom != 0).then(|| value.num as f64 / value.denom as f64)),
        exif::Value::Short(values) => values.first().map(|value| f64::from(*value)),
        exif::Value::Long(values) => values.first().map(|value| f64::from(*value)),
        exif::Value::SShort(values) => values.first().map(|value| f64::from(*value)),
        exif::Value::SLong(values) => values.first().map(|value| f64::from(*value)),
        exif::Value::Float(values) => values.first().map(|value| f64::from(*value)),
        exif::Value::Double(values) => values.first().copied(),
        _ => None,
    };
    number.filter(|value| value.is_finite() && *value > 0.0)
}

fn exif_text(exif: &exif::Exif, tag: exif::Tag) -> Option<String> {
    let field = exif.get_field(tag, exif::In::PRIMARY)?;
    if let exif::Value::Ascii(values) = &field.value {
        return values
            .iter()
            .map(|bytes| {
                let value = String::from_utf8_lossy(bytes);
                let value = value.trim_matches('\0').trim();
                value
                    .strip_prefix('"')
                    .unwrap_or(value)
                    .trim_end_matches('"')
                    .to_owned()
            })
            .find(|value| !value.is_empty());
    }
    let value = field.display_value().to_string();
    Some(value.trim_matches('\0').trim().trim_matches('"').to_owned())
        .filter(|value| !value.is_empty())
}

fn exif_datetime(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    if bytes.len() < 19
        || bytes[4] != b':'
        || bytes[7] != b':'
        || !bytes[10].is_ascii_whitespace()
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return None;
    }
    if !bytes[..19]
        .iter()
        .enumerate()
        .all(|(index, value)| matches!(index, 4 | 7 | 10 | 13 | 16) || value.is_ascii_digit())
    {
        return None;
    }
    Some(format!(
        "{}-{}-{}T{}",
        &value[..4],
        &value[5..7],
        &value[8..10],
        &value[11..19]
    ))
}

fn exif_timezone(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    if bytes.len() < 6 || !matches!(bytes[0], b'+' | b'-') || bytes[3] != b':' {
        return None;
    }
    if !bytes
        .iter()
        .enumerate()
        .all(|(index, value)| matches!(index, 0 | 3) || value.is_ascii_digit())
    {
        return None;
    }
    Some(value[..6].to_owned())
}

fn camera_metadata(path: &Path, width: u32, height: u32) -> CameraMetadata {
    let Ok(mut file) = fs::File::open(path) else {
        return CameraMetadata::default();
    };
    let Ok(exif) = exif::Reader::new().read_from_container(&mut BufReader::new(&mut file)) else {
        return CameraMetadata::default();
    };
    let local = |tag| exif.get_field(tag, exif::In::PRIMARY);
    let focal_length_mm = exif_number(local(exif::Tag::FocalLength));
    let focal_length_35mm = exif_number(local(exif::Tag::FocalLengthIn35mmFilm));
    let sensor_width = if width > height { 36.0 } else { 24.0 };
    let fov_width_deg = focal_length_35mm
        .map(|focal| 2.0 * (sensor_width / (2.0 * focal)).atan().to_degrees() * 1.035);
    CameraMetadata {
        make: exif_text(&exif, exif::Tag::Make),
        model: exif_text(&exif, exif::Tag::Model),
        lens: exif_text(&exif, exif::Tag::LensModel),
        focal_length_mm,
        focal_length_35mm,
        aperture: exif_number(local(exif::Tag::FNumber)),
        exposure_seconds: exif_number(local(exif::Tag::ExposureTime)),
        iso: exif_number(local(exif::Tag::PhotographicSensitivity))
            .map(|value| value.round() as u32),
        fov_width_deg,
        captured_at: exif_text(&exif, exif::Tag::DateTimeOriginal)
            .or_else(|| exif_text(&exif, exif::Tag::DateTimeDigitized))
            .and_then(|value| exif_datetime(&value)),
        captured_timezone: exif_text(&exif, exif::Tag::OffsetTimeOriginal)
            .or_else(|| exif_text(&exif, exif::Tag::OffsetTimeDigitized))
            .and_then(|value| exif_timezone(&value)),
    }
}

fn orientation(path: &Path) -> Orientation {
    let value = fs::File::open(path)
        .ok()
        .and_then(|f| exif::Reader::new().read_from_container(&mut BufReader::new(f)).ok())
        .and_then(|exif| {
            exif.get_field(exif::Tag::Orientation, exif::In::PRIMARY)
                .and_then(|f| f.value.get_uint(0))
        });
    Orientation::from_exif(value.unwrap_or(1) as u8).unwrap_or(Orientation::NoTransforms)
}

/// JPEG IDCT scaling avoids decoding 20+ megapixels for a 1600–2400px preview.
pub(crate) fn decode(path: &Path, max_edge: Option<u32>) -> Result<(DynamicImage, u32, u32), String> {
    if fits::is_fits_path(path) {
        let (lin, _) = fits::read_fits_linear(path)?;
        let (w, h) = (lin.width, lin.height);
        let scaled = match max_edge {
            Some(edge) => downsample_linear(&lin, edge),
            None => lin,
        };
        let stretched = stretch_preview_for_fits(&scaled);
        return Ok((DynamicImage::ImageRgb8(linear_to_rgb8(&stretched)), w, h));
    }
    if raw::is_raw(path) {
        return raw::preview(path, max_edge);
    }
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if matches!(ext.as_str(), "jpg" | "jpeg") && max_edge.is_some() {
        let mut decoder = jpeg_decoder::Decoder::new(BufReader::new(
            fs::File::open(path).map_err(|e| e.to_string())?,
        ));
        decoder.read_info().map_err(|e| e.to_string())?;
        let info = decoder.info().ok_or("JPEG 缺少图像信息")?;
        let edge = max_edge.unwrap();
        let ratio = (edge as f64 / info.width.max(info.height) as f64).min(1.0);
        decoder
            .scale(
                (f64::from(info.width) * ratio).ceil() as u16,
                (f64::from(info.height) * ratio).ceil() as u16,
            )
            .map_err(|e| e.to_string())?;
        let data = decoder.decode().map_err(|e| e.to_string())?;
        let scaled = decoder.info().ok_or("JPEG 解码失败")?;
        let image = match scaled.pixel_format {
            jpeg_decoder::PixelFormat::RGB24 => DynamicImage::ImageRgb8(
                image::RgbImage::from_raw(scaled.width.into(), scaled.height.into(), data)
                    .ok_or("JPEG 数据尺寸异常")?,
            ),
            jpeg_decoder::PixelFormat::L8 => DynamicImage::ImageLuma8(
                image::GrayImage::from_raw(scaled.width.into(), scaled.height.into(), data)
                    .ok_or("JPEG 数据尺寸异常")?,
            ),
            _ => return decode_full(path, max_edge),
        };
        let o = orientation(path);
        let (mut w, mut h) = (u32::from(info.width), u32::from(info.height));
        let mut image = image;
        image.apply_orientation(o);
        if matches!(
            o,
            Orientation::Rotate90
                | Orientation::Rotate270
                | Orientation::Rotate90FlipH
                | Orientation::Rotate270FlipH
        ) {
            std::mem::swap(&mut w, &mut h);
        }
        return Ok((image.thumbnail(edge, edge), w, h));
    }
    decode_full(path, max_edge)
}

fn decode_full(path: &Path, max_edge: Option<u32>) -> Result<(DynamicImage, u32, u32), String> {
    let reader = ImageReader::open(path)
        .map_err(|e| e.to_string())?
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    let mut decoder = reader
        .into_decoder()
        .map_err(|e| format!("无法解码照片：{e}"))?;
    let (w, h) = decoder.dimensions();
    if u64::from(w) * u64::from(h) > 120_000_000 {
        return Err("照片超过 1.2 亿像素".into());
    }
    let o = decoder.orientation().map_err(|e| e.to_string())?;
    let mut image = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    image.apply_orientation(o);
    let (w, h) = (image.width(), image.height());
    Ok((
        if let Some(edge) = max_edge {
            image.thumbnail(edge, edge)
        } else {
            image
        },
        w,
        h,
    ))
}

pub(crate) fn png_fast(path: &Path, image: &DynamicImage) -> Result<(), String> {
    let rgb = image.to_rgb8();
    let writer = BufWriter::new(fs::File::create(path).map_err(|e| e.to_string())?);
    PngEncoder::new_with_quality(writer, CompressionType::Fast, FilterType::Sub)
        .write_image(
            rgb.as_raw(),
            rgb.width(),
            rgb.height(),
            image::ExtendedColorType::Rgb8,
        )
        .map_err(|e| e.to_string())
}

fn write_thumb(dir: &Path, image: &DynamicImage) -> Option<String> {
    let thumb = image.thumbnail(360, 360);
    let path = dir.join("thumb.jpg");
    let file = fs::File::create(&path).ok()?;
    JpegEncoder::new_with_quality(BufWriter::new(file), 82)
        .encode_image(&thumb)
        .ok()?;
    Some(path.to_string_lossy().into())
}

pub(crate) fn import_photo(
    app: &tauri::AppHandle,
    path: &Path,
    name: String,
) -> Result<ImageAsset, String> {
    let start = Instant::now();
    let path = path.canonicalize().map_err(|e| format!("无法读取照片：{e}"))?;
    let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > 512 * 1024 * 1024 {
        return Err("请选择 512 MB 以内的照片".into());
    }
    let mut hash = DefaultHasher::new();
    "preview-v6-capture-time".hash(&mut hash);
    path.hash(&mut hash);
    meta.len().hash(&mut hash);
    meta.modified().ok().hash(&mut hash);
    let id = format!("{:016x}", hash.finish());
    let dir = storage(app)?.join("images").join(&id);
    let manifest = dir.join("asset.json");
    if let Ok(bytes) = fs::read(&manifest) {
        if let Ok(mut asset) = serde_json::from_slice::<ImageAsset>(&bytes) {
            if asset.cache_version == 4
                && Path::new(&asset.preview_path).is_file()
                && Path::new(&asset.solver_path).is_file()
            {
                let has_thumb = asset
                    .thumb_path
                    .as_deref()
                    .is_some_and(|p| Path::new(p).is_file());
                if !has_thumb {
                    if let Ok(preview_img) = image::open(&asset.preview_path) {
                        asset.thumb_path = write_thumb(&dir, &preview_img);
                        if let Ok(updated) = serde_json::to_vec(&asset) {
                            let _ = fs::write(&manifest, updated);
                        }
                    }
                }
                asset.cache_hit = true;
                asset.import_ms = start.elapsed().as_millis() as u64;
                return Ok(asset);
            }
        }
    }
    let (image, width, height) = decode(&path, Some(2400))?;
    if width < 64 || height < 64 {
        return Err("照片尺寸过小".into());
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let preview = dir.join("preview.jpg");
    let solver = dir.join("solver.png");
    JpegEncoder::new_with_quality(
        BufWriter::new(fs::File::create(&preview).map_err(|e| e.to_string())?),
        88,
    )
    .encode_image(&image)
    .map_err(|e| e.to_string())?;
    let thumb_path = write_thumb(&dir, &image);
    let small = image.thumbnail(1600, 1600);
    png_fast(&solver, &small)?;
    let asset = ImageAsset {
        id,
        name,
        path: dir.join("export.png").to_string_lossy().into(),
        preview_path: preview.to_string_lossy().into(),
        thumb_path,
        solver_path: solver.to_string_lossy().into(),
        original_path: path.to_string_lossy().into(),
        width,
        height,
        bytes: meta.len(),
        is_raw: raw::is_raw(&path),
        import_ms: start.elapsed().as_millis() as u64,
        cache_hit: false,
        cache_version: 4,
        kind: if fits::is_fits_path(&path) { Some("original".into()) } else { None },
        camera: if fits::is_fits_path(&path) {
            fits::read_fits_linear(&path).map(|(_, m)| m).unwrap_or_default()
        } else {
            camera_metadata(&path, width, height)
        },
    };
    fs::write(
        manifest,
        serde_json::to_vec(&asset).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    Ok(asset)
}

#[tauri::command]
pub(crate) async fn import_image(
    app: tauri::AppHandle,
    state: State<'_, Workspace>,
    path: String,
) -> Result<ImageAsset, String> {
    let source = PathBuf::from(path);
    let name = source
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let handle = app.clone();
    let asset = tauri::async_runtime::spawn_blocking(move || import_photo(&handle, &source, name))
        .await
        .map_err(|e| e.to_string())??;
    state
        .assets
        .lock()
        .map_err(|_| lock_error())?
        .insert(asset.id.clone(), asset.clone());
    Ok(asset)
}

#[tauri::command]
pub(crate) async fn import_example(
    app: tauri::AppHandle,
    state: State<'_, Workspace>,
) -> Result<ImageAsset, String> {
    let source = storage(&app)?.join("example.jpg");
    fs::write(&source, include_bytes!("../../public/example/sky.jpg"))
        .map_err(|e| e.to_string())?;
    import_image(app, state, source.to_string_lossy().into()).await
}

#[tauri::command]
pub(crate) fn close_image(state: State<'_, Workspace>, asset_id: String) -> Result<(), String> {
    state
        .assets
        .lock()
        .map_err(|_| lock_error())?
        .remove(&asset_id);
    if let Ok(mut cache) = state.preview_cache.lock() {
        cache.retain_not_prefix(&asset_id);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn prepare_export(
    state: State<'_, Workspace>,
    asset_id: String,
) -> Result<String, String> {
    let asset = state
        .assets
        .lock()
        .map_err(|_| lock_error())?
        .get(&asset_id)
        .cloned()
        .ok_or("照片已关闭")?;
    tauri::async_runtime::spawn_blocking(move || prepare_export_asset(&asset))
        .await
        .map_err(|e| e.to_string())?
}

pub(crate) fn prepare_export_asset(asset: &ImageAsset) -> Result<String, String> {
    let path = Path::new(&asset.path);
    if !path.is_file() {
        let orig = Path::new(&asset.original_path);
        let temporary = path.with_file_name("export-pending.png");
        if orig
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|n| n == "linear.tif")
        {
            let (lin, _) = load_linear_f32(orig, None, false)?;
            let dyn_img = DynamicImage::ImageRgb8(linear_to_rgb8(&lin));
            png_fast(&temporary, &dyn_img)?;
        } else {
            let (image, _, _) = decode(orig, None)?;
            png_fast(&temporary, &image)?;
        }
        fs::rename(temporary, path).map_err(|e| e.to_string())?;
    }
    Ok(asset.path.clone())
}

#[tauri::command]
pub(crate) async fn export_fits(
    state: State<'_, Workspace>,
    asset_id: String,
    output_path: String,
    wcs: Option<WcsSolution>,
    bitpix16: Option<bool>,
) -> Result<crate::processing::ExportProcessedResult, String> {
    let asset = state
        .assets
        .lock()
        .map_err(|_| lock_error())?
        .get(&asset_id)
        .cloned()
        .ok_or("找不到照片，可能已关闭")?;
    tauri::async_runtime::spawn_blocking(move || {
        let start = Instant::now();
        let src = Path::new(&asset.original_path);
        let (lin, _) = load_linear_f32(src, None, true)?;
        let out = Path::new(&output_path);
        let use_i16 = bitpix16.unwrap_or(false);
        fits::write_fits_f32(out, &lin, Some(&asset.camera), wcs.as_ref(), use_i16)?;
        let bytes = fs::metadata(out).map(|m| m.len()).unwrap_or(0);
        Ok(crate::processing::ExportProcessedResult {
            path: output_path,
            width: lin.width,
            height: lin.height,
            format: if use_i16 { "fits16".into() } else { "fits32".into() },
            bytes,
            elapsed_ms: start.elapsed().as_millis() as u64,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
