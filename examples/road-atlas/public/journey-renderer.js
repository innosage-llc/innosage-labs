// Local metres, Z up. In perspective the camera sits ahead of the vehicle and looks back.
const vertex = `
attribute vec3 position;
attribute vec4 color;
uniform vec3 eye, right, up, forward;
uniform vec4 lens;
uniform vec4 optics;
uniform vec2 shift;
uniform float halo;
varying vec4 tint;
void main(){
  vec3 d=position-eye;
  float z=dot(d,forward);
  float w=mix(z,1.,lens.w);
  vec2 xy=vec2(dot(d,right),dot(d,up));
  if(optics.w>0.) {
    vec2 ray=xy/max(z,.01);
    float r2=dot(ray,ray);
    float a=1.+r2*(optics.x+r2*optics.y);
    // A radial polynomial may fold at the edge. Only use its monotone branch.
    if(r2>7. || 1.+r2*(3.*optics.x+5.*r2*optics.y)<=0.) z=-1.;
    xy*=a;
  }
  gl_Position=vec4(xy*lens.xy+w*shift,0.,w);
  float size=clamp(lens.z/max(z,.1),1.3,8.);
  gl_PointSize=mix(size,1.8,lens.w)*mix(1.,3.45,halo);
  float l=dot(color.rgb,vec3(.30,.58,.12));
  vec3 c=max(vec3(0.),mix(vec3(l),color.rgb,1.72));
  c=mix(vec3(.105,.235,.39),c*vec3(1.47,1.36,1.29),smoothstep(.05,.62,l))+.1*c;
  float fade=mix(smoothstep(.7,4.,z)*(1.-smoothstep(110.,175.,z)),1.,lens.w);
  if (z<=.7 || fade==0.) gl_Position=vec4(2.,2.,2.,1.);
  tint=vec4(c,fade*color.a*mix(1.,.009,halo));
}`
const fragment = `
precision mediump float;
varying vec4 tint;
void main(){
  vec2 p=gl_PointCoord*2.-1.;
  float a=1.-smoothstep(.08,1.,dot(p,p));
  gl_FragColor=vec4(tint.rgb,tint.a*a*.72);
}`
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const loc = (p) => [p.x, p.y, p.z]
export function camera(route) {
  const lo = [Infinity, Infinity, Infinity],
    hi = lo.map((x) => -x)
  for (const p of route)
    loc(p).forEach((x, i) => {
      lo[i] = Math.min(lo[i], x)
      hi[i] = Math.max(hi[i], x)
    })
  const center = lo.map((x, i) => (x + hi[i]) / 2)
  return function view(p, W, H, { yaw, elevation, radius, overview, shot }) {
    const cinema = !overview && shot
    const theta = cinema ? yaw : yaw + (p.heading * Math.PI) / 180
    const wide = hi[0] - lo[0] > hi[1] - lo[1]
    const turn = overview ? (wide === W >= H ? 0 : Math.PI / 2) : theta
    const v = overview ? Math.PI / 2 : elevation
    let right = [-Math.cos(turn), -Math.sin(turn), 0]
    const forward = [Math.sin(turn) * Math.cos(v), -Math.cos(turn) * Math.cos(v), -Math.sin(v)]
    let up = [Math.sin(turn) * Math.sin(v), -Math.cos(turn) * Math.sin(v), Math.cos(v)]
    if (cinema) {
      // Preserve any residual roll in the film while orbiting about the new pivot.
      const roll = Math.atan2(shot.right[2], shot.up[2])
      const level = right
      right = level.map((x, i) => x * Math.cos(roll) + up[i] * Math.sin(roll))
      up = up.map((x, i) => x * Math.cos(roll) - level[i] * Math.sin(roll))
    }
    const focus = overview
      ? center
      : cinema
        ? shot.eye.map((x, i) => x + shot.forward[i] * shot.radius)
        : [p.x + Math.sin(theta - yaw) * 4, p.y - Math.cos(theta - yaw) * 4, p.z + 1.4]
    const eye = sub(
      focus,
      forward.map((x) => x * (overview ? hi[2] - lo[2] + 200 : radius)),
    )
    const fx = cinema ? shot.f * Math.min(Math.max(W, H * 0.86), (H * 16) / 9) : Math.min(H * 0.91, W * 1.02)
    const cy = cinema ? shot.cy : 0.5
    const extent = (axis) => Math.abs(axis[0]) * (hi[0] - lo[0]) + Math.abs(axis[1]) * (hi[1] - lo[1])
    const f = overview
      ? Math.min(
          (W * 0.83) / Math.max(5, extent(right)),
          (H * (W < H ? 0.68 : 0.66)) / Math.max(5, extent(up)),
        )
      : fx
    return {
      eye,
      forward,
      right,
      up,
      overview,
      f,
      dy: 1 - 2 * cy,
      project(point) {
        const d = sub(loc(point), eye),
          z = dot(d, forward)
        if (!overview && (z <= 1 || z > 145)) return null
        const s = overview ? f : f / z
        return [W * 0.5 + dot(d, right) * s, H * cy - dot(d, up) * s]
      },
    }
  }
}

