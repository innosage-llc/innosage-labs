# Photo Curator — AI 照片整理工作台

[English](README.md) · **简体中文**

让 AI 帮你完成照片整理中最费时间的第一轮筛选，最终由你决定保留哪些照片。Photo Curator 是一个本地优先的 Skill，可以在你的电脑上打开照片整理工作台。

## 产品演示

中文视频 · 66 秒

https://github.com/user-attachments/assets/67809e9b-31e1-48ab-921a-78ef75c1e810

## 主要功能

- **节省时间：** 自动将相似照片和重复照片分组，由 AI 推荐值得保留的照片，并说明理由。
- **降低选择难度：** 对比、放大照片，随时修改 AI 的建议，也可以在同一组中保留多张照片。
- **找到节省空间的机会：** 播放实况照片，可选择只保留静态原图，也能复核截图和独立视频。
- **放心整理：** 确认后才移动原始文件，需要时可还原原始路径。

## 大批量照片如何处理

Photo Curator 将扫描、预览生成、工作台和文件操作放在照片所在的电脑上；视觉判断由当前 Agent 启用的图像工具完成。

1. **增量本地扫描。** 扫描时跳过隐藏目录、工具自身数据目录、归档目录和符号链接。符合条件的再次扫描会复用未变化文件的已有记录和预览：先比较文件大小与修改时间；时间戳变化时再用 SHA-256 校验。
2. **轻量预览。** 生成方向校正后的 JPEG 预览，最长边不超过 1200px，并提取可用的拍摄时间等元数据。原始照片不会被缩小、覆盖或修改。
3. **本地生成重复候选。** SHA-256 用于识别字节完全相同的文件；感知差异哈希（dHash）结合拍摄时间，生成相似照片和连拍候选。这些只是供视觉复核的线索，不会直接决定保留或删除。
4. **批量视觉复核。** 预览按时间顺序排成 4×4 网格，每张最多包含 16 张照片。**index.json** 将网格编号映射回照片 ID 和原始路径。Agent 查看实际画面，并检查分组成员和场景边界；无法可靠判断的照片可以保留待复核，不会凭空给出结论。
5. **可还原的本地整理。** 选择和文件操作记录保存在本地。只有你点击「确认整理」后才会移动文件；操作可以还原，Photo Curator 不会永久删除媒体文件。

**Token 成本说明：** 4×4 网格让视觉复核更容易批量进行，但不代表模型 Token 一定减少 16 倍。图片 Token 化和实际费用取决于 Agent、模型、图片 detail 设置及服务提供方。

实现依据：[扫描与增量复用](skill/is-photo-curator/scripts/scan.py)、[预览生成](skill/is-photo-curator/scripts/preview.swift)、[Windows 图片处理](skill/is-photo-curator/scripts/portable_images.py)、[4×4 网格](skill/is-photo-curator/scripts/grids.swift)和[视觉复核规范](skill/is-photo-curator/references/review.md)。

## API 用量观察（单次测试窗口，不代表产品基准）

在一次创始人实测窗口（2026 年 12 月 2 日至 8 日 UTC）中，API Usage Dashboard 按单个 API Key 和模型 **gpt-6.2-sol** 筛选后显示：

| 指标 | 观察值 |
| --- | ---: |
| 输入 Token | 2,192,412 |
| 缓存输入 Token | 2,049,728 |
| 缓存输入占比 | **93.49%** |
| 写入缓存的输入 Token | 141,994 |
| 未缓存输入 Token | 690 |
| 输出 Token | 10,968 |
| Token 总数 | 2,203,380 |

同一 API Key 用于 Skill 安装、文件夹权限排查和成功运行工作台。因此，这些数字是整个测试窗口的汇总，并非单独 50 张照片视觉分析的用量。93.49% 是这次样本的缓存输入占比，不是 Photo Curator 保证达到的缓存命中率，也不是每次运行的预期值。

API Prompt Caching 由模型服务提供方实现；Photo Curator 本身没有自建 API 缓存。实际用量会随 Agent、Prompt、模型和服务提供方设置变化。请以自己运行时的 API Usage 和 Spend 记录为准。

## 支持平台

| 使用方式 | 要求 |
| --- | --- |
| Codex（macOS / 64 位 Windows） | 能访问本地文件并执行命令 |
| 其他兼容的本地 Agent | 支持 Skill 安装、本地文件及命令操作，并具备图像工具 |
| ChatGPT 网页版（macOS / 64 位 Windows） | 账号支持自定义 Skill 上传，Desktop Commander 能访问照片所在电脑，并具备图像工具 |

