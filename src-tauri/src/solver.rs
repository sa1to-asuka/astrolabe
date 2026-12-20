use std::{collections::HashSet,fs,io::{Read,Write},path::Path,process::{Child,Command,Stdio},sync::{Arc,Mutex},time::{Duration,Instant}};
use tauri::{Emitter,State};
use uuid::Uuid;
use crate::{models::*,refinement::analyze,runtime::*,wcs::read_wcs};
#[cfg(windows)] use std::os::windows::process::CommandExt;

fn stage_progress(stage:&str)->u8 {
    match stage {
        "preparing"=>6,
        "extracting"=>18,
        "matching"=>48,
        "verifying"=>66,
        "refining"=>82,
        "calibrating"=>90,
        "positioning"=>96,
        "projecting"=>99,
        "complete"=>100,
        _=>0,
    }
}
fn emit_data(app:&tauri::AppHandle,id:&str,stage:&str,message:&str,start:Instant,stars:Option<Vec<DetectedStar>>,anchors:Option<Vec<SolveAnchor>>) {
    let _=app.emit("solve-progress",JobEvent {
        job_id:id.into(),stage:stage.into(),message:message.into(),
        elapsed_ms:start.elapsed().as_millis() as u64,progress:stage_progress(stage),stars,anchors,
    });
}
fn emit(app:&tauri::AppHandle,id:&str,stage:&str,message:&str,start:Instant) {
    emit_data(app,id,stage,message,start,None,None);
}
fn terminate(child: &mut Child) {
    #[cfg(windows)] {
        let mut cmd=Command::new("taskkill"); cmd.args(["/PID",&child.id().to_string(),"/T","/F"]); cmd.creation_flags(0x08000000); let _=cmd.output();
    }
    let _ = child.kill(); let _ = child.wait();
}
/// Filter the fixed four-f32 source table produced by the bundled image2xy.
/// Retain the full frame coordinates while ignoring sources in the lower landscape.
struct StarSelection {
    total: usize,
    kept: usize,
    preview: Vec<DetectedStar>,
}
fn filter_stars(input: &Path, output: &Path, width: u32, height: u32, sky_fraction: f64, output_size: [u32;2]) -> Result<StarSelection,String> {
    let data=fs::read(input).map_err(|e|e.to_string())?;
    if data.len()<5760 {return Err("星点提取输出不完整".into());}
    let mut header=data[..5760].to_vec();let mut count=0usize;let mut count_offset=None;
    for offset in (2880..5760).step_by(80) {
        if &header[offset..offset+8]==b"NAXIS1  " {
            let value=String::from_utf8_lossy(&header[offset+10..offset+30]).trim().parse::<usize>().unwrap_or(0);
            if value!=16 {return Err("不支持的星点表格式".into());}
        }
        if &header[offset..offset+8]==b"NAXIS2  " {
            count=String::from_utf8_lossy(&header[offset+10..offset+30]).trim().parse().map_err(|_|"星点数量无效")?;
            count_offset=Some(offset);
        }
    }
    let mut candidates=Vec::new();
    for row in data[5760..].chunks_exact(16).take(count) {
        let x=f32::from_be_bytes(row[..4].try_into().unwrap()) as f64;
        let y=f32::from_be_bytes(row[4..8].try_into().unwrap()) as f64;
        let flux=f32::from_be_bytes(row[8..12].try_into().unwrap());
        if x.is_finite() && y.is_finite() && flux.is_finite() && x>12.0 && x<f64::from(width)-12.0 && y>12.0 && y<f64::from(height)*sky_fraction {
            candidates.push((flux,x,y,row));
        }
    }
    let total=candidates.len();
    candidates.sort_by(|a,b|b.0.total_cmp(&a.0));
    let max_flux=candidates.first().map(|candidate|candidate.0).unwrap_or(1.0).max(1.0);
    // Keep the complete image2xy source list within a bounded safety cap.
    // Brightness ordering still gives Astrometry.net stronger correspondences,
    // while the extra faint sources let resolved constellation vertices bind
    // to their actual pixel centres instead of falling back to a prediction.
    let mut rows=Vec::new();let mut preview=Vec::new();
    for (flux,x,y,row) in candidates {
        rows.extend_from_slice(row);
        preview.push(DetectedStar {
            x:x*f64::from(output_size[0])/f64::from(width),
            y:y*f64::from(output_size[1])/f64::from(height),
            intensity:(f64::from(flux)/f64::from(max_flux)).clamp(0.08,1.0),
        });
        if rows.len()/16>=6000 {break;}
    }
    let kept=rows.len()/16;
    if kept<8 {return Err("天空区域中可用星点不足，请扩大天空范围或选择更清晰的照片".into());}
    let offset=count_offset.ok_or("星点表缺少行数")?;
    header[offset..offset+80].copy_from_slice(format!("{:<80}",format!("NAXIS2  = {kept:>20}")).as_bytes());
    let mut file=fs::File::create(output).map_err(|e|e.to_string())?;
    file.write_all(&header).and_then(|_|file.write_all(&rows)).and_then(|_|file.write_all(&vec![0;(2880-rows.len()%2880)%2880])).map_err(|e|e.to_string())?;
    Ok(StarSelection{total,kept,preview})
}
pub(crate) fn run_solver(app: tauri::AppHandle, asset: ImageAsset, id: String, timeout: u64, sky_fraction: f64, cancelled: Arc<Mutex<HashSet<String>>>) -> Result<SolveResult,String> {
    let start=Instant::now(); let runtime=runtime_dir(&app); let root=engine_root(&runtime);
    if !root.join("bin/bash.exe").is_file() { return Err("未安装本地解算引擎，请运行 python scripts/setup-runtime.py".into()); }
    let indexes=runtime.join("indexes").canonicalize().map_err(|_|"尚未安装广角星表索引".to_string())?;
    let folder=storage(&app)?.join("jobs").join(&id); fs::create_dir_all(&folder).map_err(|e|e.to_string())?;
    // EXIF focal length gives a strong scale prior. A bounded 18% search window
    // still tolerates lens distortion and inaccurate crop metadata, while
    // avoiding false matches at unrelated angular scales.
    let (scale_low,scale_high)=asset.camera.fov_width_deg
        .map(|width|((width*0.82).max(5.0),(width*1.18).min(150.0)))
        .unwrap_or((8.0,150.0));
    // Preserve raster row order: astrometry pixel coordinates then match the viewport.
    let mut camera_parts=Vec::new();
    if let Some(model)=asset.camera.model.as_deref().or(asset.camera.make.as_deref()) {
        camera_parts.push(model.to_owned());
    }
    if let Some(focal)=asset.camera.focal_length_mm {
        let equivalent=asset.camera.focal_length_35mm
            .map(|value|format!(" ({value:.0}mm 等效)"))
            .unwrap_or_default();
        camera_parts.push(format!("{focal:.1}mm{equivalent}"));
    }
    if let Some(aperture)=asset.camera.aperture {camera_parts.push(format!("f/{aperture:.1}"));}
    if let Some(exposure)=asset.camera.exposure_seconds {
        camera_parts.push(if exposure<1.0 {format!("1/{:.0}s",1.0/exposure)} else {format!("{exposure:.1}s")});
    }
    if let Some(iso)=asset.camera.iso {camera_parts.push(format!("ISO {iso}"));}
    if let Some(fov)=asset.camera.fov_width_deg {camera_parts.push(format!("{fov:.1}° 视场"));}
    let camera_hint=if camera_parts.is_empty() {String::new()} else {format!("EXIF {} · ",camera_parts.join(" · "))};
    emit(&app,&id,"preparing",&format!("{camera_hint}正在准备灰度星点图…"),start);
    let image=image::open(&asset.solver_path).map_err(|e|e.to_string())?;
    let (solve_width,solve_height)=(image.width(),image.height());
    let gray=image.to_luma8(); let input=folder.join("input.fits");
    let mut file=fs::File::create(&input).map_err(|e|e.to_string())?;
    let cards=["SIMPLE  =                    T".to_string(),"BITPIX  =                    8".into(),"NAXIS   =                    2".into(),format!("NAXIS1  = {:>20}",gray.width()),format!("NAXIS2  = {:>20}",gray.height()),"END".into()];
    let mut header=Vec::new();for card in cards { header.extend(format!("{card:<80}").as_bytes()); }header.resize(2880,b' ');
    file.write_all(&header).map_err(|e|e.to_string())?;
    for row in gray.rows() { let bytes:Vec<u8>=row.map(|p|p[0]).collect();file.write_all(&bytes).map_err(|e|e.to_string())?; }
    let size=gray.width() as usize * gray.height() as usize;file.write_all(&vec![0;(2880-size%2880)%2880]).map_err(|e|e.to_string())?;
    drop(file); drop(image); drop(gray);
    let output_log=folder.join("solver.log"); let stderr_log=folder.join("stderr.log");
    let matching_log=folder.join("matching.log");let matching_errors=folder.join("matching-error.log");
    if cancelled.lock().map_err(|_|lock_error())?.contains(&id) { return Err("识别已取消".into()); }
    let output=fs::File::create(&output_log).map_err(|e|e.to_string())?; let stderr=fs::File::create(&stderr_log).map_err(|e|e.to_string())?;
    // Only fixed shell code executes. All user/file paths are positional arguments converted by cygpath.
    const SCRIPT: &str = r#"export PATH=/usr/lib/astrometry/bin:/usr/bin:/bin
export PYTHONPATH=/usr/lib/astrometry/python:/usr/lib/python2.7/site-packages
export LC_ALL=C.UTF-8
input=$(/usr/bin/cygpath -u "$1")
out=$(/usr/bin/cygpath -u "$2")
indexes=$(/usr/bin/cygpath -u "$3")
printf 'add_path %s\n' "$indexes" > "$out/backend.cfg"
for number in 4119 4118 4117 4116 4115 4114 4113 4112 4111; do
  if [ -f "$indexes/index-$number.fits" ]; then printf 'index index-%s.fits\n' "$number" >> "$out/backend.cfg"; fi
done
cd "$out" || exit $?
/usr/lib/astrometry/bin/image2xy.exe -O -p 5 -o stars.raw.fits input.fits
"#;
    fn plain(path: &Path)->String { path.to_string_lossy().trim_start_matches(r"\\?\").to_owned() }
    let mut command=Command::new(root.join("bin/bash.exe"));
    command.arg("-c").arg(SCRIPT).arg("astrolabe").arg(plain(&input)).arg(plain(&folder)).arg(plain(&indexes)).arg(timeout.to_string()).arg(asset.width.to_string()).arg(asset.height.to_string());
    command.current_dir(&root).env("PATH",format!("{};{}",root.join("bin").display(),root.join("lib/astrometry/bin").display())).stdout(Stdio::from(output)).stderr(Stdio::from(stderr));
    #[cfg(windows)] command.creation_flags(0x08000000);
    emit(&app,&id,"extracting","正在提取照片中的星点…",start);
    let mut child=command.spawn().map_err(|e|format!("无法启动本地引擎：{e}"))?;
    let mut matching=false;
    let mut extracted=false;
    let mut detected_stars=Vec::new();
    let exit=loop {
        if cancelled.lock().map_err(|_|lock_error())?.contains(&id) { terminate(&mut child); return Err("识别已取消".into()); }
        if start.elapsed()>Duration::from_secs(timeout+15) { terminate(&mut child); return Err("解算超时。请尝试裁去地景、选择星点更清晰的照片。".into()); }
        if !matching && folder.join("solved.axy").exists() { matching=true;emit(&app,&id,"verifying","已建立星点映射，正在验证并排除噪声…",start); }
        match child.try_wait() {
            Ok(Some(exit)) if !extracted && exit.success()=>{
                let selection=filter_stars(&folder.join("stars.raw.fits"),&folder.join("stars.xy.fits"),solve_width,solve_height,sky_fraction,[asset.width,asset.height])?;
                detected_stars=selection.preview;
                let mut solver=Command::new(root.join("bin/bash.exe"));
                // The bundled ANSVR runtime lacks the standalone fit-wcs helper and its
                // verification catalogue cannot produce native SIP tweaks. Solve the
                // base TAN WCS quickly, then fit a cross-validated quadratic residual
                // model from solved.corr below.
                const SOLVE: &str=r#"export PATH=/usr/lib/astrometry/bin:/usr/bin:/bin
out=$(/usr/bin/cygpath -u "$1")
cd "$out" || exit $?
exec /usr/lib/astrometry/bin/solve-field.exe --overwrite --no-plots --no-fits2fits --no-remove-lines --uniformize 0 --no-verify-uniformize --sort-column FLUX --cpulimit "$2" --scale-units degwidth --scale-low "$5" --scale-high "$6" --width "$3" --height "$4" --pixel-error 1 --no-tweak --depth 20,40,80,160,300,600 --dir . --out solved --backend-config backend.cfg stars.xy.fits
"#;
                solver.arg("-c").arg(SOLVE).arg("astrolabe").arg(plain(&folder)).arg(timeout.to_string()).arg(solve_width.to_string()).arg(solve_height.to_string()).arg(format!("{scale_low:.3}")).arg(format!("{scale_high:.3}"));
                solver.current_dir(&root).env("PATH",format!("{};{}",root.join("bin").display(),root.join("lib/astrometry/bin").display()));
                solver.stdout(Stdio::from(fs::File::create(&matching_log).map_err(|e|e.to_string())?));
                solver.stderr(Stdio::from(fs::File::create(&matching_errors).map_err(|e|e.to_string())?));
                #[cfg(windows)] solver.creation_flags(0x08000000);
                child=solver.spawn().map_err(|e|e.to_string())?;extracted=true;
                emit_data(&app,&id,"matching",&format!("从 {} 个候选星点中筛出 {} 个均匀锚点，正在匹配广角星表…",selection.total,selection.kept),start,Some(detected_stars.clone()),None);
            }
            Ok(Some(exit))=>break exit,Ok(None)=>std::thread::sleep(Duration::from_millis(150)),Err(e)=>{terminate(&mut child);return Err(e.to_string());}
        }
    };
    let read_tail=|path:&Path| {let mut s=String::new(); if let Ok(mut f)=fs::File::open(path) {let _=f.read_to_string(&mut s);} if s.len()>20000 {s=s.chars().rev().take(15000).collect::<String>().chars().rev().collect();}s};
    let log=format!("{}\n{}\n{}\n{}",read_tail(&output_log),read_tail(&stderr_log),read_tail(&matching_log),read_tail(&matching_errors));
    if !exit.success() || !folder.join("solved.solved").exists() || !folder.join("solved.wcs").exists() {
        fs::write(folder.join("failure.log"),&log).ok();
        return Err(format!("未找到可靠的星野解。请选用星点清晰的广角照片，或裁去较大地景。详细日志：{}",folder.join("failure.log").display()));
    }
    emit_data(&app,&id,"refining","正在用实测星点做局部畸变校准，消除广角镜头偏差…",start,Some(detected_stars.clone()),None);
    if cancelled.lock().map_err(|_|lock_error())?.contains(&id) { return Err("识别已取消".into()); }
    let mut wcs=read_wcs(&folder.join("solved.wcs"),solve_width,solve_height)?;
    wcs.resize_to(asset.width,asset.height);
    let refinement=analyze(&folder.join("solved.corr"),&mut wcs,[solve_width,solve_height]);
    wcs.pixel_correction=refinement.correction;
    emit_data(&app,&id,"calibrating","局部镜头精修完成，正在准备整幅星表复核…",start,Some(detected_stars.clone()),Some(refinement.anchors.clone()));
    let result=SolveResult { wcs,quality:refinement.quality,elapsed_ms:start.elapsed().as_millis() as u64,engine:"Astrometry.net · 本地兼容引擎".into(),log,detected_stars };
    fs::write(folder.join("solution.json"),serde_json::to_vec_pretty(&result).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    for tmp in ["input.fits", "solved.axy", "stars.raw.fits", "stars.xy.fits"] {
        let _ = fs::remove_file(folder.join(tmp));
    }
    Ok(result)
}
#[tauri::command]
pub(crate) async fn solve_image(app: tauri::AppHandle,state:State<'_,Workspace>,asset_id:String,job_id:String,timeout_secs:u64,sky_fraction:f64)->Result<SolveResult,String> {
    Uuid::parse_str(&job_id).map_err(|_|"无效任务编号".to_string())?;
    let asset=state.assets.lock().map_err(|_|lock_error())?.get(&asset_id).cloned().ok_or("照片尚未导入，请重新选择照片")?;
    let active=state.active.clone(); let cancelled=state.cancelled.clone();
    {
        let canc=cancelled.lock().map_err(|_|lock_error())?;
        let mut act=active.lock().map_err(|_|lock_error())?;
        act.retain(|id| !canc.contains(id));
        if !act.is_empty(){return Err("已有识别任务正在运行，请先停止当前识别".into());}
        act.insert(job_id.clone());
    }
    let worker_id=job_id.clone();let cancel_cleanup=cancelled.clone();
    let result=tauri::async_runtime::spawn_blocking(move||run_solver(app,asset,worker_id,timeout_secs.clamp(10,180),sky_fraction.clamp(0.3,1.0),cancelled)).await.map_err(|e|e.to_string());
    active.lock().map_err(|_|lock_error())?.remove(&job_id);cancel_cleanup.lock().map_err(|_|lock_error())?.remove(&job_id);
    result?
}
#[tauri::command]
pub(crate) fn cancel_job(state:State<'_,Workspace>,job_id:String)->Result<(),String> {
    let is_active = state.active.lock().map_err(|_|lock_error())?.contains(&job_id);
    if is_active || Uuid::parse_str(&job_id).is_ok() {
        state.cancelled.lock().map_err(|_|lock_error())?.insert(job_id);
    }
    Ok(())
}
