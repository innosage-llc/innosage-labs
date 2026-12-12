import test from 'node:test'
import assert from 'node:assert/strict'
import { demo, metrics, places, missingViews } from '../public/visits.js'

function visit(id, alias, day, condition = 'visible', place = 'one') {
  return {
    id,
    alias,
    day: '2025-04-' + String(day).padStart(2, '0'),
    condition,
    feature: 'crosswalk',
    place: { id: place, title: 'Fictional', lat: 10, lon: 10 },
  }
}

test('unplaced records never become pins and nearby locations stay distinct', () => {
  const rows = [
    visit('a', 'Ada', 2),
    visit('b', 'Ada', 3, 'visible', 'two'),
    { ...visit('c', 'Ada', 3), place: null },
  ]
  assert.deepEqual(
    places(rows).map((p) => p.id),
    ['one', 'two'],
  )
  assert.equal(places(rows)[0].count, 1)
  assert.equal(places([]).length, 0)
  assert.equal(places(demo).length, 8)
})

test('count another person once, preserve uncertainty and distinguish same-day disagreement', () => {
  const rows = [visit('a', 'A', 2), visit('b', 'A', 3, 'obscured'), visit('c', 'B', 3, 'uncertain')]
  const [p] = places(rows)
  assert.equal(p.people, 2)
  assert.equal(p.count, 3)
  assert.equal(p.conflict, false)
  assert.equal(p.distinct, 2)
  assert.equal(places([...rows, visit('d', 'C', 3)])[0].conflict, true)
})

test('field metrics use the earliest independent crossing revisit and recompute on removal', () => {
  const rows = [
    visit('a', 'A', 2),
    visit('b', 'A', 3),
    visit('c', 'B', 8),
    visit('d', 'C', 10),
    visit('e', 'C', 4, 'obscured', 'two'),
    visit('f', 'A', 4, 'visible', 'two'),
  ]
  assert.deepEqual(metrics(rows), { revisited: 2, medianDays: 3, conflicts: 1, returning: 2 })
  assert.deepEqual(metrics(rows.slice(0, 2)), { revisited: 0, medianDays: null, conflicts: 0, returning: 1 })
  assert.equal(metrics(rows.map((v) => ({ ...v, feature: 'lane' }))).revisited, 0)
})

test('a contributor can find a useful second pass without counting their own camera as another person', () => {
  const a = visit('first', 'Ada', 1)
  const b = { ...visit('other', 'Iris', 1, 'obscured'), light: 'night', weather: 'rain' }
  const requests = (rows, who) => missingViews(places(rows)[0], who)
  assert.deepEqual(requests([a], 'Ada'), ['night', 'rain'])
  assert.deepEqual(requests([a], 'Kai'), ['second', 'night', 'rain'])
  assert.deepEqual(requests([a, { ...a, id: 'again' }], 'Kai'), ['second', 'night', 'rain'])
  assert.deepEqual(requests([a, b], 'Kai'), ['conflict'])
  assert.deepEqual(requests([a, { ...b, condition: 'visible' }], 'Kai'), [])
  assert.deepEqual(requests([a], 'Kai'), ['second', 'night', 'rain'])
})
