import * as T from 'three';
import { city, sampleCity } from './city.js';
import { clamp, mix, sample, unpack } from './model.js';

const vec = (...v) => new T.Vector3(...v);
function streetPose(camera, y, direction) {
  const yaw = (direction * Math.PI) / 2;
  camera.up.set(0, 0, 1);
  camera.position.set(0, y, 1.6);
  camera.lookAt(Math.sin(yaw), y + Math.cos(yaw), 1.628);
}
function makeRenderer(canvas) {
  const context = canvas.getContext('webgl2', {
    antialias: true,
    alpha: false,
    preserveDrawingBuffer: true,
  });
  if (!context) return null;
  const gl = new T.WebGLRenderer({ canvas, context, antialias: true });
  gl.setPixelRatio(Math.min(devicePixelRatio, 1.7));
  return gl;
}

export function boulevard(canvas) {
  const renderer = makeRenderer(canvas);
  if (!renderer) return null;
  const { scene, update } = city(),
    camera = new T.PerspectiveCamera(60, 1, 0.12, 850);
  let w, h;
  function size(width, height) {
    w = width;
    h = height;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  function render(t, y, angle, grid) {
    update(t, y);
    if (grid) {
      renderer.setScissorTest(true);
      for (let n = 0; n < 4; n++) {
        const rect = [((n % 2) * w) / 2, n < 2 ? h / 2 : 0, w / 2, h / 2];
        renderer.setViewport(...rect);
        renderer.setScissor(...rect);
        streetPose(camera, y, n);
        renderer.render(scene, camera);
      }
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, w, h);
    } else {
      streetPose(camera, y, angle);
      renderer.render(scene, camera);
    }
  }
  return { render, size, points: () => sampleCity(scene) };
}

// Render the original pixels onto independent windows. Keep file:// video on
// a 2D surface so the GPU never needs cross-origin access to a local movie.
export function windows(canvas, video) {
  const ctx = canvas.getContext('2d', { alpha: false });
  let w, h;
  function size(width, height) {
    const density = Math.min(devicePixelRatio, 1.5);
    w = canvas.width = Math.round(width * density);
    h = canvas.height = Math.round(height * density);
  }
  function render(t, y, angle, grid) {
    if (video.readyState < 2) return;
    const vw = video.videoWidth * 0.5,
      vh = video.videoHeight * 0.5;
    ctx.fillStyle = '#080910';
    ctx.fillRect(0, 0, w, h);
    if (grid) {
      const size = Math.min(w / vw, h / vh) / 2,
        x = w * 0.5 - vw * size,
        y = h * 0.5 - vh * size;
      ctx.drawImage(video, x, y, 2 * vw * size, 2 * vh * size);
      return;
    }
    // The same crop and principal point are used in the radial shader below.
    const scale = Math.max(w / 1280, h / 685),
      fw = 1280 * scale,
      fh = 1000 * scale;
    const origin = h * 0.625 - fh * 0.5;
    for (let k = Math.floor(angle) - 1; k <= Math.ceil(angle) + 1; k++) {
      const d = k - angle,
        idx = ((k % 4) + 4) % 4;
      const x = w * 0.5 + d * fw - fw * 0.5;
      if (x >= w || x + fw <= 0) continue;
      ctx.drawImage(video, vw * (idx % 2), vh * (idx >> 1), vw, vh, x, origin, fw + 1, fh);
      const g = ctx.createLinearGradient(x, 0, x + fw, 0);
      g.addColorStop(0, '#060913aa');
      g.addColorStop(0.065, '#06091300');
      g.addColorStop(0.935, '#06091300');
      g.addColorStop(1, '#060913aa');
      ctx.fillStyle = g;
      ctx.fillRect(x, 0, fw, h);
      ctx.fillStyle = '#090b13';
      ctx.fillRect(x, 0, 3, h);
    }
  }
  return { render, size };
}

const vertex = `
attribute vec3 tint;
uniform vec4 lens;
uniform vec2 crop;
uniform float factor;
uniform float phase;
uniform float time;
uniform float flight;
uniform float demo;
varying vec3 hue;
varying float alpha;
void main(){
  vec3 p=position;
  float seed=fract(dot(p,vec3(2.413,13.17,62.115)));
  float spark=pow(seed,28.);
  float life=.6+.4*sin(1.42*time+seed*32.);
  float swirl=phase*spark;
  p+=swirl*vec3(4.*sin(time+seed*8.),3.*cos(.61*time+seed*4.),7.+life*6.);
  vec4 eye=modelViewMatrix*vec4(p,1.);
  vec4 projected=projectionMatrix*eye;
  float z=-eye.z;
  vec2 uv=eye.xy/max(z,.001);
  float r=dot(uv,uv);
  if(flight<1. && demo<.5) {
    float radial=1.+r*(lens.y+lens.z*r);
    vec2 xy=uv*radial*lens.x*crop+vec2(0.,-.25);
    projected.xy=mix(xy*projected.w,projected.xy,flight);
    if(r>3.55 && flight<.03)projected.w=-1.;
  }
  gl_Position=projected;
  float lum=dot(tint,vec3(.25,.56,.19));
  float hot=smoothstep(.58,.97,lum);
  float size=mix(2.3,1.25,flight)+min(3.,25./max(z,1.))+.75*hot;
  gl_PointSize=clamp(factor*(size+spark*life*2.)*(.80+.38*seed+demo*.36),1.,10.);
  vec3 dusk=mix(vec3(.24,.45,.64),vec3(1.,.61,.31),smoothstep(.18,.75,lum));
  hue=mix(tint*1.14,dusk,.24+.27*flight)+vec3(.17,.09,.035)*hot;
  hue+=spark*life*vec3(.41,.26,.15);
  alpha=clamp(.70+hot*.24+.12*life,.0,1.);
  if(r>3.55 && demo<.5)alpha*=smoothstep(.03,.6,flight);
}`;
const fragment = `
varying vec3 hue;
varying float alpha;
void main(){
  float d=length(gl_PointCoord-.5);
  if(d>.5) discard;
  gl_FragColor=vec4(hue,alpha*(1.-smoothstep(.18,.5,d)));
}`;

