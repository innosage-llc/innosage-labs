"""Keep the printed and translated menus aligned with the installed guide."""
from pathlib import Path
import re
import unittest

EXAMPLE = Path(__file__).resolve().parents[1]
SKILL = EXAMPLE / 'skill' / 'is-photo-curator'


class ManualTest(unittest.TestCase):
    def test_numbered_menu_and_bundled_guide(self):
        manual = (SKILL / 'SKILL.md').read_text(encoding='utf-8')
        # setup.sh prints the first table through its terminating blank line.
        menu = manual.split('| Option |', 1)[1].split('\n\n', 1)[0]
        numbers = re.compile(r'^\| \*\*(\d+)\. ', re.M)
        self.assertEqual(numbers.findall(menu), ['1', '2', '3', '4', '5', '6'])
        for number, title in [('1','照片智能筛选 · 经典版'), ('4','照片与视频智能筛选 · Beta'),
                              ('5','按事件智能筛选 · Beta')]:
            self.assertIn(f'{number}. {title}', menu)
            self.assertIn(f'curate --menu {number}', manual)
        self.assertIn('5，只打开', menu)
        self.assertIn('5，帮我按事件筛选这个文件夹', manual)
        self.assertIn('6. 查看已安装版本', menu)
        self.assertIn('For menu reply `6`', manual)
        guide = SKILL / 'references' / 'capabilities.md'
        self.assertIn(f']({guide.relative_to(SKILL).as_posix()})', manual)
        self.assertTrue(guide.read_text(encoding='utf-8').strip())
        for name in ('README.md', 'README.zh-CN.md'):
            with self.subTest(name=name):
                quick_start = (EXAMPLE / name).read_text(encoding='utf-8')
                table = next(part for part in quick_start.split('\n\n') if numbers.search(part))
                self.assertEqual(numbers.findall(table), numbers.findall(menu))
                if name == 'README.zh-CN.md':
                    titles = re.compile(r'^\| \*\*(.+?)\*\*', re.M)
                    self.assertEqual(titles.findall(table), titles.findall(menu))
                self.assertIn(f']({guide.relative_to(EXAMPLE).as_posix()})', table)
