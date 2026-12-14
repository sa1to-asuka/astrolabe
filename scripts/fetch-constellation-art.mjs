import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const STELLARIUM_INDEX_URL =
  'https://raw.githubusercontent.com/Stellarium/stellarium/master/skycultures/modern/index.json';
const STELLARIUM_RAW_BASE =
  'https://raw.githubusercontent.com/Stellarium/stellarium/master/skycultures/modern/';
const CELESTIAL_STARS_URL =
  'https://raw.githubusercontent.com/ofrohn/d3-celestial/master/data/stars.8.json';

const OUT_IMG_DIR = path.resolve('public/constellations/art');
const OUT_JSON_PATH = path.resolve('src/lib/data/constellation-art.json');
const STARS_JSON_PATH = path.resolve('src/lib/data/stars.json');

const LICENSE_TEXT = `Open-Source Constellation Artwork Attribution & Licenses
========================================================

1. Constellation Artwork Images (*.png):
   - Source: Stellarium (https://github.com/Stellarium/stellarium/tree/master/skycultures/modern/illustrations)
   - Artist / Copyright: Johan Meuris & the Stellarium Project
   - License: Free Art License (FAL 1.3, https://artlibre.org/licence/lal/en/)

2. Constellation Anchor & Sky Culture Metadata:
   - Source: Stellarium "modern" sky culture (index.json)
   - Authors: Stellarium's team
   - License: Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)

3. Hipparcos Star Coordinates (RA/Dec J2000):
   - Source: ofrohn/d3-celestial (data/stars.8.json)
   - License: BSD-3-Clause
`;

function normRa(deg) {
  return ((deg % 360) + 360) % 360;
}

