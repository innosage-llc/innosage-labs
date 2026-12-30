"""Path-free scan failures shared by the worker, workbench and diagnostic export."""
import errno
import json
import os
import re

from platform_io import STATE_FILENAME, is_link, workspace_root

DENIED = 'SCAN_ACCESS_DENIED'
INCOMPLETE = 'SCAN_INCOMPLETE'
EMPTY = 'NO_REVIEWABLE_MEDIA'
CHANGED = 'SCAN_MEMBERSHIP_CHANGED'
OPERATIONS = ('list_directory', 'iterate_directory', 'classify_entry', 'stat', 'read', 'preview', 'publish', 'inventory')
SCOPES = ('root', 'subfolder', 'entry', 'workspace', 'unknown')


def problem(operation, scope, number=None):
    # Never echo an exception, a path or arbitrary fields from a saved receipt.
    if type(number) is not int or not 0 < number < 1000:
        number = None
    code = DENIED if number in (errno.EPERM, errno.EACCES) else INCOMPLETE
    return dict(code=code, operation=operation, scope=scope, errno=number)


def clean(value):
    if not isinstance(value, dict):
        return
    if value.get('code') in (EMPTY, CHANGED):
        return dict(code=value['code'], operation='inventory', scope='root', errno=None)
    if value.get('operation') in OPERATIONS and value.get('scope') in SCOPES:
        return problem(value['operation'], value['scope'], value.get('errno'))


def legacy(data, root):
    """v5 used str(OSError). Only a root match proves which operation failed."""
    errors = data.get('errors')
    if not isinstance(errors, list) or not errors or data.get('current_round'):
        return
    if data.get('roots') not in (None, [str(root)]):
        return
    for raw in errors:
        if isinstance(raw, str):
            match = re.match(r'^\[Errno (\d{1,3})\]', raw)
            if match:
                number = int(match[1])
                if raw.endswith(': ' + repr(str(root))):
                    return problem('list_directory', 'root', number)
                return problem('inventory', 'unknown', number)
    return problem('inventory', 'unknown')


def current(runtime, state, data=None):
    # A legacy standalone scan could replace the inventory without touching
    # a previously verified receipt. Never trust that receipt over scan errors.
    if state.get('status') not in ('blocked', 'ready', None):
        return
    issue = clean(state.get('scan_issue')) if state.get('status') == 'blocked' else None
    if issue:
        return issue
    if data is None:
        path = runtime / STATE_FILENAME
        if is_link(path) or not path.is_file():
            return
        try:
            data = json.loads(path.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            return
    if isinstance(data, dict):
        if (state.get('status') == 'blocked' and data.get('status') == 'awaiting_visual_review'
                and data.get('items') == [] and data.get('total') == data.get('done') == 0
                and data.get('errors') == [] and not data.get('current_round')):
            return clean(dict(code=EMPTY))
        return legacy(data, workspace_root(runtime))


def describe(issue):
    info = clean(issue)
    if info['code'] == EMPTY:
        return dict(info, en='The scan finished without finding reviewable media. Select a folder with supported photos or videos and choose option 1.',
                    zh='扫描完成，没有找到可筛选的素材。请选择含有支持的照片或视频的文件夹，再选 1。')
    if info['code'] == CHANGED:
        return dict(info,
                    en='The folder contents changed during review. Saved decisions are retained. Choose option 1 to scan again and review new or changed files.',
                    zh='复核期间文件夹内容发生变化。已保留之前的选择，请重新选 1 扫描并复核新增或变化的文件。')
    op = info['operation']
    if op == 'list_directory':
        en, zh = ('list the selected folder', '列出所选文件夹的内容') if info['scope'] == 'root' else (
            'list a subfolder', '列出子文件夹的内容')
    elif op == 'iterate_directory':
        en, zh = ('finish listing the selected folder', '完整列出所选文件夹的内容') if info['scope'] == 'root' else (
            'finish listing a subfolder', '完整列出子文件夹的内容')
    elif op == 'classify_entry':
        en, zh = 'identify a file or subfolder', '识别文件或子文件夹'
    elif op == 'stat':
        en, zh = 'read file information', '读取文件信息'
    elif op == 'read':
        en, zh = 'read a file', '读取文件内容'
    elif op == 'preview':
        en, zh = 'prepare a preview', '生成预览'
    elif op == 'publish':
        en, zh = 'save the new inventory', '保存新清单'
    else:
        en, zh = 'finish reading the folder', '完整读取文件夹'
    number = info['errno']
    name = errno.errorcode.get(number, 'errno')
    detail = f' ({name} {number})' if number else ''
    cause = 'Access denied' if info['code'] == DENIED else 'Scan incomplete'
    reason = '访问受限' if info['code'] == DENIED else '扫描未完成'
    if info['scope'] == 'workspace':
        return dict(info,
                    en=f'{cause}{detail}. Could not {en}. Check available space and workspace access, then choose option 1 to retry.',
                    zh=f'{reason}{detail}，无法{zh}。请检查存储空间和工作区读写状态，再选 1 重试。')
    return dict(info,
                en=f'{cause}{detail}. Could not {en}. Use a session that can read the entire folder, or select the folder again. Then choose option 1 to retry without resetting.',
                zh=f'{reason}{detail}，无法{zh}。请使用能读取整个文件夹的会话，或重新选择该文件夹，再选 1 重试，无需重置。')


def message(issue):
    locale = os.getenv('LC_ALL') or os.getenv('LC_MESSAGES') or os.getenv('LANG') or ''
    return describe(issue)['zh' if locale.lower().startswith('zh') else 'en']


class Failure(RuntimeError):
    def __init__(self, issue, *, origin=None):
        self.issue = clean(issue)
        self.origin = origin
        super().__init__(message(self.issue))
