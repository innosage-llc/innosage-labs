"""Independent recovery entry; no browser or running server required."""
import sys
import journal
import operations
from platform_io import STATE_FILENAME, Path

HERE = Path(__file__).resolve().parent

def recover():
    statefile = HERE / STATE_FILENAME
    if not statefile.exists():
        print('没有找到需要还原的整理记录。')
        return 1
    data = journal.load(statefile)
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
        for error in errors: print(error)
        return 1
    data['status'] = 'awaiting_visual_review'
    data.pop('current_round', None)
    journal.save(statefile, data)
    print('所有记录的原始文件已还原，并通过完整性检查。')
    return 0

def main():
    try:
        with operations.exclusive(HERE):
            return recover()
    except (OSError, RuntimeError, ValueError) as e:
        print('还原未完成：', e)
        return 1

if __name__ == '__main__': sys.exit(main())