生成 AI 建议时，助手需要用图像工具查看实际照片预览。详见下方的[系统要求](#系统要求)。

## 安装或更新工作台

### Codex 或兼容的本地 Agent

在需要使用 Photo Curator 的电脑上打开 Codex（或兼容的本地 AI Agent），新建一个对话，将下面的完整指令复制到对话框并发送给 AI。**这是发给 AI 的指令，不是终端命令。**

~~~text
请按照以下指南在当前电脑上安装或更新 Photo Curator（is-photo-curator），验证安装成功后用中文展示使用菜单。
https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-photo-curator/llms.txt
~~~

助手会检查安装情况、展示安装计划、安装或更新 Skill 并验证结果。已有的照片工作区、选择和还原记录会保留在原位置。

### ChatGPT 网页版 + Desktop Commander

连接 Desktop Commander 插件，使 ChatGPT 能操作照片所在的电脑。如果你的 ChatGPT 账号支持自定义 Skill 上传，请在 ChatGPT 对话框中发送以下指令：

~~~text
请按照以下指南中的 ChatGPT Web 账号上传流程，打包完整的 Photo Curator（is-photo-curator）Skill ZIP 供我上传到账号。上传完成后用中文展示使用菜单。
https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-photo-curator/llms.txt
~~~

将助手提供的 ZIP 上传到 ChatGPT 账号，或替换已经安装的 Skill。调用 Skill 打开工作台时，通过 Desktop Commander 授权需要整理的本地照片文件夹。后续更新也走同样的账号上传流程。

## 快速上手

在新的本地 Codex 对话中选择 **$is-photo-curator**；使用 ChatGPT 网页版时，调用已上传的 Skill。回复菜单编号，或直接告诉助手你想做什么：

| 选项 | 用途 |
| --- | --- |
| **1. 打开照片工作台** | 在照片所在电脑的浏览器中打开选定的照片文件夹，首次使用推荐选这一项。 |
| **2. 更新 is-photo-curator** | 检查并更新已安装的 Skill 和运行文件。 |

1. **选择照片文件夹。** 告诉助手要整理哪个文件夹，助手会打开本地工作台并扫描照片。
2. **复核 AI 建议。** 查看推荐照片及理由。点照片可放大，点 **LIVE** 封面可播放实况，也可以选择只保留静态原图。自由修改选择，操作会自动保存。
3. **复核截图和视频。** 在 **截图与视频** 中查看。如果某个类型不明确的片段确实是独立视频，可点 **标为独立视频**。
4. **确认整理。** 点 **确认整理** 才会移动文件。勾选保留的照片默认留在原文件夹。想归档时，勾选 **将保留照片归入「保留照片」文件夹**，将保留照片归入各自原文件夹下的 **保留照片** 子文件夹。不保留的照片移入待删除文件夹。标记为 **待复核** 或无法通过预览判断的照片留在当前位置。
5. **继续调整或还原。** 点 **继续调整** 可以修改选择，再确认本次改动；点 **一键还原** 可恢复原始文件路径。

## 隐私与文件安全

- 照片工作台、预览生成、文件移动和还原记录均在照片所在的设备上运行。
- AI 通过助手已启用的图像工具查看实际照片预览，这些预览可能会发送给 AI 模型分析。本地优先不代表 AI 分析完全离线。
- 确认整理后才会移动原文件。Photo Curator 不永久删除照片或视频，也不会覆盖已被占用的目标路径。仅将文件移入待删除文件夹，并不会释放磁盘空间。
- 请保留照片文件夹中的隐藏目录 **.photo-curator**，里面有预览、选择和还原记录。关闭工作台后，也可使用独立的一键还原启动器。

## 系统要求

- 本地 Skill 安装需要 Git 和 Bash，安装目录为 **~/.agents/skills/is-photo-curator/**，其中包含 Skill 和运行文件。
- **macOS：** Python 3.9 或更新版本、Swift 命令行工具、FFmpeg 和 ffprobe。
- **Windows（64 位）：** 用 Git Bash 安装，用 PowerShell 启动。首次运行时会下载并校验专用 Python 和媒体运行环境，不需要管理员安装或修改全局 PATH。
- **ChatGPT 网页版：** 获得授权的照片设备仍需要对应平台的运行环境；AI 复核需要图像工具。

更多细节请参阅 [Agent 安装指南](llms.txt)、[平台说明](skill/is-photo-curator/references/platforms.md)及[维护者验证指南](tests/README.md)。
