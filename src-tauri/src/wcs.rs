use serde::{Deserialize, Serialize};
use std::{collections::HashMap, fs, path::Path};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Polynomial { pub order: usize, pub coefficients: Vec<(usize, usize, f64)> }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorrectionCoefficient { pub i: usize, pub j: usize, pub dx: f64, pub dy: f64 }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PixelCorrection {
    pub coefficients: Vec<CorrectionCoefficient>,
    pub max_correction_px: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WcsSolution {
    pub crval: [f64; 2], pub crpix: [f64; 2], pub cd: [[f64; 2]; 2],
    #[serde(skip_serializing_if = "Option::is_none")] pub a: Option<Polynomial>,
    #[serde(skip_serializing_if = "Option::is_none")] pub b: Option<Polynomial>,
    #[serde(skip_serializing_if = "Option::is_none")] pub pixel_correction: Option<PixelCorrection>,
    pub width: u32, pub height: u32,
}

impl WcsSolution {
    /// Pixel-centre preserving resize from the solver raster to the oriented original.
    pub fn resize_to(&mut self,width:u32,height:u32) {
        let sx=f64::from(width)/f64::from(self.width);let sy=f64::from(height)/f64::from(self.height);
        self.crpix=[(self.crpix[0]-0.5)*sx+0.5,(self.crpix[1]-0.5)*sy+0.5];
        for row in &mut self.cd {row[0]/=sx;row[1]/=sy;}
        for (poly,axis) in [(&mut self.a,sx),(&mut self.b,sy)] {
            if let Some(poly)=poly {for (i,j,v) in &mut poly.coefficients {*v*=axis/(sx.powi(*i as i32)*sy.powi(*j as i32));}}
        }
        if let Some(correction)=&mut self.pixel_correction {
            correction.max_correction_px*=(sx+sy)/2.0;
        }
        self.width=width;self.height=height;
    }

    /// Standard gnomonic (TAN) projection matching frontend `skyToBasePixel` (0-based pixels).
    pub fn sky_to_tan_pixel(&self, ra_deg: f64, dec_deg: f64) -> Option<[f64; 2]> {
        let rad = std::f64::consts::PI / 180.0;
        let ra0 = self.crval[0] * rad;
        let dec0 = self.crval[1] * rad;
        let d = dec_deg * rad;
        let dra = (ra_deg * rad - ra0 + std::f64::consts::PI)
            .rem_euclid(std::f64::consts::TAU)
            - std::f64::consts::PI;
        let cosc = dec0.sin() * d.sin() + dec0.cos() * d.cos() * dra.cos();
        if cosc <= 1e-6 {
            return None;
        }
        let xi = d.cos() * dra.sin() / cosc / rad;
        let eta = (dec0.cos() * d.sin() - dec0.sin() * d.cos() * dra.cos()) / cosc / rad;
        let det = self.cd[0][0] * self.cd[1][1] - self.cd[0][1] * self.cd[1][0];
        if det.abs() < 1e-16 {
            return None;
        }
        let u = (self.cd[1][1] * xi - self.cd[0][1] * eta) / det;
        let v = (-self.cd[1][0] * xi + self.cd[0][0] * eta) / det;
        let x = self.crpix[0] + u - 1.0;
        let y = self.crpix[1] + v - 1.0;
        (x.is_finite() && y.is_finite()).then_some([x, y])
    }

    /// Inverse gnomonic (TAN) projection from 0-based pixel coordinates to (RA, Dec) degrees.
    pub fn pixel_to_tan_sky(&self, x: f64, y: f64) -> Option<[f64; 2]> {
        let rad = std::f64::consts::PI / 180.0;
        let u = x - (self.crpix[0] - 1.0);
        let v = y - (self.crpix[1] - 1.0);
        let xi = (self.cd[0][0] * u + self.cd[0][1] * v) * rad;
        let eta = (self.cd[1][0] * u + self.cd[1][1] * v) * rad;
        let a0 = self.crval[0] * rad;
        let d0 = self.crval[1] * rad;
        let denom = d0.cos() - eta * d0.sin();
        let ra = (a0 + xi.atan2(denom)).to_degrees().rem_euclid(360.0);
        let dec = (d0.sin() + eta * d0.cos()).atan2(xi.hypot(denom)).to_degrees();
        (ra.is_finite() && dec.is_finite()).then_some([ra, dec])
    }
}

pub fn read_wcs(path: &Path, width: u32, height: u32) -> Result<WcsSolution, String> {
    let bytes = fs::read(path).map_err(|e| format!("无法读取解算坐标：{e}"))?;
    parse_wcs(&bytes, width, height)
}
pub fn parse_wcs(bytes: &[u8], width: u32, height: u32) -> Result<WcsSolution, String> {
    let mut cards = HashMap::new();
    for chunk in bytes.chunks_exact(80).take(4096) {
        let card = String::from_utf8_lossy(chunk); let key = card[..8].trim();
        if key == "END" { break; }
        if &card[8..10] == "= " { cards.insert(key.to_owned(), card[10..].split('/').next().unwrap_or("").trim().trim_matches('\'').trim().to_owned()); }
    }
    let num = |key: &str| -> Result<f64, String> {
        cards.get(key).and_then(|v| v.replace('D', "E").parse::<f64>().ok()).filter(|n| n.is_finite()).ok_or_else(|| format!("WCS 缺少有效的 {key}"))
    };
    for key in ["CTYPE1", "CTYPE2"] {
        if !cards.get(key).is_some_and(|s| s.contains("TAN")) { return Err("当前仅支持 TAN / TAN-SIP 天空投影".into()); }
    }
    let polynomial = |prefix: &str| -> Option<Polynomial> {
        let order = num(&format!("{prefix}_ORDER")).ok()? as usize;
        if order > 9 { return None; }
        let mut coefficients = Vec::new();
        for i in 0..=order { for j in 0..=order-i { if let Ok(v) = num(&format!("{prefix}_{i}_{j}")) { coefficients.push((i,j,v)); } } }
        Some(Polynomial { order, coefficients })
    };
    let cd = [[num("CD1_1")?,num("CD1_2")?],[num("CD2_1")?,num("CD2_2")?]];
    if (cd[0][0]*cd[1][1]-cd[0][1]*cd[1][0]).abs() < 1e-16 { return Err("WCS 矩阵不可逆".into()); }
    Ok(WcsSolution { crval: [num("CRVAL1")?,num("CRVAL2")?], crpix: [num("CRPIX1")?,num("CRPIX2")?], cd, a: polynomial("A"), b: polynomial("B"), pixel_correction: None, width, height })
}

#[cfg(test)] mod tests {
    use super::*;
    #[test] fn rejects_incomplete_solution() { assert!(parse_wcs(b"",100,100).is_err()); }
    #[test] fn resizes_reference_pixels_and_distortion() {
        let mut wcs=parse_wcs(include_bytes!("../tests/fixtures/sample.wcs"),1440,1080).unwrap();
        let original=wcs.clone();wcs.resize_to(2880,2160);
        assert!((wcs.crpix[0]-(original.crpix[0]-0.5)*2.0-0.5).abs()<1e-9);
        assert!((wcs.cd[0][0]*2.0-original.cd[0][0]).abs()<1e-9);
        let old=original.a.unwrap().coefficients.into_iter().find(|(i,j,_)|*i==2&&*j==0).unwrap().2;
        let new=wcs.a.unwrap().coefficients.into_iter().find(|(i,j,_)|*i==2&&*j==0).unwrap().2;
        assert!((new*2.0-old).abs()<1e-12);
    }
    #[test] fn parses_real_sip_solution() {
        let wcs = parse_wcs(include_bytes!("../tests/fixtures/sample.wcs"),1440,1080).unwrap();
        assert!((wcs.crval[0] - 90.0).abs() < 40.0);
        assert!(wcs.a.is_some());
        assert!(wcs.b.is_some());
    }
    #[test] fn serializes_pixel_correction_for_frontend() {
        let mut wcs=parse_wcs(include_bytes!("../tests/fixtures/sample.wcs"),1440,1080).unwrap();
        wcs.pixel_correction=Some(PixelCorrection{coefficients:vec![CorrectionCoefficient{i:0,j:0,dx:0.1,dy:-0.1}],max_correction_px:20.0});
        let value=serde_json::to_value(wcs).unwrap();
        assert!(value.get("pixelCorrection").is_some());
        assert!(value.get("pixel_correction").is_none());
    }
    #[test] fn round_trips_tan_sky_and_pixel() {
        let wcs = parse_wcs(include_bytes!("../tests/fixtures/sample.wcs"), 1440, 1080).unwrap();
        let center_px = wcs.sky_to_tan_pixel(wcs.crval[0], wcs.crval[1]).unwrap();
        assert!((center_px[0] - (wcs.crpix[0] - 1.0)).abs() < 1e-6);
        assert!((center_px[1] - (wcs.crpix[1] - 1.0)).abs() < 1e-6);
        let sky = wcs.pixel_to_tan_sky(320.0, 740.0).unwrap();
        let back = wcs.sky_to_tan_pixel(sky[0], sky[1]).unwrap();
        assert!((back[0] - 320.0).abs() < 1e-5);
        assert!((back[1] - 740.0).abs() < 1e-5);
        assert!(wcs.sky_to_tan_pixel(wcs.crval[0] + 180.0, -wcs.crval[1]).is_none());
    }
}
