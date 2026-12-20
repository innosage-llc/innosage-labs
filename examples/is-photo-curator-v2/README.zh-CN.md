# Photo Curator v2 — 统一 AI 选片台（照片 · 实况 · 视频）

[English](README.md) · **简体中文**

**一个文件夹 · 一个工作台 · 正交视角与筛选 · 默认不移动原件。**

Photo Curator v2（仓库目录 `examples/is-photo-curator-v2/`，统一 Skill 名 **`is-photo-curator`**）是在 [Photo Curator v1](../is-photo-curator/README.zh-CN.md) 基础上全新设计的统一工作台，彻底消除「经典版 / 分别筛选 / 事件整理 Beta」多模式割裂、双视频播放器、`完成本组` 阻塞素材库，以及移动原件后必须点「一键还原」才能继续调整的负担。

通过本目录安装会**直接原地安装或升级 `$is-photo-curator`**，不会在 Codex/ChatGPT 中留下两个互相抢触发的重复 Skill；如果旧目录仍有未完成的 v1 整理轮次，仍可通过该目录自带的 `一键还原.command`（Windows 为 `.cmd`）随时还原。

- [产品承诺、用户旅程与 Windows 验收清单](docs/product-promises.md)
- **产品与 UX 规范**：[docs/unified-workbench-spec.md](docs/unified-workbench-spec.md)
- **Apple 实况照片（Live Photo）格式与处理规范**：[docs/live-photo.md](docs/live-photo.md)
- **常见问题 FAQ（速度优化、模型与推理等级选择、断点续审、安全与隐私）**：[docs/faq.md](docs/faq.md)
- **Penpot 设计稿**：`Photo Curator · Web Workbench` → `03 · Photo Curator v2 · Unified Workbench`

## 选片进度停住了怎么办？