const cross = ([x, y, z], [i, j, k]) => [y * k - z * j, z * i - x * k, x * j - y * i]
const normalize = (a) => a.map((x) => x / Math.hypot(...a))

// Same centre crop and vertical position as the rear video in journey.css.
// Stored axes follow the optic's local right and forward vectors. Image Y points down.
export function trackedCamera(p, lens, w, h) {
  const forward = normalize([p.fx, p.fy, p.fz])
  const up = normalize(cross([p.rx, p.ry, p.rz], forward))
  const right = cross(forward, up)
  const width = Math.max(w, h * lens.aspect),
    height = width / lens.aspect
  const dx = (2 * (lens.cx - 0.5) * width) / w
  const dy = 1 - (2 * (lens.cy * height - (height - h) * 0.18)) / h
  return { eye: loc(p), forward, right, up, overview: false, f: width * lens.f, lens, dx, dy }
}

// Interpolate the eye, component axes and lens together. At zero, points
// coincide with the rear image. At one, normal orbit controls take over.
export function liftCamera(start, end, t, w, h) {
  const mix = (x, y) => x + (y - x) * t
  const vector = (a, b) => a.map((x, i) => mix(x, b[i]))
  const facing = vector(start.forward, end.forward)
  const forward = Math.hypot(...facing) > 0.001 ? normalize(facing) : end.forward
  const vertical = cross(vector(start.right, end.right), forward)
  const up = Math.hypot(...vertical) > 0.001 ? normalize(vertical) : end.up
  const right = cross(forward, up)
  const eye = vector(start.eye, end.eye)
  const f = mix(start.f, end.f),
    dx = start.dx * (1 - t),
    dy = start.dy * (1 - t)
  const lens = { k1: start.lens.k1 * (1 - t), k2: start.lens.k2 * (1 - t) }
  return {
    eye,
    forward,
    up,
    right,
    f,
    dx,
    dy,
    lens,
    lift: t,
    overview: false,
    project(p) {
      const d = sub(loc(p), eye),
        z = dot(d, forward)
      if (z <= 1 || z > 155) return null
      const x = dot(d, right) / z,
        y = dot(d, up) / z
      const r2 = x * x + y * y
      const dist = 1 + r2 * (lens.k1 + lens.k2 * r2)
      if (r2 > 7 || 1 + r2 * (3 * lens.k1 + 5 * r2 * lens.k2) <= 0) return null
      return [((1 + dx) * w) / 2 + f * dist * x, ((1 - dy) * h) / 2 - f * dist * y]
    },
  }
}

