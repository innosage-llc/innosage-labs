# Photo Curator v2.1 如何引导 AI 做出高质量选片建议

[English](how-ai-reviews.md) · **简体中文** · [返回 v2.1 指南](../README.zh-CN.md)

Photo Curator 不会把整个文件夹丢给 AI 凭感觉「挑几张好看的」。它先在你的电脑上由本机 Python 准备好画面与声音依据，再引导 AI 按人和助手共用的选片标准（`curation-v3`）逐批核对，并在解锁选片台前用本机硬门禁拦住偷懒或漏检的提交——全过程不移动、不修改原片。

---

## 1. 一分钟看懂四个阶段

| 阶段 | 执行方 | 实际做什么 |
| --- | --- | --- |
| **1. 本机准备** *(零 AI Token)* | 你电脑上的本机 Python | 扫描文件夹、计算原件指纹、离线提取 EXIF/QuickTime GPS、配对 Apple 实况照片与 `.AAE` 文件，并在 `.photo-curator/v2.1/` 内生成编号拼图与视频关键帧。 |
| **2. 逐批领取证据** | 本机 Python 编排器 | 把照片、实况原声、视频和事件拆成带编号的小批次交给 AI，每批结果即时本地落盘，大文件夹随时可暂停续跑。 |
| **3. 共用选片标准（`curation-v3`）** | 你的 AI 助手 | 基于实际看到的拼图、关键帧和授权声音线索做判断，遵循与人工选片一致的书面原则。 |
| **4. 本机硬门禁核验** | 本机 Python 校验器 | 自动拦截漏判照片、非法标签、未核验分组与分界、截断对白、缺帧高光和过度拆分的事件，全部通过后才开放可编辑选片台。 |

---

## 2. 每一类素材是如何得出建议的

### 照片
- **编号 4×4 拼图核验**：AI 查看本机生成的编号拼图，而不是只看文件名或时间猜测。
- **最强替代测试**：建议淘汰前必须先问「与同瞬间最强的保留张相比，少了这一张会失去什么？」独一无二的纪念照不会因小瑕疵被淘汰，不同动作或视角的照片也会各自保留。
- **受控 `QUALITY` 观察标签**：存在画质或神态问题的连拍会标注来自 6 个受控标签的具体依据（`blur` 模糊、`exposure` 曝光、`composition` 构图、`expression` 表情、`occlusion` 遮挡、`framing` 裁切），并附简明中文理由。
- **收尾前核对分组与分界**：照片批次结束后，本机 Python 会要求逐组确认同组连拍确实属于同一主体/动作，且相邻组之间确有画面变化。

### Apple 实况照片（Live Photo）
- **三轮配对与 `.AAE` 伴随文件**：原生 `HEIC/JPG + MOV`、iPhone 编辑过的共享标识配对、以及去标签的 `JPG + MP4` 都会合成为一张实况卡片，动态文件不会混进独立视频列表。
- **9 帧「最佳瞬间」对比**：当封面静图闭眼或微糊时，助手会比对原静图与动态视频抽出的 9 个候选帧，仅在明显更好时提出建议；原片文件绝不被改写。
- **原声建议独立展示**：开启本文件夹声音分析后，真实笑声或对话可建议保留完整实况，但不会覆盖你的手动选择。

### 视频
- **三帧「前态 → 变化 → 结果」高光规则**：只有同一连续镜头里的三张有序画面确实呈现出转折（例如笑容展开、点亮蜡烛）才允许标记高光，单帧偶然好看不能冒充高光。
- **保留完整对白、图文声同等看待**：开启本文件夹声音分析后，画面与声音同等权重；若精选引用了某句对白，必须完整覆盖整句话，不能在句子中间截断。
- **无声绝不构成淘汰理由**：安静的落日空镜或没有高光的记录片断默认保留或标为待复核，绝不因为「没有声音」就被建议删除。

### 事件
- **日 → 事件 → 场景 → 瞬间**：事件按真实活动组织（详见 [事件分组说明](events.md)），不同日期分开，零星日常镜头归入同一组当日「随拍」。
- **离线 >1 km GPS 自动区分地点**：完全在本地解析的 EXIF 与 QuickTime GPS 坐标可自动区分同日相距超过 1 公里的不同地点活动。
- **边界校验与截图隔离**：截图自动归入「其他」，不污染事件故事线；本机 Python 会拦下过度拆分或过度合并的事件草案，并对未归组短片执行二轮复查。

---

## 3. 用真实运行时证据看全过程

### 共用的视觉对照标准（`curation-v3`）
人与助手共用同一份图示标准：上排表情稳定适合挑一张单人照；中排嘴角逐步上扬适合留作视频高光；下排两人目光转向彼此才构成人物互动，而不是前半段更快滚过的球：

![curation-v3 三排合成对照图示](../skill/is-photo-curator/references/quiet-sequences.png)

### 示例文件夹「阳光公园与生日」真实生成的编号拼图
下图是 v2.1 本机流程针对确定性合成 1 日示例（共 14 个文件：公园 4 连拍、带 `.AAE` 的实况照片、公园短片、午间笔记本随拍、界面截图、生日蛋糕与餐桌照、含「生日快乐」原声的 10 秒庆生视频、以及 4 秒无声落日空镜）真实生成的 `grid-01.jpg`：

![由 Hero Fixture 真实生成的 v2.1 照片编号拼图](evidence/hero/grid-01.jpg)

