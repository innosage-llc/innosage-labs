"""Run the Hero-backed batch protocol against a disposable, deployed v2.1."""
from collections import defaultdict
import json
from pathlib import Path
import hashlib
import time

import albums
import codex_review
from usage import Meter, score

# Decisions for generated park cells. The model returns only a code per cell.
DECISIONS = {
    'S': (True, 'Solo portrait with clear eyes and smile', []),
    'P': (True, 'Distinct pair waving', []),
    'B': (False, 'Smear across the face vs the clear solo in this burst', ['blur']),
    'E': (False, 'Eyes closed vs open in the same portrait burst', ['expression']),
    'U': (True, 'Keep for closer inspection', []),
    'D': (False, 'Identical copy of the first portrait', []),
}


def decision(n, code):
    keep, reason, tags = DECISIONS[code]
    return dict(numbers=[n], keep=keep, reason=reason, observations=tags)


def expected(filename):
    if filename == 'copy.jpg':
        return 'D'
    if filename == 'slight-smile.jpg':
        return 'U'
    if filename == 'no-exif.jpg':
        return 'P'
    return 'SBEP'[(int(filename[5:9]) - 1) % 4]


def events(task, mixed):
    groups = defaultdict(list)
    for item in task['items']:
        category = 'album'
        if mixed:
            category = ('park' if item['name'] < 'IMG_0007' else
                        'notes' if item['name'] == 'IMG_0007.jpg' else 'birthday')
        groups[item['day'], category].append(item['number'])
    result = []
    for (_, title), numbers in groups.items():
        scenes = [dict(title=f'{title} {i//16+1}', numbers=numbers[i:i+16],
                       advice='Compare nearby poses within this sequence')
                  for i in range(0, len(numbers), 16)]
        result.append(dict(title=title, summary='Synthetic sequence', idea=title, scenes=scenes))
    return dict(events=result)


