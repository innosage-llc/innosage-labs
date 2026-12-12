# Road Atlas · 从一段行车记录开始

[**立即看黄昏与雨夜 ↗**](https://road-atlas-pilot.innosage-draft.workers.dev/#tour) · [打开自己的录像](https://road-atlas-pilot.innosage-draft.workers.dev/#open) · [受邀加入共享地图](https://road-atlas-pilot.innosage-draft.workers.dev/#join) · [首次贡献](INVITE.md)

用桌面浏览器拖动中间的分隔线。点击 **Try my footage** 换成自己的视频。虚构样例无需登录。已拼接的 2:1 全景可转动查看，独立镜头分别保留。原片留在设备上。

**试试用自己的录像建模** · [转动虚构的三维示例](https://road-atlas-pilot.innosage-draft.workers.dev/#shape) · [10 秒建模步骤和本地助手提示词](MODEL.md#中文操作)

在本机回看彩色点云。地点观察获批后，可以选择单独授权粗略网格。另一位审核者通过后，成员能在同一地点转动它，并补充自己的一趟。网格仅供组内查看，真实录像、彩色模型和精确轨迹留在本机。

### 两个人的路线怎么连起来

[直接体验相邻路线 ↗](https://road-atlas-pilot.innosage-draft.workers.dev/#routes)。点琥珀色路线或按 **S** 切换视角，点 **Next link** 跳到下一处连接。**Open local videos** 可一次选两段录像，或只为当前选中的 A / B 选一段。每趟选一个镜头或一段拼接好的全景。两边按播放百分比同步。

- **都没定位**时，用三处连接把两条路线放在一起玩。路线明确标注模拟，没有经纬度，也不代表同一地点或同时拍摄。
- **一边有 GPS** 时，选对应的 A / B，点 **＋ GPS** 加载 GPX、CSV 或 JSON。此时只画这一边的轨迹，另一边仍能播放。两边都有 GPS 时按同一比例显示原始相对位置，即使它们相距很远。点击轨迹可跳回采样时刻。
- **有断点或文件异常**时，缺失处留空，不补虚构坐标。两次有效采样间显示最近一次实测点及其时间。常见 MP4 / MOV 定位或遥测标记会触发提示。部分机型需从厂家软件另行导出带时间的轨迹，只有拍摄地点不能生成路线。
- **参与共建**时，登录共享站点，点 **Add drive → Use simulated route**，确认可分享字段并授权。另一位审核者通过后，成员能看到基于观察记录生成的插画，也可单独授权和审核粗略 3D 网格。每趟最多一条模拟记录，既不上真实地图，也不计入同地点复访和导出。用 **My drives → Edit / add GPS** 保存 GPS 位置会撤下这趟行程的模拟展示及所附 3D，真实点位经独立审核才会上图。

在播放器里试加 GPS 只对本次回放生效。原视频和精确轨迹留在设备上。想保留两段 MP4 的离线回放，可用[单文件生成命令](README.md#two-drives-one-player)。同一趟的两个片段要加 `--same-drive`。生成的 HTML 内含完整片段，须保密。

### 克隆到自己电脑

使用 Node 24，在新目录运行。无需安装项目依赖或单独构建。

```sh
git clone --depth 1 --filter=blob:none --sparse https://github.com/innosage-llc/innosage-labs.git
cd innosage-labs
git sparse-checkout set examples/road-atlas
cd examples/road-atlas
npm start
```

打开[本地示例](http://127.0.0.1:8788/#tour)。本机使用单独的练习库。团队邀请码仅在[线上试点](https://road-atlas-pilot.innosage-draft.workers.dev/#join)使用。

同一处斑马线在前摄、侧摄和后摄里分别长什么样？先看一趟车怎么经过它。再找一位经过同一地点的人，补上另一种光线、天气或方向下的观察。

[下载离线体验包](sample/first-drive.zip) · [English](README.md) · [试点指南](FIELD-GUIDE.md) · [竞品与 P0 用户故事](PRODUCT.md)

[![上排三路同一秒，下排将右摄与后摄时刻错开后可见同一组白条](sample/crossing.jpg)](sample/first-drive.zip)

本机启动后访问 [相邻路线](http://127.0.0.1:8788/#routes)。

## 先体验一次

在 GitHub 上打开 [first-drive.zip](sample/first-drive.zip)，选 **Download raw file**，完整解压后用桌面浏览器打开 **index.html**。不需要账号、GPS、终端或自己的视频。

看前摄的白条，再看后摄。点击 **Reveal the crossing**。前摄停在第 3.3 秒，右侧切到第 4.1 秒，后摄切到第 4.7 秒。这三个数字只适用于样例。同一个地点经过一次，能留下几个互相补充的视角。点 **Same time** 回到同一时刻。

选 **Crosswalk → Save private bookmark**。书签只记这组视频的指纹、一个相对时间和标线类别。保留在自己手里。这个练习街区由程序生成，仅可用于本机演练。

**想直接换成自己的视频？** 点 **Open my footage**，选择同一趟中同时开始的 1 至 4 个文件。只要浏览器能解码，就可以直接查看完整的共同时间段。单个已拼接的 2:1 视频可试 **360° view**。点 **Back to sample** 返回练习。当前页面不上传素材。需要生成可反复打开的短预览，或浏览器打不开编码时，再走下方助手流程。

## 发给自己的本地 AI 助手

```text
帮我体验 Road Atlas。优先使用当前工作区的项目，否则从 https://github.com/innosage-llc/innosage-labs.git 的 main 分支克隆到新目录。阅读 examples/road-atlas/README.zh-CN.md 和 FIRST-DRIVE.md。先解压自带的虚构样例，给我可打开的本地页面，说明 Reveal the crossing 能看到什么。检查 Node、FFmpeg 和 ffprobe。只处理我明确选的一趟录像。单个已拼接 2:1 全景按全景模式处理，独立镜头分别保留。生成本机回看页并验证书签对应原片时间。不要把原片、画面、文件路径或元数据发给模型或外部服务，不要上传、注册、提交、推送或替我同意授权。最后给我本机页面入口，以及无需邀请和加入试点两种贡献方式。分享前停下。
```

使用云端模型的助手可能会把命令和输出传给服务商。如果路径敏感，请自己用下面的本地命令，或在本地应用里选择视频。

## 生成可反复使用的本地预览

进入 `examples/road-atlas`。使用 Node 24 和带有 ffprobe、libx264、v360 的 FFmpeg。不用安装项目依赖。原片保存在仓库之外。

```sh
node tools/first-drive.js --check
node tools/first-drive.js --demo
```

根据实际来源选一条命令，路径替换为本地路径。

| 录像 | 命令 |
| --- | --- |
| 同时开始的 1 至 4 路独立视频 | `node tools/first-drive.js "/路径/单次录像"` |
| 已拼接的 2:1 等距柱状全景 | `node tools/first-drive.js --panorama "/路径/全景.mp4"` |
| 从原片第 42.5 秒附近开始查看 | `node tools/first-drive.js --at 42.5 "/路径/前方.mp4" "/路径/后方.mp4"` |

打开终端给出的 **.local/field-…/index.html**。默认截取中间最多 30 秒，按 **Follow a detail** 可逐个调镜头。选一个标线或路牌，保存自己认可的时刻。网页显示相对原片起点的时间。检查画面后再决定是否贡献。工具不会自动判断路况或制作精确三维地图。

## 怎么让别人受益

- **想试建模**。把这段交给本机助手。读 examples/road-atlas/MODEL.md，运行虚构样例验证。只处理我选定的素材和时刻。生成 Private model.html 并核验视频配对，告诉我如何看质量报告和组内预览。原片、画面、日志、路径和轨迹留在本机，不注册、不提交、不推送，分享前停下。
- **暂时没有邀请**。选 **My result**，预览兼容性反馈。点 **Save feedback draft** 只会生成本地文件。可按[反馈模板](FIRST-DRIVE.md#help-without-an-invitation)手动提交经检查的字段或合成测试。不要附上视频、路径、GPS、截图、日志或书签。
- **已获试点邀请**。在地点列表里按 **What could my recording add?** 找出缺夜景、雨景、第二位贡献者或存在分歧的地点。能确定地点时选 **Revisit this place**。选原始录像，点 **Load a local bookmark**，重新确认现场画面、日期、方向及可见性。
- **还缺定位**。选择 **Place later → Save privately** 会在试点服务器上保存结构化草稿，运营方能够读取。之后用 **My drives** 补 GPS、人工选点或关联已有地点。分享需要明确授权并由其他审核者通过。已批准的记录可供参与者按 CC BY 4.0 署名复用。

本机演练和共享试点各有数据库。自动生成的预览仍可能有人脸、车牌及画面水印，请留在本机。私有书签可关联同一组素材。没有 GPS 时保留空值。仅在停车后操作。

[更多命令与故障排查](FIRST-DRIVE.md) · [运行本地地图](README.md#try-the-atlas) · [项目路线图](https://github.com/innosage-llc/innosage-labs/issues/267)
