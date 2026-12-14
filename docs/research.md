# 开源参考与首版取舍

调研日期：2026-12-13。直接查阅 GitHub 仓库 README、源码、许可及上游索引目录。

| 项目 | 价值 | 当前使用 |
| --- | --- | --- |
| [Astrometry.net](https://github.com/dstndstn/astrometry.net) | 盲解算、WCS、SIP、索引 | 本地兼容引擎直接执行其星点提取与解算工具 |
| [StellarSolver](https://github.com/rlancaste/stellarsolver) | 原生 Windows、SEP、Astrometry.net、取消与批量投影 | 首选后续引擎；当前发布页未提供开箱即用的 CLI 二进制，需自行构建 Qt/C++ 依赖；尚未集成 |
| [d3-celestial](https://github.com/ofrohn/d3-celestial) | 星座连线、名称、GeoJSON | 转换连线和名称锚点数据；不使用其整套星图投影 |
| [Stellarium](https://github.com/Stellarium/stellarium) | 标签、天空文化与交互 | 设计与数据组织参考，未复制代码或素材 |
| [HYG Database](https://github.com/astronexus/HYG-Database) | 亮星、星等、Bayer 字母、星座与专名 | 生成离线亮星子集，CC BY-SA 4.0 |
| [OpenNGC](https://github.com/mattiaverga/OpenNGC) | Messier、Caldwell、NGC/IC 深空目标 | 生成离线深空目录，CC BY-SA 4.0 |
| [DeepSkyStacker](https://github.com/deepskystacker/DSS) | 配准、校准帧、堆栈 | 后续算法参考，未复制代码 |
| [Graphite](https://github.com/GraphiteEditor/Graphite) | Rust 非破坏性编辑和处理图 | 架构参考，未复制代码 |
| [image](https://github.com/image-rs/image) | Rust 图像解码、方向、缩略图 | 直接依赖 |
| [fast_image_resize](https://github.com/Cykooz/fast_image_resize) | SIMD 缩放 | 候选，尚未引入 |
| [tetra3](https://github.com/esa/tetra3) | 宽视场快速匹配思路 | 候选，尚未引入 |
| [WatneyAstrometry](https://github.com/Jusas/WatneyAstrometry) | Windows CLI、Apache-2.0 | 可替换引擎参考，尚未引入 |

## 本机旧项目

只读参考 `D:\程序\星空` 中的 `server/skyScan.js`、`server/scripts/render_chinese_overlay.py`、`utils/localization.js`、`utils/sky.js` 和已保存解算结果。

沿用中文星座名称映射的思路和真实验证样例。重写任务管理、前端、坐标投影与图层交互。原项目未修改。

## 实测发现

1. 旧项目真实记录：1440×1080 的带地景照片，任务约 14.6 秒，使用 4119 Tycho-2 索引成功。
2. 直接解压 ANSVR 会破坏 Cygwin 的链接语义；准备脚本将链接物化并修复 Python 工具入口。
3. 旧工具会将完整输入路径写入 FITS HISTORY，中文路径触发格式错误；任务内使用固定 ASCII 相对文件名。
4. 旧引擎的 SIP 拟合在本机真实样例中崩溃。关闭旧拟合后真实解算成功，天空中心约 RA 86.11°、DEC -24.56°。
5. 同时扫描大量小尺度索引浪费广角解算时间；正式流程显式优先 4119–4111。
6. EXIF、栅格行序、FITS 1-based 像素与显示坐标必须统一。增加已知天狼星位置与参考点回归测试，防止上下颠倒。
7. 旧引擎在 `--pixel-error 2` 下会产生更多低置信干扰；真实 NEF 回归显示 1 px 候选配合独立残差精修更稳定。
8. HYG 的赤经原始单位是小时；离线星表转换为角度后再进入统一投影层，并由真实示例的 Bayer 标签测试覆盖。

首版当前是可验证的离线开发原型。速度和成功率需要更多不同相机、焦距、光害、地景与云量的照片样本评估，不以单张样例作普遍保证。