class Review:
    def __init__(self, root, modules, threads=None):
        self.root = root
        self.rt = modules['workflow'].HERE
        self.mods = modules
        self.cur = modules['curation']
        self.batch = modules['curation_batch']
        self.ctrl = modules['curation_control']
        self.journal = modules['journal']
        self.flow = modules['workflow']
        self.merge = modules['merge_review'].merge
        self.video = modules['video_review']
        self.threads = threads
        self.progress = self.rt / 'curation-progress.json'

    def data(self):
        return self.journal.load(self.flow.STATE)

    def scan(self):
        self.flow.scan_workspace()
        try:
            self.flow.make_grids()
        except RuntimeError:
            bad = [dict(id=i['id'], reason='Corrupt fixture failed decoding')
                   for i in self.data()['items'] if i.get('error') and Path(i['path']).name == 'broken.jpg']
            if self.case != 'corrupt' or not bad:
                raise
            self.merge(dict(unavailable=bad))
            self.flow.make_grids()
        self.names = {row['number']: Path(row['path']).name
                      for row in self.journal.load(self.rt / 'grids' / 'index.json')}
        if self.video.mixed_sources(self.data()):
            import hero_sample
            view = self.video.prepare()
            if self.state['audio']:
                cues = hero_sample.load_transcript()['stub_audio_cues']
                hero_sample.seed_deterministic_audio(self.mods, self.rt, self.data(), view, cues)
            else:
                for item in view['items']:
                    self.mods['video_context'].prepare(dict(
                        id=item['id'], revision=view['revision'], audio=False))

    def task(self, pending):
        claim = self.ctrl.claim(self.rt, self.state, pending)['task']
        self.meter.counts['repeats'] += int(claim['repeated'])
        return self.batch.begin(self.state, claim['number'], self.cur.inspect,
                                self.cur.review_report, None, None, None)

    def submit(self, task, payload):
        path = None
        if payload is not None:
            if 'review_token' in task:
                payload['review_token'] = task['review_token']
            path = self.root.parent / 'submission.json'
            path.write_text(json.dumps(payload))
        self.batch.submit(self.state, task['number'], path, self.cur.inspect)
        self.meter.counts['batches'] += 1

    def record(self, task, result, images=(), frames=0, cues=0):
        if self.threads is None:
            # Strip random workspace prefixes. Keep the real instructions and cell metadata.
            packet = json.loads(json.dumps(task).replace(str(self.root), 'album'))
            self.meter.mock(packet, result, images, frames, cues)

    def reference(self, filename):
        if self.case == 'edit' and filename == albums.name(1):
            return 'B'
        return expected(filename)

    def photos(self, task):
        nums = task['numbers']
        images = [Path(task['artifact'])]
        groups = defaultdict(list)
        rows = []
        for n in nums:
            filename = self.names[n]
            if filename.startswith('IMG_'):
                import hero_sample
                spec = hero_sample.load_transcript()['golden']['photos'][filename]
                rows.append(dict(numbers=[n], **spec))
                if filename <= 'IMG_0003.jpg':
                    groups[0].append(n)
            else:
                code = self.choices[n] if self.threads is not None else self.reference(filename)
                rows.append(decision(n, code))
                if filename.startswith('park-') and code in 'SBE':
                    groups[(int(filename[5:9]) - 1) // 4].append(n)
        payload = dict(decisions=rows, groups=[g for g in groups.values() if len(g) > 1])
        if nums[0] == 1 and self.case in ('partial', 'retry', 'stale', 'resume'):
            first = dict(payload)
            if self.case == 'partial':
                first['decisions'] = rows[:-1]
            if self.case == 'retry':
                first['decisions'] = [dict(rows[0], observations=['unknown'])] + rows[1:]
            self.record(task, first, images)
            if self.case == 'resume':
                self.journal.save(self.progress, self.state)
                self.state = self.journal.load(self.progress)
            else:
                try:
                    stale = dict(task, number=0) if self.case == 'stale' else task
                    self.submit(stale, first)
                except ValueError:
                    self.meter.counts['rejected'] += 1
                else:
                    raise RuntimeError('invalid submission accepted')
            self.meter.counts['retries'] += 1
            self.meter.counts['repeated_cells'] += len(first['decisions'])
            task = self.task(self.cur.inspect(self.state))
        if self.threads is None:
            self.meter.counts['context_cells'] += sum((n - 1) // 16 == (nums[0] - 1) // 16
                                                     and n not in nums for n in self.names)
        self.record(task, payload, images)
        self.submit(task, payload)
        self.meter.counts['photo_decisions'] += len(rows)
        self.assigned.update(self.names[n] for n in nums)
        if 'IMG_0005.jpg' in self.names.values():
            self.live_cover()

    def live_cover(self):
        data = self.data()
        n = next(k for k, v in self.names.items() if v == 'IMG_0005.jpg')
        sample = self.mods['live_covers'].agent_samples
        evidence = sample(data, n, None)
        choice = evidence['frames'][-2]
        self.record(evidence, choice, [Path(evidence['sheet'])], len(evidence['frames']))
        sample(data, n, (evidence['motion'], choice, 'Open eyes in motion'))
        self.journal.save(self.flow.STATE, data)

    def finish(self, task):
        checks = task['pending_checks']
        while checks['groups'] or checks['edges']:
            patch = dict(scene_coherence=[dict(numbers=g, subject='Portrait',
                         continuity='Continuous poses on the lawn') for g in checks['groups']],
                         scene_separations=[dict(numbers=e['numbers'], reason='Change of pose or scene')
                                            for e in checks['edges']])
            self.record(checks, patch)
            self.merge(patch)
            checks = self.flow.review_checks(self.data())
        self.submit(task, None)

    def clip(self, task):
        self.batch.prepare_video_evidence(task, lambda: None)
        video = task['video']
        ev = video['evidence']
        images = [Path(v) for k, v in ev.items() if k.endswith('_image')]
        frames = sum(len(v) for k, v in ev.items() if k.endswith('_frames'))
        if self.extra:
            item = next(v for v in self.video.read()['items'] if v['id'] == video['id'])
            detail = self.mods['video_context'].detail_cached(item, 21, 24)
            path = self.rt / 'video-context' / 'details' / detail['file']
            self.record(detail, dict(observation='Walk to flag'), [path], len(detail['frames']))
            self.meter.counts['extra_requests'] += 1
        result = dict(
            decision=dict(recommendation='keep', event='Generated clip', reason='Visible at 0s',
                          highlight=None, highlight_note='Keep full context for review'),
            selection=dict(retention=dict(mode='whole', reason='Preserve sequence'), picks=[]),
            overview=dict(summary='Synthetic clip', moments=[],
                          sections=[dict(at=0, end=video['duration'], speed='normal', label='Sequence')]))
        self.record(task, result, images, frames, len(video.get('cues', [])))
        self.submit(task, result)

    def reset(self):
        # Enter the real interrupted-clear path in a workspace owned by this fixture.
        self.state.update(clearing=hashlib.sha256(str(self.root).encode()).hexdigest(),
                          status='preparing', fresh_build='fixture', independent_review=True)
        with self.mods['platform_io'].file_lock(self.rt / 'curation.lock'):
            self.cur.fresh_review.begin(self.rt, None, self.state, self.cur.publish)

    def reassess(self):
        # Reopen only the selected group's decisions in a disposable scan.
        data = self.data()
        group = set(data['groups'][0])
        for item in data['items']:
            if item['id'] in group:
                item['recommendation'] = None
        data['analysis_complete'] = False
        self.journal.save(self.flow.STATE, data)

    def local_action(self):
        if self.case == 'browse':
            import app_v2
            if not app_v2.build_workbench_payload():
                raise ValueError('empty workbench')
        if self.case == 'change-pick':
            import app_v2
            data = self.data()
            photo = data['items'][0]
            app_v2.set_selection(photo, not photo['selection'], True)
            self.journal.save(self.flow.STATE, data)
            if not self.data()['items'][0]['user_modified']:
                raise ValueError('pick not saved')
        if self.case == 'export':
            import library_export
            key = self.mods['highlights'].index()['events'][0]['tiles'][0]['pick_key']
            job = library_export.start(dict(tiles=[key], by_event=True))
            while job['active']:
                time.sleep(.02)
                job = library_export.status(job['id'])
            if job['error'] or not job['files']:
                raise ValueError('export failed')
            self.meter.counts['exported'] = job['files']

    def run(self, case, extra=False):
        self.case = case
        self.extra = extra
        self.meter = Meter(case)
        self.assigned = set()
        self.state = dict(run='benchmark1', scope='all', desk='unified', audio=case == 'sound-on',
                          rows={}, counts={}, status='review', started=time.time(), updated=time.time())
        self.ctrl.set_audio(self.rt, self.state['audio'])
        if case == 'reset':
            self.reset()
        if case == 'reassess':
            self.reassess()
        self.scan()
        self.local_action()
        if not self.data()['items']:
            return 'empty'
        if self.threads is not None:
            wanted = set(self.cur.inspect(self.state)['photos'])
            numbers = [r['number'] for r in self.journal.load(self.rt / 'grids' / 'index.json')
                       if r['id'] in wanted]
            self.choices = codex_review.review(self.rt, numbers, self.meter, self.threads)
        while pending := self.cur.inspect(self.state):
            task = self.task(pending)
            key = task['requirement']
            if key == 'photos':
                self.photos(task)
                if case == 'cancel':
                    self.state.update(status='paused')
                    self.journal.save(self.progress, self.state)
                    return self.ctrl.follow(self.rt)['status']
            elif key == 'finish':
                self.finish(task)
            elif key == 'events':
                result = events(task, case in ('sound-on', 'sound-off'))
                hints = sum(len(item.get('sound_sample', {})) for item in task['items'])
                self.meter.counts['event_cues'] += hints
                self.record(task, result, cues=hints)
                self.submit(task, result)
            elif key == 'video':
                self.clip(task)
            elif key == 'live_review':
                result = dict(items=[dict(number=r['number'], cue=r['cues'][0]['id'],
                                         verdict='complete', reason='Audible reaction') for r in task['items']])
                self.record(task, result, [Path(i['still']) for i in task['items']],
                            cues=sum(len(i['cues']) for i in task['items']))
                self.submit(task, result)
            else:
                raise RuntimeError('unexpected task')
        self.cur.inspect(self.state, final=True)
        if not self.ctrl.verified(self.state):
            raise RuntimeError('unverified')
        self.journal.save(self.progress, self.state)
        return 'verified'

    def result(self, scope, targets, before, status):
        data = self.data()
        photos = {Path(p['path']).name: p for p in data['items'] if p['kind'] == 'photo'
                  and type(p.get('recommendation')) is bool and p.get('reason')}
        reviewed = {Path(v['path']).name for v in self.video.read()['items']
                    if v['id'] in self.state.get('reviewed_videos', [])}
        done = (photos.keys() & self.assigned | reviewed) & targets
        quality = dict(kept=sum(photos[k]['recommendation'] for k in done & photos.keys()),
                       groups=len(data.get('scene_coherence', {})),
                       boundaries=len(data.get('scene_separations', {})),
                       events=len(self.mods['event_desk'].local(self.mods['event_desk'].PLAN).get('events', [])),
                       live_suggestions=sum(bool(p.get('live_suggestion')) for p in photos.values()))
        if self.case == 'selection':
            quality.update(exact=sum('exact' in p['similarity'] for p in photos.values()),
                           burst=sum('burst_candidate' in p['similarity'] for p in photos.values()),
                           no_capture=sum(not p.get('captured') for p in photos.values()))
        if self.case in albums.CLIPS or scope['mixed']:
            quality['reviewed_clips'] = len(reviewed)
            quality['live_pairs'] = self.state['counts'].get('live', 0)
        park = [k for k in done if k.startswith('park-')]
        if park:
            quality['rubric_matches'] = sum(
                (photos[k]['recommendation'], photos[k].get('observations', [])) ==
                (DECISIONS[self.reference(k)][0], DECISIONS[self.reference(k)][2]) for k in park)
            quality['rubric_n'] = len(park)
        counters = self.meter.totals()
        return dict(**scope, case=self.case, status=status, gap=self.meter.gap or self.meter.failure,
                    completed=len(done), missing=len(targets - done),
                    reused=len((before.keys() & photos.keys()) - self.assigned),
                    rechecked=len((before.keys() & self.assigned) - targets) +
                              (len(done) if self.case == 'reassess' else 0),
                    work=dict(self.meter.counts), quality=quality, **score(counters, scope))
