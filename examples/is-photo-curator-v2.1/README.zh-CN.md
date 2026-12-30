# Photo Curator v2.1：AI 选片台

[English](README.md) · **简体中文**

> **预览与验证版本（`v2.1`）：** 本目录为正在迭代与验证的 v2.1 预览版（沿用同一 `$is-photo-curator` Skill 名）。如需使用未改动的稳定版本，请前往 [Photo Curator v2](../is-photo-curator-v2/README.zh-CN.md)。

## 帮你从一堆照片和视频里挑出想留的

同一张合照拍了八遍，哪张值得留？把这次出游的照片、实况照片和视频放在同一个文件夹里。AI 帮你对比相似照片、找出视频里值得留的几秒。你在选片台决定留什么，默认不移动原片。

## 使用 AI 助手一键安装或更新

### Codex 或兼容的本地 Agent

在存放照片的 Mac 或 Windows 电脑上，把下面两行复制给能在这台电脑上运行命令的 AI 助手。**这是发给 AI 的指令，不是终端命令。**

~~~text
请按照以下指南在当前电脑上安装或升级 Photo Curator v2.1（Skill 名：is-photo-curator），验证安装成功后用中文展示使用菜单。
https://raw.githubusercontent.com/innosage-llc/innosage-labs/main/examples/is-photo-curator-v2.1/llms.txt
~~~