选项 1 和 2 会持续执行到本轮核验通过。准备视频和声音可能耗时较长，请保持原对话运行。若选片台提示等待，先检查 Codex 对话。若对话已经结束，点击 **复制继续选片指令**，发回原文件夹的对话。已提交的批次和用户选择会保留。网页无法自行唤醒已结束的对话。[查看恢复和验证步骤](docs/product-promises.md#review-continuity)

## v2 核心升级

1. **统一选片台（顶部仅保留 2 个主标签）**：
   - **`选片`**：用三组可自由组合的正交控制取代切换模式：
     - **组织视角**：`[ 按事件 | 相似与重复 | 按时间 ]`（v2.0 已在本地离线提取照片 EXIF 与视频 QuickTime GPS 坐标，静默辅助 `按事件` 拆分 >1 km 的不同地点，零云端上传）。
     - **素材类型**：`[ 全部 | 照片 | 视频 | 其他 ]`（目录没有某类素材时自动隐藏；进入任意单个事件详情后，同样可直接切换「本事件全部 / 仅看照片 / 仅看视频」）。
     - **去留状态**：`[ 保留 | 待淘汰 (GB) | 待复核 ]` + `筛选 ▾` + `批量与设置 ▾`。
   - **`精选素材库`**：随时实时同步所有已保留照片、实况、视频高光与整段可用视频，无需先点「完成本组」即可 **`导出精选集`** 或 **`✦ 一键成片`**（回忆电影 / 精彩集锦 / 原声日记 + 一句话补充）。
2. **默认不移动原件 + 不锁工作台的「清理淘汰素材」**：
   - 保留的照片、视频、待复核（`待复核`）与未确认短片 **始终留在原位**，不再打乱你原有的文件夹结构。
   - 点击底部 **`清理淘汰素材…`** 时，仅处理待淘汰项，两种清理方式任选：
     - **移入系统废纸篓（默认推荐）**：调用 macOS 系统废纸篓（`FileManager.trashItem`）/ Windows 回收站。请在清空前使用系统「还原」或「放回原处」。网络盘或移动盘建议选用「待清理」。
     - **移入根目录「待清理」文件夹**：集中存放供最后核对；你随时可在 Finder / 资源管理器直接删掉整个「待清理」文件夹，工作台会自动同步，绝不报错或要求「一键还原」。
   - 可选勾选（默认关闭）：同时将截图与录屏整理到根目录「截图与录屏」。
   - 对于文件夹移动，在 `批量与设置 ▾` 中提供非阻塞的 **`撤销上次清理`**。
3. **更可靠的 Apple 实况照片（Live Photo）支持（[docs/live-photo.md](docs/live-photo.md)）**：
   - 完整覆盖原生 `HEIC/JPG + MOV`、iPhone 编辑副本（`IMG_1234` 与 `IMG_E1234` 共享同一 UUID）、`.AAE` 编辑附属文件、流级 QuickTime 元数据、被去标签的 `JPG + MP4`（按可靠拍摄时间差 ≤ 2.5 秒保守配对），并将无配对静图的可播放实况短片自动升级为独立视频归组。
   - 在 `选片` 与 `精选素材库` 中均支持实况预览播放、封面异常自动修复与提示、实况原声丢弃提醒、`仅留静图` / `完整实况` 切换、`.AAE` 原子清理/撤销，以及导出同基名实况对以便无缝导回 Apple Photos。
4. **待确认短片原地操作**：
   - 在 `其他` 标签页内直接并排提供 **`标为独立视频`** 与 **`设置事件归属`**，不再需要跨版本跳转。
5. **与 v1 安全隔离**：
   - v2 运行记录独立存放在 `<文件夹>/.photo-curator-v2/`。若文件夹仍有未完成的旧版 `.photo-curator/` 归档轮次，v2 会提示先在旧版完成或还原，防止跨版本冲突。

## 使用 AI 助手一键安装或更新

### Codex 或兼容的本地 Agent

在存放照片的电脑上打开对话，复制并发送以下完整指令（这是发给 AI 的指令，不是终端命令）：

~~~text
请按照以下指南在当前电脑上安装或升级 Photo Curator v2（Skill 名：is-photo-curator），验证安装成功后用中文展示使用菜单。
https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-photo-curator-v2/llms.txt
~~~

### 本地直接打开（从仓库克隆目录）

```bash
python3 -B examples/is-photo-curator-v2/skill/is-photo-curator/scripts/workspace.py \
  --root /path/to/your-photo-folder open
```

## 运行要求与隐私边界

- **macOS**：Apple Command Line Tools（`swiftc`）、Python 3；含视频或实况照片时需要 `ffmpeg` 与 `ffprobe`。
- 声音分析默认关闭。在 **声音能力** 复制安装指令发给 Codex，返回后检查本机状态。开启 **本文件夹声音分析** 后，可补充视频、录屏和实况照片的声音线索。点击实际结果筛选素材，在播放器看同步字幕、回听环境声。用 **复制增量复核指令给 Codex** 获取带时间点的建议，再决定是否加入精选或保留完整实况。详见[使用流程](docs/product-promises.md)。
- **Windows**：用 Git Bash 安装，用 [PowerShell 启动器](skill/is-photo-curator/references/platforms.md)运行。经你确认后安装专用的 64 位运行环境。对白和环境声模型可分别选装。
- **100% 本地运行**：仅监听本机 `127.0.0.1` 随机端口，采用随机路径令牌与严格 `Origin` 校验。GPS 读取、预览图生成、声音分析与文件清理均在本机完成。AI 复核会向当前助手展示抽样画面及获准查看的文字。

## 自动化验证

在 `examples/is-photo-curator-v2/` 目录运行：

```bash
python3 -B -m unittest discover -s tests -v
```

测试范围与平台说明见 [tests/README.md](tests/README.md) 和 [skill/is-photo-curator/references/features-and-tests.md](skill/is-photo-curator/references/features-and-tests.md)。
