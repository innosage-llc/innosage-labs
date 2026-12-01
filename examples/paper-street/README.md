# 纸上街巷 · Paper Street

一张明信片，打开是一家巷口早餐铺。转过一点，能看清竹蒸笼、蓝板凳和店面之间的空隙。播放五秒开场，镜头从雨棚下进巷，再回到合起的卡。换一张自己的照片，能带走同一场景的短片和纸模。

![巷口早餐明信片的实际三维预览](public/sample/paper-street.jpg)

[看原版五秒竖片](public/sample/paper-street.mp4?raw=1) · [下载两张 A4 图纸](public/sample/paper-street.pdf?raw=1) · [原始早餐铺画面](assets/breakfast.jpg)

## 用自己的照片做一次

从仓库根目录进入示例。使用 Node.js 22.12 或更高版本，以及支持 WebGL 2 的桌面浏览器。Chrome 或 Edge 的本地 H.264 编码能力决定能否直接导出影片。首次安装需要网络。

```sh
cd examples/paper-street
npm ci
npm run dev
```

1. 打开终端显示的本地网址。拖动卡片改变观察方向，或拖「折纸开合」看两层纸片怎么站起来。点播放看完整运镜。
2. 点「替换本地照片」。选 JPEG、PNG 或 WebP，最好有明显的前、中、远景。软件把画面裁成 16:9，再沿图像边缘寻找两条可以用剪刀走完的切线。上下移动切线，把想要的主体留住。
3. 改题名，分别点 MP4 和 PDF。两份文件采用当前照片、切线和题名。本机处理照片，刷新即恢复早餐铺示例。自带场景有单独的干净底图和可翻雨棚；普通照片背后的遮挡用边缘色延展，适合从卡片正面观察。
4. 用手机查看时，可将下面构建所得的整份 dist 目录放进自己的静态服务器。样片和图纸随目录一起复制。

```sh
npm run build
```

## 把它做成纸卡

A4 单面、实际尺寸 100%，关闭「适应页面」。先用尺量第一页的校准线，应为 50 mm。合起的卡为 118 × 76 mm。建议 180–220 g/m² 卡纸、剪刀、直尺和少量胶。

1. 剪下卡体，沿中缝压痕。第一页的独立封面贴在背板外侧，使图像上缘靠主折痕。
2. 剪下 M 店面和 F 桌凳，保留底部 4 mm 胶舌。可以先用细针把编号点的位置转印到背面。两片底部分别粘在离主折痕 9 mm 和 19 mm 的虚线上。
3. 将撑条两端的 4 mm 胶舌折起。M1、M2 从背板连到中景背面，跨距 9 mm。F1、F2 从中景正面连到前景背面，跨距 10 mm。同编号的点保持等高，纸卡全开时撑条应平行于桌面。
4. 示例另有红白雨棚，沿上缘粘在店面的对应位置，拍摄时向外挑开约 30°。第一次先干合，确认撑条能收回再压实胶舌。纸厚、压痕和胶量会影响实物闭合。

## 一只手怎么拍

| 时间 | 动作 |
| --- | --- |
| 0–2 秒 | 手机竖拍俯视桌面。让合起的卡占画面中央。画面字「这家早餐铺，合起来只有一张明信片大」。 |
| 2–5 秒 | 拇指按住底页，另一只手或一根手指慢慢抬起背板。镜头向右侧移一点，让蓝板凳和蒸笼离开店面。保留纸张声音。 |
| 5–10 秒 | 把手机放低，对准雨棚。接上导出的五秒片，利用同一条红白边做转场。 |
| 10–13 秒 | 桌上摆开 A4 零件，再叠上一眼自己照片做的版本。结尾问「你会把哪家小店折起来？」 |

## 从源码重做导出

```sh
npm test
npm run check:browser
npm run render -- --poster
npm run render -- --photo "./my-photo.jpg" --title "雨后的街" --out "./dist/my-print"
```

渲染和浏览器检查需要 Chrome。本机没有系统 Chrome 时，可设置 CHROME_BIN 指向已有 Chromium，或执行 npx playwright install chromium。当平台缺少 H.264 WebCodecs 编码器时，在 render 命令后加 --frames，使用本机 FFmpeg 逐帧合成。--proof-only 只出 PDF，配合 --poster 额外出预览图。

src/model.js 定义毫米尺寸、剪影、铰链和五秒循环；src/stage.js 和 src/pattern.js 分别读取它来搭建三维模型与纸样。片中的巷内画面来自卡片使用的同一张底图。src/art.js 负责本地照片替换。三张示例图是为本项目原创生成的早餐铺、清掉桌凳的店面和清掉店面的巷景。它们是虚构场景；预览和短片是程序渲染。

验证使用全新的桌面和手机宽度浏览器会话、另一张合成照片、MP4/PDF 下载、错误照片后的恢复，以及两页 A4 和视频首末帧检查。实物裁切、粘贴和手持拍摄留待首次打样。

**English.** A local, folding photo diorama with a 118 × 76 mm card, a two-page A4 pattern and a five-second 9:16 H.264 opener. Drag the sample to orbit, import your own photo, adjust the two depth contours, and export both files. The frame trajectory and mechanism are open to modification under the repository license.
