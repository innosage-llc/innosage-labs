// A continuous strip of separate camera views. No common lens or sensor alignment
// is assumed. Keep each panel's frame and label visible, even between headings.
const faces = ['Front', 'Right', 'Rear', 'Left']
const delta = (n) => n - 4 * Math.floor((n + 2) / 4)
export function surround(root, stage, clips, change, signal) {
  const order = faces.map((name) => clips.findIndex((c) => c.name === name))
  if (order.includes(-1)) return null
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let active = false,
    position = 0,
    drag,
    frame = 0,
    width = 1
  const note = document.createElement('div')
  note.className = 'rp-directions'
  note.textContent = 'Drag to look around  ·  Four separate lenses'
  root.append(note)
  function draw() {
    if (!active) return
    root.style.setProperty('--strip-width', width + 'px')
    order.forEach((index, i) => {
      const tile = clips[index].tile
      const offset = delta(i - position)
      const side = Math.min(1, Math.abs(offset))
      tile.style.setProperty('--strip-x', offset * width + 'px')
      tile.style.setProperty('--strip-scale', 1 - side * 0.064)
      tile.style.setProperty('--strip-light', 1 - side * 0.28)
      tile.dataset.face = faces[i]
    })
  }
  function stop() {
    cancelAnimationFrame(frame)
    frame = 0
  }
  function slide(goal) {
    stop()
    const start = position,
      distance = delta(goal - start)
    if (reduced.matches || Math.abs(distance) < 0.001) {
      position = delta(goal)
      draw()
      return
    }
    const begin = performance.now()
    const tick = (now) => {
      const x = Math.max(0, Math.min(1, (now - begin) / 320))
      position = delta(start + distance * (1 - (1 - x) ** 3))
      draw()
      if (x < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
  }
  function resize() {
    width = Math.max(
      1,
      Math.min(stage.clientHeight * 1.52, stage.clientWidth * (stage.clientWidth < 700 ? 0.87 : 0.72)),
    )
    draw()
  }
  const observer = new ResizeObserver(resize)
  const on = (name, fn) => stage.addEventListener(name, fn, { signal })
  on('pointerdown', (e) => {
    if (!active || !e.isPrimary || e.button !== 0) return
    stop()
    stage.setPointerCapture(e.pointerId)
    drag = { x: e.clientX, id: e.pointerId, start: position, time: e.timeStamp }
  })
  on('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return
    position = delta(drag.start + (drag.x - e.clientX) / width)
    draw()
  })
  function end(e) {
    if (!drag || drag.id !== e.pointerId) return
    const dx = drag.x - e.clientX
    const fling =
      e.type === 'pointerup' &&
      e.timeStamp - drag.time < 350 &&
      Math.abs(dx) > 24 &&
      Math.abs(dx) < width * 0.5
    const tap = e.type === 'pointerup' && Math.abs(dx) < 6
    let target = Math.round(position)
    if (fling) target = Math.round(drag.start) + Math.sign(dx)
    if (tap)
      target = Math.round(
        position + (e.clientX - stage.getBoundingClientRect().left - stage.clientWidth * 0.5) / width,
      )
    drag = null
    change(order[(target + 4) % 4])
  }
  on('pointerup', end)
  on('lostpointercapture', end)
  function show(open, index) {
    active = open
    root.classList.toggle('rp-surround', open)
    stop()
    drag = null
    if (open) {
      position = order.indexOf(index)
      observer.observe(stage)
      resize()
    } else observer.disconnect()
  }
  signal.addEventListener(
    'abort',
    () => {
      show(false)
      note.remove()
      root.style.removeProperty('--strip-width')
    },
    { once: true },
  )
  return {
    show,
    select: (index) => slide(order.indexOf(index)),
    get active() {
      return active
    },
  }
}