// Keep nearby samples together so a street view can skip most of a long drive.
// Word copies preserve all four color bytes, even bit patterns encoding a NaN.
function partition(points) {
  const count = points.byteLength / 16
  const nativeLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1
  if (!nativeLE) throw new Error('Unsupported byte order')
  const data = new Float32Array(points.buffer, points.byteOffset, 4 * count)
  const index = new Uint32Array(count),
    groups = new Map()
  for (let i = 0; i < count; i++) {
    const x = Math.floor(data[4 * i] / 40),
      y = Math.floor(data[4 * i + 1] / 40)
    const key = (x + 25000) * 50001 + (y + 25000)
    let g = groups.get(key)
    if (!g) {
      // An unusually sparse, very large collection should use a single draw.
      if (groups.size >= 4096)
        return { ordered: points, tiles: [{ x: 0, y: 0, first: 0, n: count, all: true }] }
      g = { id: groups.size, x: x * 40 + 20, y: y * 40 + 20, n: 0 }
      groups.set(key, g)
    }
    g.n++
    index[i] = g.id
  }
  const tiles = [...groups.values()]
  let offset = 0
  for (const g of tiles) {
    g.first = offset
    g.cursor = offset
    offset += g.n
  }
  const ordered = new Uint32Array(count * 4)
  const words = new Uint32Array(points.buffer, points.byteOffset, count * 4)
  for (let i = 0; i < count; i++) {
    const j = tiles[index[i]].cursor++ * 4
    ordered[j] = words[4 * i]
    ordered[j + 1] = words[4 * i + 1]
    ordered[j + 2] = words[4 * i + 2]
    ordered[j + 3] = words[4 * i + 3]
  }
  return { ordered, tiles }
}

export function pointRenderer(canvas, points) {
  if (!points.length) return null
  const gl = canvas.getContext('webgl', {
    alpha: true,
    antialias: false,
    depth: false,
    powerPreference: 'high-performance',
  })
  if (!gl) return null
  const program = gl.createProgram(),
    buffer = gl.createBuffer()
  function dispose() {
    gl.deleteBuffer(buffer)
    gl.deleteProgram(program)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
  try {
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ]) {
      const shader = gl.createShader(type)
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
      gl.deleteShader(shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Point rendering unavailable')
    const { ordered, tiles } = partition(points)
    gl.useProgram(program)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, ordered, gl.STATIC_DRAW)
    if (gl.getError() !== gl.NO_ERROR) throw new Error('Insufficient graphics memory')
    const pos = gl.getAttribLocation(program, 'position'),
      color = gl.getAttribLocation(program, 'color')
    gl.enableVertexAttribArray(pos)
    gl.enableVertexAttribArray(color)
    gl.enable(gl.BLEND)
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    const names = ['eye', 'right', 'up', 'forward', 'lens', 'optics', 'shift', 'halo'].map((k) =>
      gl.getUniformLocation(program, k),
    )
    return {
      dispose,
      draw(view, detail = 1) {
        const { eye, right, up, forward, overview, f } = view
        const { width: w, height: h } = canvas
        gl.viewport(0, 0, w, h)
        gl.clear(gl.COLOR_BUFFER_BIT)
        const stride = overview ? Math.max(1, Math.ceil(points.length / 16 / 340000)) : detail
        gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 16 * stride, 0)
        gl.vertexAttribPointer(color, 4, gl.UNSIGNED_BYTE, true, 16 * stride, 12)
        gl.uniform3fv(names[0], eye)
        gl.uniform3fv(names[1], right)
        gl.uniform3fv(names[2], up)
        gl.uniform3fv(names[3], forward)
        gl.uniform4f(
          names[4],
          (2 * f) / w,
          (2 * f) / h,
          (view.lens ? 0.073 + (view.lift || 0) * 0.038 : 0.111) * f * Math.sqrt(stride),
          overview ? 1 : 0,
        )
        gl.uniform4f(names[5], view.lens?.k1 ?? 0, view.lens?.k2 ?? 0, 0, view.lens ? 1 : 0)
        gl.uniform2f(names[6], view.dx ?? 0, view.dy ?? 0)
        for (let pass = 0; pass < (overview || detail > 1 ? 1 : 2); pass++) {
          gl.uniform1f(names[7], pass)
          gl.blendFuncSeparate(
            gl.SRC_ALPHA,
            pass ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA,
            gl.ONE,
            gl.ONE_MINUS_SRC_ALPHA,
          )
          for (const g of tiles) {
            if (!overview && !g.all) {
              const x = g.x - eye[0],
                y = g.y - eye[1]
              if (x * x + y * y > 225 * 225 || x * forward[0] + y * forward[1] < -60) continue
            }
            const first = Math.ceil(g.first / stride)
            const n = Math.ceil((g.first + g.n) / stride) - first
            if (n) gl.drawArrays(gl.POINTS, first, n)
          }
        }
      },
    }
  } catch {
    dispose()
    return null
  }
}
