use std::fs;
use base64::Engine;

#[tauri::command]
pub(crate) async fn export_png(path:String,data:String)->Result<(),String> {
    tauri::async_runtime::spawn_blocking(move||{
        if data.len()>700_000_000{return Err("导出图片过大".into());}
        let bytes=base64::engine::general_purpose::STANDARD.decode(data).map_err(|e|e.to_string())?;
        if !bytes.starts_with(b"\x89PNG\r\n\x1a\n"){return Err("无效的 PNG 图片".into());}
        fs::write(path,bytes).map_err(|e|format!("保存失败：{e}"))
    }).await.map_err(|e|e.to_string())?
}
