#!/usr/bin/env python3
"""Thin repository wrapper around skill/is-photo-curator/scripts/hero_sample.py.

Keeps a single zero-duplication Hero Fixture builder so both repository tests/scripts
and installed ~/.agents/skills/is-photo-curator/ `workspace.py sample` run the exact same code.
"""
import sys
from pathlib import Path

EXAMPLE_DIR = Path(__file__).resolve().parent.parent
SKILL_SCRIPTS = EXAMPLE_DIR / 'skill' / 'is-photo-curator' / 'scripts'
if str(SKILL_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SKILL_SCRIPTS))

from hero_sample import (  # noqa: E402,F401
    Canvas,
    GPS_BIRTHDAY,
    GPS_PARK,
    LIVE_ASSET_UUID,
    SOUND_EXAMPLE,
    build_hero_fixture,
    main,
)


if __name__ == '__main__':
    main()
