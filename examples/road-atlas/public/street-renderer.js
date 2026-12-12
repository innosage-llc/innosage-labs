// An invented set, in local metres. Only the lighting and weather interpret a
// report. Both dates always use identical projections, camera paths and traffic.
import { buildDistrict } from './district.js'
import { buildTransit } from './transit.js'

const common = `
precision highp float;
uniform vec3 eye, right, front, up, haze, zenith;
uniform vec2 lens, size;
uniform float night, dusk, wet, mist, clock, snow, mirror, strength;
uniform vec3 model;
vec3 sunDir() { return normalize(vec3(.061,1.,.153+.18*night)); }
float hash(vec2 p){
  vec3 q=fract(p.xyx*vec3(.1031,.103,.0973));
  q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);
}
float noise(vec2 p){
  vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
             mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);
}
vec4 project(vec3 pos) {
  vec3 p=vec3(pos.xy*model.z+model.xy,pos.z*mirror)-eye;
  float d=dot(p,front);
  return vec4(vec2(dot(p,right),dot(p,up))/lens,d*1.0005-.16,d);
}
`
const quad = 'attribute vec2 a; void main(){gl_Position=vec4(a,0.,1.);}'
const sky =
  common +
  `
void main(){
  vec2 uv=(gl_FragCoord.xy/size*2.-1.)*lens;
  vec3 d=normalize(front+right*uv.x+up*uv.y);
  d.z*=mirror;
  float alt=max(d.z,0.);
  float r=distance(d,sunDir());
  vec3 c=mix(haze,zenith,pow(smoothstep(0.,.64,alt),.49));
  vec2 p=d.xy/(.08+alt)*vec2(.84,2.6)+vec2(.014*clock,0.);
  float clouds=.6*noise(p)+.25*noise(p*2.8)+.15*noise(p*6.);
  c=mix(c,mix(vec3(1.,.87,.77),haze,.57+night*.38),
      smoothstep(.5,.75,clouds)*smoothstep(.02,.24,alt)*.68);
  c+=vec3(.44,.23,.08)*exp(-6.*r)*(1.-night);
  float radius=mix(.053,.026,night);
  c=mix(c,vec3(1.,.98,.82), (1.-smoothstep(radius,radius+.002,r))*(1.-wet*.69));
  c+=vec3(.09,.08,.06)*exp(-19.*r);
  gl_FragColor=vec4(c,1.);
}`
const vertex =
  common +
  `
attribute vec3 xyz, rgb;
attribute vec2 material;
varying vec3 world, color;
varying vec2 flags;
void main(){
  world=vec3(xyz.xy*model.z+model.xy,xyz.z);
  color=rgb;flags=material;
  gl_Position=project(xyz);
}`
const surface =
  common +
  `
uniform sampler2D image;
varying vec3 world,color;
varying vec2 flags;
void main(){
  if (mirror<0. && world.z<.05) discard;
  vec3 ray=world-eye;
  float dist=length(ray);
  vec3 dir=ray/max(dist,.001);
  float glow=flags.x;
  vec3 col=color*mix(vec3(.96,.98,1.),vec3(.19,.25,.46),night);
  col*=mix(vec3(1.),vec3(.94,.71,.82),dusk);
  col+=vec3(.018,.022,.047);
  float shine=pow(max(0.,dot(dir,sunDir())),55.);
  col+=vec3(.25,.122,.07)*shine*dusk;
  col=mix(col,color*(1.02+night*.24+dusk*.11),glow);
  col+=glow*glow*vec3(.09,.06,.04)*(dusk+night)*strength;
  if(flags.y>.5) {
    vec2 p=world.xy;
    float textureGrain=hash(floor(p*113.));
    float ripple=noise(p*vec2(4.,14.)+clock*.11);
    col+=.042*(textureGrain-.5)+.025*(noise(p*1.3)-.5);
    float stripe=exp(-abs(p.x-1.)*.38);
    col+=vec3(.49,.264,.115)*stripe*dusk*max(dir.y,0.)*(.53+.47*ripple);
    col=mix(col,vec3(.71,.80,.88),snow*(.27+noise(p*1.6)*.48));
    if (wet>.01 && mirror>0.) {
      vec2 uv=gl_FragCoord.xy/size+vec2((textureGrain-.5)*.009,(ripple-.5)*.046);
      vec3 refl=texture2D(image,uv).rgb*.5;
      refl+=(texture2D(image,uv+vec2(0.,.008)).rgb+texture2D(image,uv-vec2(0.,.008)).rgb)*.25;
      float fresnel=.34+.42*pow(1.-abs(dir.z),2.);
      col=mix(col,refl,wet*fresnel*(.6+.4*noise(p*vec2(.9,4.))));
    }
  }
  float fog=1.-exp(-pow(dist*(.0085+mist*.038),1.55));
  col=mix(col,haze,fog*(1.-glow*.14));
  gl_FragColor=vec4(col,1.);
}`
const lamps =
  common +
  `
attribute vec3 xyz,rgb;
attribute float radius;
varying vec3 color;
void main(){
  vec4 p=project(xyz);
  gl_Position=p;
  gl_Position.z-=.035;
  gl_PointSize=clamp(radius*size.y/(max(.2,p.w)*lens.y),1.,170.);
  color=rgb*min(1.,16./max(1.,p.w))*(.18+.4*dusk+.81*night)*strength;
}`
const halo = `precision mediump float;
varying vec3 color;
void main(){ vec2 p=gl_PointCoord*2.-1.; float r=dot(p,p);
 gl_FragColor=vec4(color*(.48*exp(-33.*r)+.15*exp(-5.4*r)),1.); }`
