# Astrolabe · 星图工坊

面向 Windows 的本地离线星野工作台，集 **星野盲解与纯净星图/星座神话图案批注**、**原生 Rust 多帧堆栈与校准**、**半画幅（APS-C）5 阶段星点保护星空降噪与后期** 于一体。基于 Rust、Tauri 2、Svelte 5、TypeScript、Tailwind CSS 4 与 WebGL 构建。

当前最新版本：**v0.6.2**

## 核心功能

### 1. 星野识别与纯净星图批注
- **本地离线解算**：内置精简 Astrometry.net 兼容运行环境（`.runtime`）与 Tycho-2 4111–4119 广角索引，完全离线、不上传照片。
- **广角边角几何精修**：针对 APS-C / 全画幅广角镜头边缘畸变进行切平面光学中心重定位（TAN recentering）与二次多项式畸变校准，大幅消除边缘星点偏移。
- **85 星座星神图案与纯净浮动星图**：整合源自 Stellarium Modern 的 85 幅透明 RGBA 星座插画，按 Hipparcos 恒星三点仿射精准贴合星野；彻底去除遮挡夜空的厚重标签底框与引线，支持星座中文名/拉丁名、亮星中文名/拜耳编号、太阳系行星、中国三垣二十八宿星官、四季标志星、梅西耶/科德韦尔/梅洛特/NGC-IC 深空天体目录，并支持原分辨率无损 PNG 导出。

### 2. 原生 Rust 多帧堆栈与校准（32-bit 浮点 · 多核并行）
- **校准帧支持**：暗场（Dark）、平场（Flat）、偏置场（Bias）合成与扣暗减偏除平。
- **自动星点配准**：子像素质心提星 + 三角形匹配 + RANSAC 仿射对齐，自动剔除坏帧并显示每帧 RMS 残差。
- **5 种积分算法**：Winsorized Sigma、Sigma 裁剪、中位数、线性平均、最大值（星轨），支持 **2× Drizzle 超采样** 与 **RAW 16-bit 线性去马赛克**，支持一键载入照片库全部亮场。

### 3. APS-C 5 阶段星空降噪与后期工坊
- **点击按钮直达 Rust 高精降噪**：右上角内置「APS-C 星空降噪」核心面板与 3 档半画幅预设（轻度保细节 / 半画幅高感 · 推荐 / 极暗强降噪），点击 **「开始降噪」** 实时展示进度与前后定量指标（亮度噪点、彩噪降幅与受保护星点数量）。
- **5 阶段 Oklab 降噪管线**：
  1. 高斯预平滑 + MAD 阈值精确识别弱星与 Sobel 地景边缘掩膜（不误保背景噪点）
  2. 双向热/冷孤立噪点剔除
  3. **6 尺度 Oklab À Trous 小波**（消除 1–32 px 多尺度颗粒与暗部斑块）
  4. **亮度引导盒式滤色（Guided Chroma）**（抹平大尺度天光彩色斑块且不染星色）
  5. **双尺度对称 Darbon Fast NLM**（原生 R=4 + 2× 下采样 R=5，消除橘皮斑驳同时保持锐利星核峰值）
- **RAW 方向梯度插值与相机色彩矩阵**：2 遍梯度加权绿通道 + 3×3/5×5 色差去马赛克并接入 `cam_to_xyz_normalized()` 相机矩阵。
- **实时调色叠加与实用工具**：降噪完成后可在无损底座上 60fps WebGL 实时调节曝光、阴影、GHS 广义双曲拉伸、Auto-STF 智能拉伸、2D 二次曲面 ABE 去光害、CMOS 条纹抑制、紫边消除、银河尘埃对比与星点大小，支持分屏边界拖动对比、1:1 / 200% 原像素检视及 **PNG / 16-bit TIFF / JPEG 95%** 原尺寸导出。

## 下载与快速运行

- 前往 GitHub [Releases](https://github.com/sa1to-asuka/astrolabe/releases) 下载对应版本：
  - `Astrolabe_0.6.2_x64-setup.exe`：Windows x64 安装包
  - `Astrolabe_0.6.2_x64-portable.zip`：Windows x64 绿色便携版（解压后运行 `astrolabe.exe`）
- 如本地已放置运行环境，也可双击根目录 `启动星图工坊.vbs`（或 `启动星图工坊.cmd`）启动 `release\portable\astrolabe.exe`。

## 本地开发与构建

```bash
npm install
python scripts/setup-runtime.py   # 准备离线 Astrometry.net 运行环境与星表索引
npm run check                     # Svelte / TypeScript 类型检查
npm test                          # 前端单元测试 (Vitest)
scripts\check-backend.cmd         # Rust 后端单元测试
scripts\build-desktop.cmd         # 构建 Windows Release 安装包
```

## 开源与致谢

应用代码采用 **GPL-3.0-or-later**，星座插画源自 Stellarium Modern（Free Art License 1.3 / CC BY-SA 4.0），部分天文算法参考自开源社区（Astrometry.net、Siril、GHS、WATROO Starlet、GraXpert 等），详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