在真实核验摘要（[verify-summary.json](evidence/hero/verify-summary.json)）中：
- **照片（`#1–#8`）**：保留清晰微笑的 `#1`；同组 `#2` 标注 `blur`、闭眼的 `#3` 标注 `expression` 建议淘汰；双人挥手的 `#4`、午间笔记本 `#6`（归入随拍）、蛋糕特写 `#7` 与餐桌全景 `#8` 全部保留；`Screenshot_2026-10-05.png` 独立留在「其他」。
- **实况照片（`#5 · IMG_0005.jpg`）**：自动与 `IMG_0005.mov` 和 `.AAE` 配对；9 帧最佳瞬间推荐第 `15` 帧展开的笑容且不改动原件；原声复核结合笑声建议保留完整实况（`complete`）。
- **视频**：`VID_0010.mp4` 给出三帧点蜡烛高光并完整保留「生日快乐」对白；无声的 `VID_0011.mp4` 整段保留（`recommendation: keep`, `retention_mode: whole`）。
- **事件与存储**：离线 GPS 测得两地相距 `3.4 km`，自动形成 3 个事件（`上午公园散步与人像`、`10 月 5 日随拍`、`下午生日餐桌`）；所有状态收拢在 `.photo-curator/v2.1/`，14 个原件 SHA-256 逐字节未变（`verification: passed`, `pending_count: 0`）。

### 被本机 Python 当场拦截的 7 类偷懒/错误提交（[gate-receipts.json](evidence/hero/gate-receipts.json)）
在同一次运行中，自动化合同测试会故意提交 7 种典型偷懒或残缺结果，本机 Python 全部当场拒绝且不污染磁盘状态：

| 故意构造的错误/偷懒提交 | 本机 Python 实际拦截结果 |
| --- | --- |
| 批次中漏判某张照片 | 拒绝——必须逐项覆盖本批所有待判定照片。 |
| 填入未定义的画质标签 | 拒绝——只接受受控的 6 个 `QUALITY` 标签。 |
| 尚未核对分组与分界就直接收尾 | 拒绝——必须先完成同组一致性与相邻分界核验。 |
| 截断视频中的整句对白（`4.2s–5.0s` 截断 `4.2s–6.2s`） | 拒绝——对白精选必须保留完整的一句话。 |
| 视频动作精选仅引用少于 3 个连续阶段画面 | 拒绝——动作精选必须引用本机高清画面中的至少三个连续阶段。 |
| 把每张照片/视频各拆成一个独立事件 | 拒绝——活动边界校验拦截过度拆分并要求合并或说明依据。 |
| 重放过期或伪造的复核凭证 | 拒绝——每批提交必须绑定当前批次的实时核验状态。 |

### 选片台里的实时核验摘要（`本轮核验摘要` 与 `帮助` 抽屉）
复核通过后，主画布依然保持干净清爽：紧凑可折叠的 **`本轮核验摘要`** 位于用时报告下方（默认折叠），点击 **`帮助` → `AI 是如何给出这些建议的？`** 即可随时查看四阶段机制与当前文件夹的实时核验计数：

![按事件视图与默认折叠的本轮核验摘要](evidence/hero/workbench-events.png)

![展开本轮核验摘要并打开帮助抽屉中的四阶段说明与实时核验记录](evidence/hero/workbench-verify-summary.png)

### 两种安全试用模式（不碰你的真实相册）
你可以随时在临时目录一键生成这份「阳光公园与生日」合成示例素材（绝不写入仓库或改动你的个人照片）：

- **零 Token 立即预览**（直接生成已核验的示例工作台并在浏览器打开）：
  ```bash
  python3 -B ~/.agents/skills/is-photo-curator/scripts/workspace.py sample --mode preview
  ```
- **真实对话试跑**（仅生成干净的原始示例素材、不含 `.photo-curator/` 状态，并打印可直接粘贴给 AI 助手的 `$is-photo-curator 1` 试跑指令）：
  ```bash
  python3 -B ~/.agents/skills/is-photo-curator/scripts/workspace.py sample --mode live
  ```
*（如果在仓库克隆目录运行，将脚本路径换成 `examples/is-photo-curator-v2.1/skill/is-photo-curator/scripts/workspace.py` 即可。）*

---

## 4. 诚实的边界说明

- **本机 Python 在结构上保证什么**：复核与导出全程不改动原件；每张照片必被覆盖；画质标签、视频高光帧、完整对白和事件边界均经本机校验；你的手动勾选、暂缓与裁剪始终受保护；磁盘清理永远是独立的二次确认动作。
- **仍然由你来判断什么**：人物关系、个人情感分量、哪一瞬间最打动你，以及最终是否导出或清理淘汰项。AI 负责把筛选变快、变透明——**最终决定权始终归你**。

---

### 给开发者与贡献者
以上运行时证据全部由代码自动生成并在 CI 中零 Token 回归校验：
- 产品承诺注册表与四阶段流图：[promises/registry.json](../promises/registry.json) · [promises/journeys.json](../promises/journeys.json)
- 确定性示例生成器、移植视觉/视频片段与回放脚本：[fixtures/hero_generator.py](../fixtures/hero_generator.py) · [fixtures/hero_transcript.json](../fixtures/hero_transcript.json) · [tests/fixtures/slices/expected.json](../tests/fixtures/slices/expected.json)
- Tier 1 / Tier 2 / 可选 Tier 3 合同测试与本地健康报告：[tests/test_promise_contracts.py](../tests/test_promise_contracts.py) · [tests/test_v2_ui_promises.cjs](../tests/test_v2_ui_promises.cjs) · [tests/eval_live_agent.py](../tests/eval_live_agent.py) · [scripts/run_promise_health.py](../scripts/run_promise_health.py) · [scripts/render_promise_health.py](../scripts/render_promise_health.py)
- 证据溯源账本、产品承诺与转正验收清单：[evidence/hero/ledger.json](evidence/hero/ledger.json) · [product-promises.md](product-promises.md) · [promotion-checklist.md](promotion-checklist.md)
