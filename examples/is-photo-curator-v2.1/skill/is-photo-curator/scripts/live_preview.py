"""Generate a browser-compatible, disposable preview. Never change the Live pair."""
import journal
from platform_io import Path, is_link, workspace_root


def preview(source, video_id, expected_hash=None):
    import preview_media

    source=Path(source)
    journal.check_parents(source)
    if is_link(source) or not source.is_file() or not source.is_relative_to(workspace_root(preview_media.HERE)) or '..' in source.parts:
        raise RuntimeError('实况原件路径无效')
    digest=journal.digest(source)
    if expected_hash and digest!=expected_hash:
        raise RuntimeError('实况视频内容已改变，无法播放预览')
    return preview_media.live(source,digest)