function angularDistDeg(ra1, dec1, ra2, dec2) {
  const rad = Math.PI / 180;
  const a1 = ra1 * rad, d1 = dec1 * rad;
  const a2 = ra2 * rad, d2 = dec2 * rad;
  const cos = Math.max(-1, Math.min(1,
    Math.sin(d1) * Math.sin(d2) + Math.cos(d1) * Math.cos(d2) * Math.cos(a1 - a2)
  ));
  return Math.acos(cos) / rad;
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'astrolabe-fetch-script' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function main() {
  await fs.mkdir(OUT_IMG_DIR, { recursive: true });
  await fs.mkdir(path.dirname(OUT_JSON_PATH), { recursive: true });

  console.log('Fetching Stellarium modern skyculture index & d3-celestial HIP catalogue...');
  const [indexData, celestialData, localStars] = await Promise.all([
    fetchJson(STELLARIUM_INDEX_URL),
    fetchJson(CELESTIAL_STARS_URL),
    fs.readFile(STARS_JSON_PATH, 'utf8').then(JSON.parse)
  ]);

  const hipMap = new Map();
  for (const feat of celestialData.features ?? []) {
    const hip = Number(feat.id);
    const coords = feat.geometry?.coordinates;
    if (!Number.isFinite(hip) || !Array.isArray(coords) || coords.length < 2) continue;
    const ra = normRa(Number(coords[0]));
    const dec = Number(coords[1]);
    if (Number.isFinite(ra) && Number.isFinite(dec)) {
      hipMap.set(hip, { ra, dec });
    }
  }

  // Sanity-check RA/Dec coordinate convention against known bright stars in local stars.json
  const sanityChecks = [
    { hip: 67301, name: 'Alkaid' },
    { hip: 91262, name: 'Vega' },
    { hip: 32349, name: 'Sirius' }
  ];
  for (const check of sanityChecks) {
    const hipCoord = hipMap.get(check.hip);
    const local = localStars.find(s => s.name === check.name);
    if (!hipCoord || !local) {
      throw new Error(`Missing sanity check star ${check.name} (HIP ${check.hip})`);
    }
    const sep = angularDistDeg(hipCoord.ra, hipCoord.dec, local.ra, local.dec);
    console.log(`Sanity check ${check.name} (HIP ${check.hip}): d3=(${hipCoord.ra.toFixed(4)}, ${hipCoord.dec.toFixed(4)}) local=(${local.ra.toFixed(4)}, ${local.dec.toFixed(4)}) sep=${sep.toFixed(4)}°`);
    if (sep > 0.05) {
      throw new Error(`Coordinate mismatch for ${check.name}: separation ${sep.toFixed(4)}° > 0.05°`);
    }
  }

  const artMap = {};
  const tasks = [];
  for (const con of indexData.constellations ?? []) {
    if (!con.image?.file || !Array.isArray(con.image.anchors) || con.image.anchors.length < 3) continue;
    const iau = String(con.id ?? '').replace(/^CON modern\s+/i, '').trim();
    if (!iau || iau.length !== 3) {
      console.warn(`Skipping unexpected constellation id: ${con.id}`);
      continue;
    }
    const anchors = con.image.anchors.slice(0, 3).map(a => {
      const coords = hipMap.get(Number(a.hip));
      if (!coords) throw new Error(`Missing HIP ${a.hip} for constellation ${iau}`);
      return {
        x: Number(a.pos[0]),
        y: Number(a.pos[1]),
        ra: Number(coords.ra.toFixed(6)),
        dec: Number(coords.dec.toFixed(6))
      };
    });
    const file = path.basename(con.image.file);
    artMap[iau] = {
      file,
      width: Number(con.image.size[0]),
      height: Number(con.image.size[1]),
      anchors
    };
    tasks.push({ file, relUrl: con.image.file });
  }

  // Download illustrations with bounded concurrency
  let idx = 0;
  const workers = Array.from({ length: 8 }, async () => {
    while (idx < tasks.length) {
      const item = tasks[idx++];
      const dest = path.join(OUT_IMG_DIR, item.file);
      const url = STELLARIUM_RAW_BASE + item.relUrl;
      const res = await fetch(url, { headers: { 'User-Agent': 'astrolabe-fetch-script' } });
      if (!res.ok) throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      await fs.writeFile(dest, buf);
    }
  });
  await Promise.all(workers);

  await fs.writeFile(path.join(OUT_IMG_DIR, 'LICENSE.txt'), LICENSE_TEXT, 'utf8');

  // Convert opaque grayscale-on-black illustrations into true alpha-transparent pure patterns
  if (process.platform === 'win32') {
    const psScript = `
Add-Type -AssemblyName System.Drawing
$cs = @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
public class PngAlphaConverter {
    public static void ConvertFile(string path) {
        byte[] origBytes = File.ReadAllBytes(path);
        int w, h, stride;
        byte[] srcBuf;
        using (var ms = new MemoryStream(origBytes))
        using (var srcImg = new Bitmap(ms)) {
            w = srcImg.Width; h = srcImg.Height;
            using (var argb = new Bitmap(w, h, PixelFormat.Format32bppArgb)) {
                using (var g = Graphics.FromImage(argb)) { g.Clear(Color.Transparent); g.DrawImageUnscaled(srcImg, 0, 0); }
                var data = argb.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                stride = Math.Abs(data.Stride);
                srcBuf = new byte[stride * h];
                Marshal.Copy(data.Scan0, srcBuf, 0, srcBuf.Length);
                argb.UnlockBits(data);
            }
        }
        using (var dst = new Bitmap(w, h, PixelFormat.Format32bppArgb)) {
            var dData = dst.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
            int dStride = Math.Abs(dData.Stride);
            byte[] dstBuf = new byte[dStride * h];
            for (int y = 0; y < h; y++) {
                for (int x = 0; x < w; x++) {
                    int si = y * stride + x * 4, di = y * dStride + x * 4;
                    double l = (Math.Max(srcBuf[si+2], Math.Max(srcBuf[si+1], srcBuf[si])) * srcBuf[si+3]) / (255.0 * 255.0);
                    if (l <= 0.025) { dstBuf[di]=0; dstBuf[di+1]=0; dstBuf[di+2]=0; dstBuf[di+3]=0; }
                    else {
                        int outA = Math.Min(255, Math.Max(0, (int)Math.Round(Math.Pow((l - 0.025) / 0.975, 0.90) * 255.0)));
                        if (outA == 0) { dstBuf[di]=0; dstBuf[di+1]=0; dstBuf[di+2]=0; dstBuf[di+3]=0; }
                        else { dstBuf[di]=255; dstBuf[di+1]=228; dstBuf[di+2]=200; dstBuf[di+3]=(byte)outA; }
                    }
                }
            }
            Marshal.Copy(dstBuf, 0, dData.Scan0, dstBuf.Length);
            dst.UnlockBits(dData);
            dst.Save(path, ImageFormat.Png);
        }
    }
}
'@
Add-Type -TypeDefinition $cs -ReferencedAssemblies System.Drawing
foreach ($f in Get-ChildItem '${OUT_IMG_DIR.replace(/'/g, "''")}\\*.png') { [PngAlphaConverter]::ConvertFile($f.FullName) }
`;
    execFileSync('powershell', ['-NoProfile', '-Command', psScript], { stdio: 'inherit' });
  }

  const sorted = Object.fromEntries(Object.entries(artMap).sort(([a], [b]) => a.localeCompare(b)));
  await fs.writeFile(OUT_JSON_PATH, JSON.stringify(sorted), 'utf8');

  console.log(`Fetched ${tasks.length} illustrations -> ${OUT_IMG_DIR}`);
  console.log(`Wrote anchor dataset (${Object.keys(sorted).length} constellations) -> ${OUT_JSON_PATH}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
