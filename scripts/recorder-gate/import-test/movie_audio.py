"""Verify the synthetic Library movies on the original movie clock."""
import array
import base64
import json
import math
import subprocess
import sys


def decode_aac(movie):
    # Remove container edits AND packet duration metadata. Decoding a playable
    # interval alone cannot show whether a hidden part survived in the AAC.
    def ffmpeg(data, *args):
        return subprocess.check_output([
            'ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-threads', '1',
            '-protocol_whitelist', 'pipe', *args, 'pipe:1'
        ], input=data, timeout=10)

    units = ffmpeg(movie, '-ignore_editlist', '1', '-f', 'mov', '-i', 'pipe:0',
                   '-map', '0:a:0', '-c:a', 'copy', '-f', 'adts')
    pcm = array.array('f', ffmpeg(units, '-f', 'aac', '-i', 'pipe:0',
                                  '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le'))
    if sys.byteorder != 'little':
        pcm.byteswap()
    assert pcm and all(map(math.isfinite, pcm)), 'empty or invalid decoded AAC'
    return pcm


def cues(pcm):
    # One-ms, 48-sample RMS windows, with a 10-ms debounce within one tone.
    active = [i // 48 for i in range(0, len(pcm) - 47, 48)
              if sum(x*x for x in pcm[i:i+48]) > 48 * (500 / 32768)**2]
    return [ms for i, ms in enumerate(active) if i == 0 or ms - active[i-1] > 10]


def verify_movies(files, fixtures):
    def saved(name, duration):
        timing = json.loads(files[name])
        assert set(timing) == {'durationMs', 'offsetMs'} and timing['durationMs'] == duration, timing
        assert type(timing['offsetMs']) is int, timing
        pcm = decode_aac(base64.b64decode(files['raw' + name], validate=True))
        return pcm, timing['offsetMs']

    # 1936 was the MOV's packet-copy offset. Rendering it through a new
    # encoder changes the offset by that encoder's priming, not the cue time.
    original = decode_aac((fixtures / 'three-tones.mov').read_bytes())
    expected = [1936 + ms for ms in cues(original)]
    assert expected == [2250, 3250, 4250], expected
    pcm, offset = saved('Labs146Movie', 6000)
    # 49,024 visible samples at 16 kHz, decoded here at 48 kHz.
    assert len(pcm) >= 49024 * 3
    mapped = [offset + ms for ms in cues(pcm)]
    assert mapped == expected, (mapped, offset)
    pcm, offset = saved('Labs146Apple', 3000)
    assert len(pcm) >= 144000
    apple = [offset + ms for ms in cues(pcm)]
    # The 48kHz input and new codec delay need not meet on a millisecond.
    assert len(apple) == 3 and all(abs(ms - target) <= 1 for ms, target in
                                   zip(apple, [300, 1300, 2300])), (apple, offset)

    for name, source, frames in [('Labs146Head', 'packet-head.mp4', 47168),
                                 ('Labs146Tail', 'packet-tail.mp4', 24000)]:
        # Each source hides a real tone within a partial AAC packet. Verify
        # that the detector is not vacuous, then demand exact float silence.
        assert max(map(abs, decode_aac((fixtures / source).read_bytes()))) > 0.1, source
        pcm, _ = saved(name, 2000)
        assert len(pcm) >= frames and not any(pcm), name + ': incomplete or audible hidden content'
    return {'movCuesMs': mapped, 'appleCuesMs': apple, 'headAndTailRawSilent': True}
