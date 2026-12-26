"""Number-only review sheets rendered in memory from the current preview generation."""
import base64
import io
import json
import subprocess
import sys

import journal
import operations
import scan
import workflow
from platform_io import Path, STATE_FILENAME, is_link, workspace_root


CHANGED = 'Photo evidence changed. Rescan the folder before review.'


def _file(path):
    journal.check_parents(path)
    if is_link(path) or not path.is_file() or path.stat().st_nlink != 1:
        raise ValueError(CHANGED)
    return path


def _cell(runtime, item):
    source = Path(item['path'])
    if (item.get('cleared') or not source.is_relative_to(workspace_root(runtime))
            or '..' in source.parts or not scan.has_preview(item, runtime / 'previews')):
        raise ValueError(CHANGED)
    info = _file(source).stat()
    if (info.st_size, info.st_mtime_ns) != (item.get('size'), item.get('mtime_ns')):
        raise ValueError(CHANGED)
    data = _file(runtime / 'previews' / (item['id'] + '.jpg')).read_bytes()
    if not data.startswith(b'\xff\xd8'):
        raise ValueError(CHANGED)
    return data


def _snapshot(runtime, numbers, adjacent):
    state = journal.load(_file(runtime / STATE_FILENAME))
    folder = runtime / 'grids'
    _file(folder / 'generation.json')  # Older, unbound grids are only for local use.
    index = journal.load(_file(folder / 'index.json'))
    if (state.get('errors') or state.get('current_round') or is_link(runtime / 'previews')
            or not workflow.grid_current(state, runtime)):
        raise ValueError(CHANGED)
    if any(type(n) is not int or not 1 <= n <= len(index) for n in numbers):
        raise ValueError(CHANGED)
    pages = sorted({(n - 1) // 16 for n in numbers})
    if adjacent:
        if len(pages) != 1 or numbers != sorted(set(numbers)):
            raise ValueError(CHANGED)
        page = pages[0]
        pages.extend(p for p in (page - 1, page + 1) if 0 <= p * 16 < len(index))
    if len(pages) > 32:
        raise ValueError('This batch needs interactive review.')
    items = {item['id']: item for item in state['items']}
    return [[(entry['number'], _cell(runtime, items[entry['id']]))
             for entry in index[p * 16:p * 16 + 16]] for p in pages]


def _sheets(runtime, numbers, adjacent):
    runtime = Path(runtime)
    lock = runtime / 'operation.lock'
    journal.check_parents(lock)
    if is_link(lock) or (lock.exists() and lock.stat().st_nlink != 1):
        raise ValueError(CHANGED)
    with operations.exclusive(runtime, wait=True):
        pages = _snapshot(runtime, list(numbers), adjacent)
    return [_render(page) for page in pages]


def photo(runtime, numbers):
    """Return the assigned page first, then its in-range neighbours."""
    return _sheets(runtime, numbers, adjacent=True)


def finish(runtime, numbers):
    """Return each page involved in the requested checks once, in index order."""
    return _sheets(runtime, numbers, adjacent=False)


# Photo-only macOS installs have Swift and AppKit without Pillow or FFmpeg.
# Feed only numbers and JPEG bytes to the renderer, never paths or camera metadata.
_SWIFT = """
import AppKit
struct Cell: Decodable { let number: Int; let jpeg: Data }
let cells = try JSONDecoder().decode([Cell].self, from: FileHandle.standardInput.readDataToEndOfFile())
let sheet = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1440, pixelsHigh: 1200,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: sheet)
NSColor.white.setFill()
NSRect(x: 0, y: 0, width: 1440, height: 1200).fill()
for (slot, cell) in cells.enumerated() {
    guard let image = NSImage(data: cell.jpeg) else { exit(1) }
    let x = CGFloat(slot % 4 * 360), y = CGFloat((3 - slot / 4) * 300)
    let scale = min(344 / image.size.width, 258 / image.size.height)
    let w = image.size.width * scale, h = image.size.height * scale
    image.draw(in: NSRect(x: x + (360-w)/2, y: y + 32 + (258-h)/2, width: w, height: h))
    (String(cell.number) as NSString).draw(at: NSPoint(x: x+8, y: y+4),
        withAttributes: [.font: NSFont.boldSystemFont(ofSize: 22), .foregroundColor: NSColor.black])
}
NSGraphicsContext.restoreGraphicsState()
guard let jpeg = sheet.representation(using: .jpeg, properties: [.compressionFactor: 0.85]) else { exit(1) }
FileHandle.standardOutput.write(jpeg)
"""


def _render(cells):
    if sys.platform == 'darwin':
        payload = [dict(number=n, jpeg=base64.b64encode(data).decode()) for n, data in cells]
        try:
            return subprocess.run(['/usr/bin/swift', '-e', _SWIFT], input=json.dumps(payload).encode(),
                                  capture_output=True, check=True, timeout=120).stdout
        except subprocess.SubprocessError:
            raise ValueError(CHANGED) from None

    from PIL import Image, ImageDraw, ImageFont
    sheet = Image.new('RGB', (1440, 1200), 'white')
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default(size=22)
    for slot, (number, data) in enumerate(cells):
        x, y = (slot % 4) * 360, (slot // 4) * 300
        with Image.open(io.BytesIO(data), formats=['JPEG']) as image:
            image.thumbnail((344, 258), Image.Resampling.LANCZOS)
            sheet.paste(image, (x + (360 - image.width) // 2, y + 10 + (258 - image.height) // 2))
        draw.text((x + 8, y + 271), str(number), fill='black', font=font)
    out = io.BytesIO()
    sheet.save(out, 'JPEG', quality=85)
    return out.getvalue()
