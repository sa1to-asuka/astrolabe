# 图像处理、堆栈与降噪来源

本文记录 2026-12-14 核查的上游项目。版本以仓库提交或发布版本为准；
发行包必须继续携带各自许可证，不能只保留 Astrolabe 的 GPL 许可证。

## 选型结论

| 能力 | 首选方案 | 许可证 | 接入方式 |
| --- | --- | --- | --- |
| 专业堆栈与配准 | Siril | GPL-3.0-or-later | 独立 `siril-cli` 进程，Rust 生成 `.ssf` 脚本并解析日志 |
| 轻量 Windows 备选 | ASTAP | MPL-2.0 | 独立 `astap_cli.exe` 进程；只通过命令和输出文件交互 |
| 完整堆栈实现参考 | DeepSkyStacker | BSD-3-Clause | 研究对齐、校准帧、sigma clipping 和批量任务模型 |
| 非破坏处理图 | Graphite | MIT / Apache-2.0 双许可 | 研究节点、图层、历史记录和 GPU 预览架构 |
| 调色与银河增强 | Aester | Apache-2.0（处理引擎） | 参照其线性输出、天空/地景分区与银河编辑数据模型 |
| AI 降噪 | SCUNet PSNR 模型 | Apache-2.0 | ONNX Runtime CPU/GPU，384px 分块、重叠加权拼接 |
| 图像编辑器交互 | ImageToolbox | Apache-2.0 | 参考滤镜参数、模型下载与端侧任务管理 |
| 高可用降噪网络备选 | NAFNet | MIT；内含 Apache-2.0 BasicSR 部分 | 仅把逐文件许可证一起带入，不能只写 NAFNet MIT |

应用代码是 GPL-3.0-or-later。Siril 以独立程序运行并通过命令行交换文件，
可以维持清晰的进程边界；任何直接复制进 Astrolabe 的 GPL 代码仍按 GPL 发行。
ASTAP 使用 MPL-2.0，修改其源文件时应保留文件级 MPL 许可。

## 上游核查

### Siril

- 官方项目：<https://gitlab.com/free-astro/siril>
- 官网：<https://siril.org/>
- 许可证：GPL-3.0-or-later。
- 用途：星点检测、配准、序列堆栈、校准帧、脚本、自动拉伸与专业图像处理。
- Windows 发行方式：使用官方 `siril-cli.exe`，不把其 GUI 嵌入 Tauri。
- Astrolabe 只生成受控脚本，使用绝对路径、独立任务目录、进度日志和取消入口。

### ASTAP

- 源码镜像：<https://github.com/han-k59/astap>
- 核查提交：`ca272460a1f2ec9b0201de9942693b496182ae39`（v2026.11.12）。
- 许可证：Mozilla Public License 2.0。
- CLI：仓库内的 `command-line_version/astap_cli.exe`，支持 `-extract`、
  `-analyse`、`-sip`、`-wcs`、`-progress`、`-threads` 等参数。
- 用途：Windows 本地星点分析、广角解算备选和图像质量评估。
- 限制：仓库 CLI 明确是不接受 RAW 的 barebone 版本；RAW 必须先由 Astrolabe
  解码为线性 TIFF/FITS，或调用完整 ASTAP 发行版。

### DeepSkyStacker

- 源码：<https://github.com/deepskystacker/DSS>
- 核查提交：`67ed4a8adbf525f4def5f2cebf57ff9f22e57a86`。
- 许可证：BSD-3-Clause，版权归 Luc Coiffier 及后续贡献者。
- 用途：批量堆栈、恒星配准、darks/flats/bias、sigma clip、彗星模式。
- 接入判断：Windows 原生完成度高，但当前代码库是 Qt/Visual Studio 工程，
  依赖较重。首版不直接嵌入，优先复用其任务语义和结果验证指标。

### Aester

- 源码：<https://github.com/slbz-afk/Aester>
- 核查提交：`39a3fd20c1243092dae2b99074364c6dcb451776`
  （1.0.0-rc.2 合并提交）。
- 许可证：处理引擎 Apache-2.0；桌面壳 GPL-3.0-or-later；
  第三方组件分别许可。
- 高价值点：
  - 同一机位星野连拍的天空/地景分区思路；
  - Siril 脚本生成、超时、取消、日志和跨平台进程守护；
  - 16-bit TIFF 与 32-bit float linear master 的产品分层；
  - 银河区域编辑、按层导出与可复核的亮迹处理。
- 采用边界：Astrolabe 参考其任务与数据设计；如需直接移植 Python
  处理代码，会按 Apache-2.0 保留 `LICENSE`、`NOTICE` 与修改说明。

### Graphite

- 源码：<https://github.com/GraphiteEditor/Graphite>
- 核查提交：`d1f556fd9b913a119c4fb134c0a5eec25c9203c3`。
- 许可证：MIT 或 Apache-2.0，由采用者选择；个别子目录另有说明。
- 用途：非破坏节点图、文档迁移、视口渲染、撤销/重做和参数求值。
- 接入判断：项目规模和架构远超首版，先采用其公开的节点与文档思想，
  不复制其完整编辑器。

### ImageToolbox

- 源码：<https://github.com/T8RIN/ImageToolbox>
- 核查提交：`7e21ec0a9a9c7a05b4e7ce3ceed6e7d15f83ff57`。
- 许可证：Apache-2.0。
- 用途：滤镜参数组织、图像批处理、端侧模型安装/校验和任务队列交互。

### SCUNet 与 AI 降噪

- 源码：<https://github.com/cszn/SCUNet>
- 权重：<https://github.com/cszn/KAIR/releases/download/v1.0/scunet_color_real_psnr.pth>
- 许可证：Apache-2.0。
- 核查提交：`52e440a80a655b01e0b41e9dd9bfe599bc11625e`。
- Zync 已验证的实现参数：约 17,946,072 参数；输入 `1x3x384x384`；
  stride 256，核心区 320，64px 重叠；CPU 两线程；原尺寸分块合成。
- Astrolabe 将记录导出模型 SHA-256、输入归一化、运行库版本和每个切片的
  累计权重，避免仅凭模型名判断来源。
- RAW 的 AI 降噪必须使用完整 RGB 解码/显影结果；相机内嵌 JPEG 只用于预览。

### FFDNet、MIRNetv2 与 NAFNet

- FFDNet：<https://github.com/cszn/FFDNet>；仓库未声明许可证，不复制或打包。
- MIRNetv2：<https://github.com/swz30/MIRNetv2>；Academic Public License，
  不用于免费发行版本。
- NAFNet：<https://github.com/megvii-research/NAFNet>；主许可证 MIT，
  部分 BasicSR 代码为 Apache-2.0。仅在需要第二模型时引入并保留完整许可文件。

## 许可与发行检查

每次发行必须完成以下事项：

1. 在“关于/开源致谢”中显示名称、上游 URL、版本/提交和许可证。
2. 对外部 Siril/ASTAP 发行包保留原始 LICENSE 与 NOTICE。
3. 模型文件单独记录上游 URL、转换日期、SHA-256 和许可。
4. 不打包未声明许可证或限制商业分发的模型。
5. 用户原始照片默认只读；缓存、日志和任务文件可独立清理。
6. 堆栈和处理均应支持取消、断点状态和明确的失败原因。
