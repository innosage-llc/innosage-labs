"""Keep the printed and translated menus aligned with the installed guide."""
from pathlib import Path
import re
import unittest

EXAMPLE = Path(__file__).resolve().parents[1]
SKILL = EXAMPLE / 'skill' / 'is-photo-curator'


class ManualTest(unittest.TestCase):
    def test_numbered_menu_and_bundled_guide(self):
        manual = (SKILL / 'SKILL.md').read_text(encoding='utf-8')
        for header, name in [('| Option |', 'README.md'), ('| 选项 |', 'README.zh-CN.md')]:
            with self.subTest(name=name):
                table = header + manual.split(header, 1)[1].split('\n\n', 1)[0]
                self.assertEqual(re.findall(r'^\| \*\*(\d+)\. ', table, re.M), list('12345'))
                self.assertTrue(all(row.count('|') == 4 for row in table.splitlines()))
                self.assertIn(table, (EXAMPLE / name).read_text(encoding='utf-8'))
        for line in ('1. 照片自动筛选 · 经典版', '2. 按事件自动筛选 · Beta', '3. 更新 Skill',
                     '4. 功能与验证情况', '5. 查看安装版本', '2，只打开', '照片与视频分别筛选',
                     'For installation or option 3', 'For menu reply `4`', 'For menu reply `5`'):
            self.assertIn(line, manual)
        self.assertEqual(re.findall(r'curate --menu (\w+)', manual)[:3], ['1', 'split', '2'])
        guide = SKILL / 'references' / 'capabilities.md'
        self.assertIn(f']({guide.relative_to(SKILL).as_posix()})', manual)
        self.assertTrue(guide.read_text(encoding='utf-8').strip())
