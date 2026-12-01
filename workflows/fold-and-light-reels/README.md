# 两条可直接看的竖片

| 成片 | 片长 | 封面 |
| --- | --- | --- |
| [纸上街巷 · 我把早餐铺折进了明信片](media/paper-street.mp4?raw=1) | 13.37 秒 | [下载 3:4 JPG](media/paper-street-cover.jpg?raw=1) |
| [山眠 · 这只猫转过来，会变成什么？](media/mountain-cat.mp4?raw=1) | 11.97 秒 | [下载 3:4 JPG](media/mountain-cat-cover.jpg?raw=1) |

两条片均为 1080 × 1920、30 fps 的 H.264 MP4，内含原创声音与中文画面字。这些镜头来自可以实际操作的模型。第一条用到真实导出的两页纸样，还把一张全新的[黄昏渡口照片](ferry.jpg)折成了另一张明信片。第二条里转动的是同一份 STL。配乐以合成纸响、金属敲击和旋转声制成。

- [打开纸上街巷项目](../../examples/paper-street/README.md)，换自己的照片，或下载原版五秒开场和 A4 纸样。
- [打开山眠项目](../../examples/double-exposure/README.md)，切换 0°、45°、90°，或下载原版八秒影片、STL 和摆灯图。
- 若要补拍，请从模型侧前方拍纸卡，用一只手缓慢打开。雕塑实拍时把灯和屏固定，只转雕塑。两件样片展示的是数字模型，尚待实体打样。

## 本地重剪

从仓库根目录运行。需要 Node.js 22.12+、Chrome、Python 3、Pillow、NumPy、FFmpeg/ffprobe，以及 Poppler 的 pdftoppm。导出渡口版需要浏览器可用的 H.264 编码器。中文宋体、黑体和西文字体默认使用 macOS 系统字体；其他环境可用 CJK_SERIF、CJK_SANS 和 LATIN_FONT 指定已安装的字体文件。字体不随示例分发。

```sh
npm ci --prefix examples/paper-street
python3 -m venv .venv-reels
. .venv-reels/bin/activate
python -m pip install pillow numpy
python workflows/fold-and-light-reels/edit.py --out ~/Movies/fold-and-light
python workflows/fold-and-light-reels/check.py --media ~/Movies/fold-and-light
```

剪辑脚本从早餐铺照片、两张实际纸样、模型样片和第二张照片渲染成片。它把逐帧画面送进编码器，四个成品通过验证后，替换输出目录里的同名文件，临时文件随即回收。每个文件的时长、解码、声轨与封面尺寸均可用 check.py 复查。也可单独用可复刻的渡口照片试五秒开场。

```sh
cd examples/paper-street
npm run render -- --photo ../../workflows/fold-and-light-reels/ferry.jpg --title 最后一班渡船 --out ./dist/ferry --poster
```

The two original films, cover images and edit recipe are reusable under the repository license. The ferry reference is a synthetic image created for this project. No creator footage or third-party soundtrack is included.