const weather =
  common +
  `
void main(){
  vec2 uv=gl_FragCoord.xy/size;
  vec2 p=gl_FragCoord.xy/size.y;
  float drops=0.;
  for(int i=0;i<3;i++) {
    float k=float(i)+1.;
    vec2 cell=vec2(p.x+p.y*.145,p.y+clock*(.61+k*.42))*vec2(120.,9.)/k;
    cell.y+=hash(vec2(floor(cell.x),k))*8.;
    vec2 f=fract(cell)-.5;
    drops+=step(.74,hash(floor(cell)))*(1.-smoothstep(.01,.07,abs(f.x)))*(1.-smoothstep(0.,.25,abs(f.y)));
  }
  vec2 s=(p+vec2(sin(clock*.54)*.062,clock*.09))*23.;
  float flakes=(1.-smoothstep(.01,.091,length(fract(s)-.5)))*step(.62,hash(floor(s)));
  float grain=(hash(gl_FragCoord.xy)-.5)*.03;
  float shade=smoothstep(.2,.79,length(uv-.5))*.34;
  float spec=wet*drops*.34+snow*flakes*.85;
  gl_FragColor=vec4(vec3(.84,.93,1.)*spec+grain,shade+spec*.65);
}`

export function renderer(canvas, place) {
  const gl = canvas.getContext('webgl', {
    alpha: false,
    antialias: true,
    powerPreference: 'high-performance',
  })
  if (!gl) return null
  function program(v, f) {
    const p = gl.createProgram()
    for (const [type, source] of [
      [gl.VERTEX_SHADER, v],
      [gl.FRAGMENT_SHADER, f],
    ]) {
      const sh = gl.createShader(type)
      gl.shaderSource(sh, source)
      gl.compileShader(sh)
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(sh))
      gl.attachShader(p, sh)
      gl.deleteShader(sh)
    }
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p))
    const u = {}
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
      const name = gl.getActiveUniform(p, i).name
      u[name] = gl.getUniformLocation(p, name)
    }
    const a = {}
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); i++) {
      const name = gl.getActiveAttrib(p, i).name
      a[name] = gl.getAttribLocation(p, name)
    }
    return { p, u, a }
  }
  const backdrop = program(quad, sky),
    mesh = program(vertex, surface),
    points = program(lamps, halo),
    finish = program(quad, weather)
  function buffer(values) {
    const b = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, b)
    gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW)
    return b
  }
  const plane = buffer(new Float32Array([-1, -1, 3, -1, -1, 3]))
  const objects = [buildDistrict(place), ...buildTransit()].map(({ vertices, lights }) => ({
    vertices: buffer(vertices),
    lights: buffer(lights),
    count: vertices.length / 8,
    halos: lights.length / 7,
  }))
  const reflection = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, reflection)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  for (const dir of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
    gl.texParameteri(gl.TEXTURE_2D, dir, gl.CLAMP_TO_EDGE)
  const target = gl.createFramebuffer(),
    depth = gl.createRenderbuffer()
  let tw = 0,
    th = 0
  function resize(w, h) {
    if (w === tw && h === th) return
    tw = w
    th = h
    gl.bindTexture(gl.TEXTURE_2D, reflection)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, target)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, reflection, 0)
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth)
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }
  function attrib(loc, components, stride = 0, start = 0) {
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, components, gl.FLOAT, false, 4 * stride, 4 * start)
  }
  function render({ eye, yaw, pitch, t, visit, clip = [0, 1] }) {
    const { sin, cos } = Math
    const w = canvas.width,
      h = canvas.height
    const night = +(visit.light === 'night'),
      dusk = +(visit.light === 'dusk')
    const wet = +(visit.weather === 'rain'),
      snow = +(visit.weather === 'snow')
    const mist = visit.weather === 'fog' ? 1 : wet ? 0.22 : snow ? 0.43 : 0
    const right = [cos(yaw), -sin(yaw), 0],
      front = [sin(yaw) * cos(pitch), cos(yaw) * cos(pitch), sin(pitch)]
    const up = [-sin(yaw) * sin(pitch), -cos(yaw) * sin(pitch), cos(pitch)]
    const haze = night ? [0.24, 0.22, 0.41] : dusk ? [1, 0.647, 0.424] : [0.84, 0.91, 0.94]
    const zenith = night ? [0.022, 0.041, 0.137] : dusk ? [0.27, 0.31, 0.57] : [0.1, 0.47, 0.76]
    const strength = 0.78 + visit.profile.reduce((n, x) => n + x, 0) / 1000
    const lens = Math.max(0.58, Math.min(0.96, (0.78 * h) / w))
    const transforms = [
      [0, 0, 1],
      [(((t + 8.4) % 12) - 6) * 6.5, 2, 1],
      [-(((t + 3.8) % 8) - 4) * 9, -2, -1],
    ]
    resize(Math.ceil(w / 3), Math.ceil(h / 3))
    function pass(mirror) {
      const width = mirror ? tw : w,
        height = mirror ? th : h
      gl.bindFramebuffer(gl.FRAMEBUFFER, mirror ? target : null)
      gl.bindTexture(gl.TEXTURE_2D, mirror ? null : reflection)
      gl.viewport(0, 0, width, height)
      if (mirror) gl.disable(gl.SCISSOR_TEST)
      else {
        gl.enable(gl.SCISSOR_TEST)
        const left = Math.round(clip[0] * w)
        gl.scissor(left, 0, Math.round(clip[1] * w) - left, h)
      }
      gl.depthMask(true)
      gl.clear(gl.DEPTH_BUFFER_BIT)
      function use({ p, u }) {
        gl.useProgram(p)
        for (const [name, value] of Object.entries({ eye, right, front, up, zenith, haze }))
          if (u[name]) gl.uniform3fv(u[name], value)
        for (const [name, value] of Object.entries({
          night,
          dusk,
          mist,
          wet,
          snow,
          strength,
          clock: t,
          mirror: mirror ? -1 : 1,
        }))
          if (u[name]) gl.uniform1f(u[name], value)
        if (u.size) gl.uniform2f(u.size, width, height)
        if (u.lens) gl.uniform2f(u.lens, (lens * w) / h, lens)
      }
      function fullScreen(shader) {
        gl.disable(gl.DEPTH_TEST)
        use(shader)
        gl.bindBuffer(gl.ARRAY_BUFFER, plane)
        attrib(shader.a.a, 2)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
      gl.disable(gl.BLEND)
      fullScreen(backdrop)
      gl.enable(gl.DEPTH_TEST)
      use(mesh)
      for (const [i, o] of objects.entries()) {
        gl.bindBuffer(gl.ARRAY_BUFFER, o.vertices)
        attrib(mesh.a.xyz, 3, 8)
        attrib(mesh.a.rgb, 3, 8, 3)
        attrib(mesh.a.material, 2, 8, 6)
        gl.uniform3fv(mesh.u.model, transforms[i])
        gl.drawArrays(gl.TRIANGLES, 0, o.count)
      }
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE)
      gl.depthMask(false)
      use(points)
      for (const [i, o] of objects.entries()) {
        gl.bindBuffer(gl.ARRAY_BUFFER, o.lights)
        attrib(points.a.xyz, 3, 7)
        attrib(points.a.rgb, 3, 7, 3)
        attrib(points.a.radius, 1, 7, 6)
        gl.uniform3fv(points.u.model, transforms[i])
        gl.drawArrays(gl.POINTS, 0, o.halos)
      }
      if (!mirror) {
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
        fullScreen(finish)
      }
      gl.disable(gl.BLEND)
      gl.disable(gl.SCISSOR_TEST)
    }
    if (wet) pass(true)
    pass(false)
  }
  function destroy() {
    for (const o of objects) {
      gl.deleteBuffer(o.vertices)
      gl.deleteBuffer(o.lights)
    }
    for (const shader of [backdrop, mesh, points, finish]) gl.deleteProgram(shader.p)
    gl.deleteBuffer(plane)
    gl.deleteFramebuffer(target)
    gl.deleteRenderbuffer(depth)
    gl.deleteTexture(reflection)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
  return { render, destroy }
}
