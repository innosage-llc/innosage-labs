"""Independent recovery entry; no browser or running server required."""
import sys
import journal
import operations
from platform_io import STATE_FILENAME, Path, is_link

HERE = Path(__file__).resolve().parent

def recover():
    statefile = HERE / STATE_FILENAME
    video_file = HERE / 'video-review.json'
    if is_link(statefile) or is_link(video_file):
        raise ValueError('整理记录不能是链接。')
    data = journal.load(statefile) if statefile.exists() else {}
    video = journal.load(video_file) if video_file.exists() else {}
    # Older scans could shadow a standalone round. Never choose between two owners.
    if video.get('round'):
        if data.get('current_round'):
            raise ValueError('照片和视频均有活动整理记录，请保留日志并核对工作区。')
        import video_review
        # main() already holds the same operation lock as the browser.
        video_review.organize(video, 'restore')
        if video['status'] != 'review':
            raise RuntimeError(video['error'])
        print('本轮独立视频已还原，并通过完整性检查。')
        return 0
    if not statefile.exists() and not video_file.exists():
        print('没有找到需要还原的整理记录。')
        return 1
    if not data.get('current_round'):
        print('当前没有需要还原的整理记录。')
        return 0
    log = Path(data['current_round'])
    if log.parent != HERE / 'rounds' or log.is_symlink() or not log.is_file():
        print('整理记录缺失或路径异常，未执行还原。')
        return 1
    errors = operations.restore_and_verify(log)
    if errors:
        print('尚未完成还原，请保留现有文件并处理以下问题后重新运行：')
        for error in errors:
            print(error)
        return 1
    data['status'] = 'awaiting_visual_review'
    data.pop('current_round', None)
    data.pop('archive_layout', None)
    data.pop('verified_signatures', None)
    journal.save(statefile, data)
    print('所有记录的原始文件已还原，并通过完整性检查。')
    return 0

def main():
    try:
        with operations.exclusive(HERE):
            return recover()
    except (OSError, RuntimeError, ValueError, KeyError, TypeError) as e:
        print('还原未完成：', e)
        return 1

if __name__ == '__main__':
    sys.exit(main())
