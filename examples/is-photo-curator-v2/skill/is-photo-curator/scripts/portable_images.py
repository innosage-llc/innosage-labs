"""Image previews and numbered contact sheets on Windows."""
import json
from platform_io import Path, staged_file
import struct


def image_tools():
    try:
        from PIL import Image, ImageDraw, ImageOps
        from pillow_heif import register_heif_opener
        register_heif_opener()
    except ImportError as error:
        raise RuntimeError('无法加载 Windows 图像解码组件：' + str(error)) from error
    return Image, ImageDraw, ImageOps


def apple_asset_id(note):
    if not isinstance(note, bytes) or not note.startswith(b'Apple iOS\x00\x00\x01'):
        return ''
    endian = {b'MM': '>', b'II': '<'}.get(note[12:14])
    if endian is None or len(note) < 16:
        return ''
    count = struct.unpack_from(endian + 'H', note, 14)[0]
    for offset in range(16, min(16 + 12 * count, len(note) - 11), 12):
        tag, kind, size, location = struct.unpack_from(endian + 'HHII', note, offset)
        if tag == 17 and kind == 2 and 4 < size <= 256 and location + size <= len(note):
            try:
                return note[location:location + size].decode('ascii').strip('\x00 ')
            except UnicodeDecodeError:
                return ''
    return ''


def to_srgb(image, profile):
    """Convert tagged Display P3 and other RGB sources before stripping camera metadata."""
    if not profile or len(profile)>4*1024*1024:
        return image
    from io import BytesIO
    try:
        from PIL import ImageCms
        src=ImageCms.ImageCmsProfile(BytesIO(profile))
        dst=ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB'))
        return ImageCms.profileToProfile(image,src,dst,outputMode='RGB')
    except (ImportError, OSError, TypeError, ValueError, RuntimeError):
        return image
    except ImageCms.PyCMSError:
        return image


def _dms_to_deg(values):
    if not isinstance(values, (tuple, list)) or len(values) != 3:
        return None
    parts = [float(v) for v in values]
    return parts[0] + parts[1] / 60.0 + parts[2] / 3600.0


def extract_gps(exif):
    """Best-effort local EXIF GPS extraction without external services."""
    try:
        gps = exif.get_ifd(34853)
        if not gps:
            return None
        lat = _dms_to_deg(gps.get(2))
        lon = _dms_to_deg(gps.get(4))
        if lat is None or lon is None:
            return None
        lat_ref = str(gps.get(1) or 'N').upper()
        lon_ref = str(gps.get(3) or 'E').upper()
        if lat_ref == 'S':
            lat = -abs(lat)
        if lon_ref == 'W':
            lon = -abs(lon)
        if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0) or (lat == 0.0 and lon == 0.0):
            return None
        return {'lat': round(lat, 6), 'lon': round(lon, 6)}
    except (AttributeError, KeyError, TypeError, ValueError, ZeroDivisionError):
        return None


def preview(source, output):
    Image, _, ImageOps = image_tools()
    with Image.open(source) as original:
        exif = original.getexif()
        exif_ifd = exif.get_ifd(34665)
        gps = extract_gps(exif)
        width, height = original.size
        thumb = ImageOps.exif_transpose(original).convert('RGB')
        thumb.thumbnail((1200, 1200), Image.Resampling.LANCZOS)
        thumb = to_srgb(thumb, original.info.get('icc_profile'))
        thumb.save(output,'JPEG',quality=90,icc_profile=thumb.info.get('icc_profile'))
        pixels = list(thumb.convert('L').resize((9, 8), Image.Resampling.BILINEAR).getdata())
    bits = 0
    for y in range(8):
        for x in range(8):
            bits = (bits << 1) | (pixels[y * 9 + x] > pixels[y * 9 + x + 1])
    result = {'width': width, 'height': height, 'dhash': f'{bits:016x}',
              'luma_range': max(pixels) - min(pixels),
              'captured': exif_ifd.get(36867) or exif.get(306) or '',
              'asset_id': apple_asset_id(exif_ifd.get(37500))}
    if gps:
        result['gps'] = gps
    return result


def grids(state, folder):
    Image, ImageDraw, _ = image_tools()
    photos = sorted((x for x in state['items'] if x['kind'] == 'photo' and x.get('preview')),
                    key=lambda x: (x.get('display_time') or '9999', x['path']))
    mapping = [{'number': n, 'id': x['id'], 'path': x['path']} for n, x in enumerate(photos, 1)]
    folder.mkdir(exist_ok=True)
    for start in range(0, len(photos), 16):
        sheet = Image.new('RGB', (1440, 1200), 'white')
        draw = ImageDraw.Draw(sheet)
        for pos, item in enumerate(photos[start:start + 16]):
            x, y = (pos % 4) * 360, (pos // 4) * 300
            with Image.open(Path(item['preview'])) as image:
                image.thumbnail((344, 258), Image.Resampling.LANCZOS)
                sheet.paste(image, (x + (360 - image.width) // 2, y + (258 - image.height) // 2))
            name = Path(item['path']).name[:42]
            draw.text((x + 8, y + 273), f'{start + pos + 1} · {name}', fill='black')
        with staged_file(folder / f'grid-{start // 16 + 1:02d}.jpg') as staged:
            sheet.save(staged, 'JPEG', quality=85)
    with staged_file(folder / 'index.json') as staged:
        staged.write_text(json.dumps(mapping, ensure_ascii=False), encoding='utf-8')
