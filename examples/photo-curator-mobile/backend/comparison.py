"""Evidence requirements for a two-finalist still comparison. Never ranks photos."""

from io import BytesIO

from PIL import Image, ImageChops, ImageFilter, ImageStat

from .protocol import check_request, fields, require

FULL = (0, 0, 1, 1)


def multiple(assets):
    return sum(a["kind"] == "photo" for a in assets) >= 2


def _inside(subject, crop):
    x, y, w, h = subject
    a, b, cw, ch = crop
    require(a <= x and b <= y and x + w <= a + cw and y + h <= b + ch)
    return ((x - a) / cw, (y - b) / ch, w / cw, h / ch)


def _box(image, area):
    x, y, w, h = area
    return tuple(min(n, f * n) for f, n in zip((x, y, x + w, y + h), image.size * 2))


def _image(row):
    with Image.open(BytesIO(row["data"][0])) as image:
        return image.convert("RGB")


def _error(first, second):
    return max(ImageStat.Stat(ImageChops.difference(first, second)).mean)


def _distinct(first, second):
    # A second JPEG encode can change the mean error by several levels on its
    # own. Require a visible residual (at least 16 levels on 1% of pixels).
    def smooth(image):
        return image.convert("L").filter(ImageFilter.GaussianBlur(0.75))

    difference = ImageChops.difference(smooth(first), smooth(second))
    return 100 * sum(difference.histogram()[16:]) >= first.width * first.height


def check_images(targets, evidence):
    """Check scale and correspondence before another provider turn and at commit.

    A matching low-frequency view alone could be an enlarged preview. Check
    that the target pair also contains information lost at preview scale.
    The reviewer decides what it means, including whether it suffices.
    """
    samples = []
    observations = []
    projections = []
    reduced_views = []
    resolved = False
    for target in targets:
        name = target["asset"]
        rows = {r["kind"]: r for r in evidence if r["asset"] == name}
        source = rows["detail"]
        preview, detail = _image(rows["preview"]), _image(source)
        observations.append(detail)
        crop = source.get("crop", FULL)
        region = target["region"]
        subject = _inside(region, crop)
        area = _box(preview, crop)
        expected = preview.crop(area)
        require(min(expected.size) >= 12)
        require(all(a >= 2 * b for a, b in zip(detail.size, expected.size)))
        require(abs(detail.width * expected.height / (detail.height * expected.width) - 1) < 0.10)
        reduced = detail.resize(expected.size, Image.Resampling.LANCZOS)
        projections.append(preview.resize(expected.size, Image.Resampling.LANCZOS, area))
        reduced_views.append(reduced)
        # An interpolated preview is not a new observation of either finalist.
        # Cameras crop before scaling. Test both rounded pixel boundaries
        # and the continuous source rectangle to avoid a half-pixel shift.
        for method in (
            Image.Resampling.NEAREST,
            Image.Resampling.BILINEAR,
            Image.Resampling.BICUBIC,
            Image.Resampling.LANCZOS,
        ):
            require(_distinct(detail, expected.resize(detail.size, method)))
            if crop != FULL:
                require(_distinct(detail, preview.resize(detail.size, method, area)))
        box = _box(detail, subject)
        region_image = detail.crop(box)
        require(min(region_image.size) >= 24)
        blurred = reduced.resize(detail.size, Image.Resampling.BICUBIC).crop(box)
        resolved |= _error(region_image, blurred) >= 2
        samples.append(region_image)
    # A plausible match in isolation is not enough. Both assignments can
    # look plausible after cropping. Require an unambiguous correspondence
    # in the low-resolution context or leave the pair unresolved.
    for i, view in enumerate(reduced_views):
        own = _error(view, projections[i])
        other = projections[1-i].resize(view.size, Image.Resampling.LANCZOS)
        require(own <= 14 and _distinct(projections[i], other) and own + 1 < _error(view, other))
    # Reject reused captures before comparing subject boxes. Two different
    # boxes within the same image can have arbitrarily different content.
    first, second = observations
    require(_distinct(first, second.resize(first.size, Image.Resampling.LANCZOS)))
    # Preserve the common sampling density. A fixed-size thumbnail can
    # erase the very detail the reviewer asked to compare.
    common = tuple(map(min, samples[0].size, samples[1].size))
    require(resolved and _error(*(im.resize(common, Image.Resampling.LANCZOS) for im in samples)) >= 1)


def validate(result, params, *, strict=False, committed=None):
    """Bind the model's evidence plan across turns, independently of citations."""
    comparison = result.get("comparison")
    if comparison is None:
        require(not strict and not committed and not (params["instruction"] and multiple(params["assets"])))
        return
    fields(comparison, "basis", "targets")
    targets = comparison["targets"]
    if comparison["basis"] == "overview":
        require(not strict and not committed and targets == [])
        return
    require(comparison["basis"] == "detail" and type(targets) is list and len(targets) == 2)
    stills = {a["id"]: a for a in params["assets"] if a["kind"] == "photo"}
    pair = {}
    for t in targets:
        fields(t, "asset", "region")
        name = t["asset"]
        require(name in stills and name not in pair)
        # Use the same normalized rectangle contract as a still request.
        check_request(
            dict(kind="detail", asset=name, timesMs=[], startMs=0, endMs=0, crop=t["region"]), stills[name]
        )
        pair[name] = t["region"]
    if not committed:
        requests = result["requests"]
        require(len(requests) == 2 and {r["asset"] for r in requests} == pair.keys())
        for r in requests:
            require(r["kind"] == "detail")
            _inside(pair[r["asset"]], r.get("crop", FULL))
        return targets
    require(targets == committed and not result["requests"])
    winners = {d["asset"] for d in result["decisions"] if d["pick"]}
    require(len(winners & pair.keys()) == 1 and (not strict or len(winners) == 1))
    check_images(committed, params["evidence"])