export function particles(canvas, sets, trace, synthetic) {
  const renderer = makeRenderer(canvas);
  if (!renderer) return null;
  renderer.setClearColor(0x050912);
  const camera = new T.PerspectiveCamera(60, 1, 0.08, 1100),
    group = new T.Scene();
  const uniforms = {
    lens: { value: new T.Vector4() },
    crop: { value: new T.Vector2() },
    time: { value: 0 },
    phase: { value: 0 },
    flight: { value: 0 },
    factor: { value: 1 },
    demo: { value: Number(synthetic) },
  };
  const material = new T.ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    uniforms,
    transparent: true,
    depthWrite: true,
  });
  const scenes = sets.map((set, i) => {
    const data = synthetic ? set : unpack(set.points);
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.BufferAttribute(data.xyz, 3));
    geometry.setAttribute('tint', new T.BufferAttribute(data.rgb, 3, true));
    const obj = new T.Points(geometry, material);
    obj.frustumCulled = false;
    group.add(obj);
    const path = synthetic
      ? trace.filter((_, index) => index % 6 === 0).map((row) => vec(0, row[2], 1.6))
      : set.poses.map((p) => vec(...p.slice(1, 4)));
    const track = new T.Mesh(
      new T.TubeGeometry(new T.CatmullRomCurve3(path), 180, 0.071, 5, false),
      new T.MeshBasicMaterial({ color: 0xff9d53, transparent: true }),
    );
    group.add(track);
    const focus = synthetic ? vec(0, 104, 6) : vec(-2, (path[0].y + path.at(-1).y) / 2, 2.4);
    return { obj, track, focus, count: data.xyz.length / 3, i };
  });
  const marker = new T.Mesh(
    new T.SphereGeometry(0.5, 14, 10),
    new T.MeshBasicMaterial({ color: 0xffdf92 }),
  );
  group.add(marker);
  function size(w, h) {
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const s = Math.max(w / 1280, h / 685);
    uniforms.crop.value.set((2 * s) / w, (2 * s) / h);
    uniforms.factor.value = Math.min(1.8, renderer.getPixelRatio()) * clamp(h / 825, 0.8, 1.35);
    const limit = w < 700 ? 235000 : 820000;
    for (const scene of scenes) scene.obj.geometry.setDrawRange(0, Math.min(limit, scene.count));
  }
  const other = new T.PerspectiveCamera();
  other.up.set(0, 0, 1);
  function render({ shot, source, azimuth, elevation, orbit, lift }, time, still, zoom = 1) {
    const i = synthetic ? 0 : shot;
    for (const s of scenes) {
      s.obj.visible = s.i === i;
      s.track.visible = s.i === i && orbit > 0.18;
      s.track.material.opacity = clamp((orbit - 0.18) * 2);
    }
    const s = scenes[i];
    const set = sets[i];
    if (synthetic) {
      streetPose(camera, sample(trace, source)[2], 2);
      s.focus.y = sample(trace, source)[2] - 12;
    } else {
      const row = sample(set.poses, source);
      camera.position.fromArray(row, 1);
      camera.quaternion
        .setFromRotationMatrix(
          new T.Matrix4().makeBasis(
            vec(...row.slice(4, 7)),
            vec(...row.slice(7, 10)),
            vec(...row.slice(10, 13)),
          ),
        )
        .normalize();
      uniforms.lens.value.set(...set.lens, 0);
    }
    marker.position.copy(camera.position);
    marker.visible = orbit > 0.3;
    const target = s.focus.clone();
    const distance =
      (synthetic ? 112 : 81) * (1 + lift * 1.55) * zoom * Math.max(1, 0.85 / camera.aspect);
    const ca = Math.cos(elevation);
    other.position
      .copy(target)
      .addScaledVector(
        vec(Math.sin(azimuth) * ca, Math.cos(azimuth) * ca, Math.sin(elevation)),
        distance,
      );
    other.lookAt(target);
    camera.position.lerp(other.position, orbit);
    camera.quaternion.slerp(other.quaternion, orbit);
    uniforms.flight.value = clamp(orbit * 2);
    uniforms.time.value = still ? 0 : time;
    uniforms.phase.value = still ? 0 : Math.sin(orbit * Math.PI) * 0.7 + 0.5 * lift;
    renderer.render(group, camera);
    return s.obj.geometry.drawRange.count;
  }
  return { size, render };
}
