"""Synthetic stdio responses only. No account or media access."""
import io
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skill/is-photo-curator/scripts'))
import thread_usage as usage


class UsageTest(unittest.TestCase):
    def test_only_request_current_thread_and_weight_by_input(self):
        groups = [dict(inputTokens=100, cachedInputTokens=90, outputTokens=10),
                  dict(inputTokens=900, cachedInputTokens=0, outputTokens=20)]
        result = dict(summary=dict(lifetimeTokens=123456), threadUsage=dict(threadId='here', groups=groups))
        responses = [dict(id=1, result={}), dict(method='notification'), dict(id=2, result=result)]
        proc = SimpleNamespace(stdin=io.BytesIO(), stdout=[json.dumps(r).encode() for r in responses])
        self.assertEqual(usage.request(proc, 'here'), dict(input_tokens=1000, cached_input_tokens=90,
                                                         output_tokens=30, input_cache_hit_percent=9.0))
        sent = [json.loads(line) for line in proc.stdin.getvalue().splitlines()]
        self.assertEqual([s['method'] for s in sent], ['initialize', 'initialized', 'account/usage/read'])
        self.assertEqual(sent[-1]['params'], dict(threadId='here'))

    def test_no_account_fallback(self):
        for value in (None, {}, dict(threadId='here', groups=[]),
                      dict(threadId='other', groups=[dict(inputTokens=100)])):
            self.assertIsNone(usage.summarize(dict(summary=dict(lifetimeTokens=500),
                                                   threadUsage=value), 'here'))

    def test_zero_partial_and_invalid_counts(self):
        def report(*groups):
            return usage.summarize(dict(threadUsage=dict(threadId='here', groups=list(groups))), 'here')
        for g in (dict(inputTokens=0, cachedInputTokens=0), dict(inputTokens=10, cachedInputTokens=11),
                  dict(inputTokens=10, cachedInputTokens=-1), dict(inputTokens=10, cachedInputTokens=True)):
            self.assertIsNone(report(g)['input_cache_hit_percent'])
        partial = report(dict(inputTokens=10, cachedInputTokens=3), dict(inputTokens=20))
        self.assertEqual(partial['input_tokens'], 30)
        self.assertIsNone(partial['cached_input_tokens'])
        self.assertIsNone(partial['input_cache_hit_percent'])

    def test_no_host_no_launch(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(usage.subprocess, 'Popen') as launch:
            self.assertIsNone(usage.current_usage())
            launch.assert_not_called()