安装完成后，确认助手给出了 v2.1 的安装版本和使用菜单。首次所需软件见[运行要求与隐私边界](#运行要求与隐私边界)。

### ChatGPT 网页版

用能操作本地文件的助手按 [v2.1 打包说明](llms.txt#L46-L56)准备 Skill ZIP，再到 ChatGPT 的 **Skills → Add → Upload from your computer** 上传或替换。菜单不显示时，先查 [OpenAI 的 Skills 说明](https://help.openai.com/en/articles/20001066-skills-in-chatgpt)。

上传只把 Skill 加到账号，不会连接本机或授权读取照片。要打开选片台，还需要在存放素材的电脑上连接 [Desktop Commander](skill/is-photo-curator/references/platforms.md#chatgpt-web--desktop-commander)，并授权这一个文件夹。

## 第一次怎么用

1. 调用 **`$is-photo-curator`**，回复 **1**，选择一小份想整理的素材。如果只想打开工作台、不开始 AI 分析，回复 **3** 或说「只打开」。
2. 用助手发来的链接打开选片台。在「相似与重复」里比较连拍、回放实况照片，或预览视频高光，自己决定哪些保留。
3. 到「精选素材库」看看选中的内容。需要带走时点「导出精选集」，或试试「一键成片」。清理淘汰素材是另一项操作，不会随选片或导出自动执行。

### 更新或文件夹访问受限后继续

选 **3** 打开选片台。若无法列出文件夹内容但本地工作区仍可用，只读恢复页会显示原因及已保存的复核批次数。在能读取整个文件夹的会话中，对同一文件夹选 **1**。若提示接管，确认**接管并继续**，原对话应停止操作。无需重置复核。

### 从头重新分析

选择 **帮助 → 从头重新分析…**，按当前安装的 v2.1 技能重新分析所有符合条件的原片，包括之前跳过或淘汰的素材。若更新后看不到入口，请用选项 **3** 重新打开工作台。确认一次后，新任务会永久清除此文件夹的旧分析、手动选择、反馈、编辑和审核快照。原片、已保存的导出文件和清理撤销记录不受影响。若想保留受保护的编辑，请选择「重新进行 AI 分析」。

在工作区与文件夹一致的本机 Orca 中，工作台可以请求打开新的 Codex 对话。若出现手动提示，请点 **复制新对话指令**，在能访问此文件夹的本机助手中新建对话，15 分钟内粘贴并发送。新任务启动前，原有审核记录保持不变。请从新对话中的链接查看实时进度。只有此文件夹已明确开启声音分析时才会分析声音。

若对话拒绝指令，先查看其他对话是否已启动分析。已启动就跟进该任务，勿重复重置。若未启动，请在等待页点 **获取新指令**，核对文件夹并确认，复制新指令到新对话发送。若页面已断开或刚更新过技能，先用选项 **3** 重新打开同一文件夹，再进入帮助。

### AI 是如何一步步做出建议的（四个阶段）

`1. 本机准备（零 Token）` → `2. 逐批领取证据` → `3. 共用选片标准（curation-v3）` → `4. 本机硬门禁核验`

每条建议都来自本机真实生成的拼图、视频帧与可选声音线索，原件始终留在原处，且本机 Python 会拦截漏判照片、截断对白或未核验的分组。查看 [Photo Curator v2.1 如何引导 AI 选片（含真实运行时证据）](docs/how-ai-reviews.zh-CN.md) · [事件分组说明](docs/events.md)。

### 查看本轮 Token 用量

复核结束后，文件夹下方会显示核验结果、保留情况和待办。打开 **核验详情** 可查看依据。摘要还会显示 Token 效率或无法显示的原因。普通助手分析需匹配本轮 Codex 记录才能实测。直接调用 OpenAI API 时，可使用接口返回的用量。留存资料充足且与本轮匹配时，也可在本地估算，无需 Codex。打开 **用量明细**、**用量说明** 或帮助即可查看详情。重新打开文件夹无需再次分析。[了解本轮用量](docs/review-usage.md#在工作台查看本轮用量)

### 用示例素材一键体验（零 Token 预览或真实试跑）

- **零 Token 立即预览**（在临时目录生成并打开已通过核验的「阳光公园与生日」工作台）：
  ~~~bash
  python3 -B ~/.agents/skills/is-photo-curator/scripts/workspace.py sample --mode preview
  ~~~
- **真实对话试跑**（仅在临时目录生成干净的原始示例素材，并输出可直接粘贴的 `$is-photo-curator 1` 指令）：
  ~~~bash
  python3 -B ~/.agents/skills/is-photo-curator/scripts/workspace.py sample --mode live
  ~~~

<a name="选片进度停住了怎么办"></a>

## 常见问题

[选片进度停住了怎么办？](docs/faq.zh-CN.md#选片进度停住了怎么办) · [其他常见问题](docs/faq.zh-CN.md)

## 运行要求与隐私边界

- **macOS**：Python 3 和 Apple Command Line Tools。处理视频或实况照片还需要 `ffmpeg` 和 `ffprobe`。
- **Windows**：用 Git Bash 安装，用 [PowerShell 启动器](skill/is-photo-curator/references/platforms.md#windows)运行。首次按需安装 64 位运行环境前会征求确认。
- 选片台和文件处理在本机运行。AI 复核会查看抽样预览，以及你允许使用的文字。声音分析默认关闭，可按文件夹开启。[隐私与文件安全](docs/faq.zh-CN.md#素材会上传吗)

## v2 核心升级

在同一个选片台按事件、相似与重复或时间浏览；不用先完成每个事件就能从精选素材库导出。若素材文件夹尚有未结束的 v1 整理，请在[旧版（仅维护）](../is-photo-curator/README.zh-CN.md)完成或还原，再用 v2 清理。

[使用流程与 Windows 验收](docs/product-promises.md) · [实况照片格式](docs/live-photo.md) · [产品与工作台规范](docs/unified-workbench-spec.md)

### 本地直接打开（从仓库克隆目录）

已克隆仓库并准备好本机依赖时，可从仓库根目录直接打开工作台，不启动 AI 复核：

~~~bash
python3 -B examples/is-photo-curator-v2.1/skill/is-photo-curator/scripts/workspace.py \
  --root /path/to/your-photo-folder open
~~~

## 自动化验证

在本示例目录运行 `python3 -B benchmarks/review.py`，即可用生成的照片离线复核。[用量基准说明](benchmarks/README.md)将模拟用量与自愿启用的 Codex 实测分开，可与最新 main 做同条件比较。用量变化只供参考。

从 `examples/is-photo-curator-v2.1/` 运行：

~~~bash
python3 -B -m unittest discover -s tests -v
python3 -B scripts/run_promise_health.py --include-ui
~~~

[测试范围](tests/README.md) · [平台验证记录](skill/is-photo-curator/references/features-and-tests.md)
