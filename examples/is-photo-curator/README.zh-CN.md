# is-photo-curator 照片整理工作台

[English](README.md) · **简体中文**

## 复制这段话，安装或更新工作台

```text
按 llms.txt 的步骤操作，完成后用中文显示菜单。
https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-photo-curator/llms.txt
```

助手会检查安装情况，把技能和运行文件放到 `~/.agents/skills/is-photo-curator/`。安装需要 Git 和 Bash。Windows 用户用 Git Bash 安装，再用 PowerShell 启动工作台。

## 打开照片工作台

在新的本地 Codex 对话中选择 **`$is-photo-curator`**，然后回复菜单编号，或直接告诉助手你想做什么。

| 选项 | 用途 |
| --- | --- |
| **1. 打开照片工作台** | 在这台电脑的浏览器中打开你选定的照片文件夹，首次使用推荐选这一项。 |
| **2. 更新 is-photo-curator** | 检查并更新已安装的技能和运行文件。 |

在 macOS 上，工作台需要 Python 3.9 或更新版本、Swift 命令行工具、FFmpeg 和 ffprobe。在 64 位 Windows 上，启动器首次运行时会准备专用的 Python 和媒体工具，并校验文件哈希。生成 AI 建议时，助手需要用图像工具查看实际预览。

目前已在 macOS 上验证。Windows 原生运行和 ChatGPT 网页版账号上传仍待端到端验证。

## 挑选、整理和还原

1. **挑选照片。** 点照片可放大，点 **LIVE** 封面可播放实况。选择会自动保存。勾选保留的照片默认留在原文件夹。想归档的话，在审核页勾选 **将保留照片归入「保留照片」文件夹**。确认整理后，每张照片会移入原文件夹下的 **保留照片** 子文件夹。如果已经整理过，先点 **继续调整** 回到审核页。标记为 **待复核** 或无法通过预览判断的照片会留在当前位置。
2. **核对视频。** 工作台可根据录制信息识别部分独立短视频。遇到类型不明确的文件，可以在 **截图与视频** 中复核。如果卡片上有 **标为独立视频**，确定该文件是独立视频后再点这个按钮。
3. **确认整理。** 点 **确认整理** 才会移动原文件。后续也可以调整选择，再确认本次改动。在 Diffusion Studio 项目中，整理会同时更新 `assets.yml` 里的 `path` 和 `source`。
4. **一键还原。** 点 **一键还原** 可恢复原文件路径和素材清单。请保留照片文件夹中的隐藏目录 `.photo-curator`，里面有预览、选择和还原记录。

文件操作在照片所在的设备上完成。助手通过已启用的图像工具查看预览。使用 ChatGPT 网页版上传技能或通过 Desktop Commander 打开已授权的照片文件夹，请参阅[安装指南](llms.txt)和[平台说明](skill/is-photo-curator/references/platforms.md)。

这个 Labs 示例基于提供的 Photo Curator V2 技能。各支持平台共用同一套工作台和整理日志格式。
