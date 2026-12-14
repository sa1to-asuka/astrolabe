# 模块结构与数据流（v0.5.0）

## Rust 后端（`src-tauri/src/`）

| 文件 | 职责 |
| --- | --- |
| `lib.rs` | Tauri 生命周期、IPC 命令注册、debug 验证入口 |
| `models.rs` | 工作区状态、`ImageAsset`、解算与线性预览缓存数据结构 |
| `runtime.rs` | 运行目录探测（环境变量 / `resources/runtime` / 便携同级 `runtime` / 开发 `.runtime`）、缓存目录与离线状态检查 |
| `imaging.rs` | `LinearImage` 浮点管线、sRGB ↔ 线性转换、16-bit TIFF 读写、JPEG IDCT 缩放解码、EXIF 元数据与版本缓存 |
| `raw.rs` | 相机 RAW 内嵌预览提取 + `rawler` 16-bit 线性 Bayer CFA 去马赛克与白平衡 |
| `stacking.rs` | 主 Bias/Dark/Flat 合成、子像素提星、三角形匹配 + RANSAC 几何配准、双线性/2× Drizzle 重采样、5 种像素积分与 `stack-progress` 事件 |
| `processing.rs` | Oklab 4 尺度 À Trous B3-spline 小波 + Patch NLM 降噪、CMOS 条纹抑制、2D 二次曲面 ABE、保亮度 SCNR、Auto-STF (MAD+MTF)、GHS 广义双曲拉伸、紫边消除、缩星、RGB 直方图与原图导出 |
| `solver.rs` | 有界解算图、最亮 6000 星候选池、EXIF 视场先验、Astrometry.net 子进程调度与取消/超时 |
| `wcs.rs` | TAN/SIP 头解析、像素中心保持的原图尺寸映射 |
| `refinement.rs` | `solved.corr` FITS 解析、留一交叉验证、受约束二次残差精修 |
| `export.rs` | 标注后 PNG Base64 写入 |

## 前端（`src/`）

- `App.svelte`：多照片工作区编排、各照片独立解算缓存、西方星座/亮星/深空/行星/中国三垣二十八宿图层控制。
- `lib/backend.ts`：桌面 IPC 与文件对话框封装，统一识别、堆栈与后期命令。
- `lib/components/workspace/PhotoLibrary.svelte`：多照片切换、状态徽章（原图/RAW/堆栈/后期/已识别）与关闭。
- `lib/components/workspace/StackWorkspace.svelte`：暗场/平场/偏置场选择、5 种堆栈算法、配准诊断回显与一键流转至后期/识别。
- `lib/components/workspace/ImageProcessingWorkspace.svelte`：WebGL 60fps 实时预览、Rust 16-bit 精密预览、RGB 直方图、缩放平移对比、多格式原图导出。
- `lib/components/workspace/SkyOverlay.svelte` & `lib/export.ts`：统一的画布与 PNG 导出坐标投影及文字避让布局。
- `lib/processing.ts`：升级版 WebGL 着色器（SCNR、护星 5×5 YCbCr 双边降噪、Asinh 拉伸、局部对比度银河增强、形态学缩星）。
