import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

const radians = (n) => (n * Math.PI) / 180;
function matte(color, roughness = 0.76, metalness = 0) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function turned(points, mat) {
  const g = new THREE.LatheGeometry(
    points.map(([r, y]) => new THREE.Vector2(r, y)),
    112,
  );
  const m = new THREE.Mesh(g, mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function alloy() {
  const material = new THREE.MeshPhysicalMaterial({
    color: 0xb57d4c,
    metalness: 0.79,
    roughness: 0.32,
    clearcoat: 0.14,
    clearcoatRoughness: 0.42,
    envMapIntensity: 0.88,
  });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 alloyPos;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nalloyPos=position;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 alloyPos;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
      float grain=fract(sin(dot(floor(alloyPos*8.0),vec3(15.01,78.37,32.61)))*44758.15);
      float castingTexture=sin(alloyPos.y*.48+1.4*sin(alloyPos.z*.24)+sin(alloyPos.x*.43));
      diffuseColor.rgb *= .92+.13*grain+.06*castingTexture;`,
      );
  };
  return material;
}
// Three large photographic strip lights, stored as linear HDR radiance.
// Narrow reflections reveal edges and drilled tunnels on the metal body.
function lightTent(renderer) {
  const w = 384,
    h = 192,
    data = new Float32Array(w * h * 4);
  const box = (az, el, a, b, hw, hh) => {
    const dx = Math.abs(Math.atan2(Math.sin(az - a), Math.cos(az - a))) / hw,
      dy = Math.abs(el - b) / hh;
    return (
      Math.max(0, 1 - Math.max(0, dx - 0.78) / 0.22) *
      Math.max(0, 1 - Math.max(0, dy - 0.77) / 0.23)
    );
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const az = ((x + 0.5) / w) * 2 * Math.PI - Math.PI,
        el = ((y + 0.5) / h - 0.5) * Math.PI;
      const a = box(az, el, -1.05, 0.34, 0.49, 0.85) * 6.5;
      const b = box(az, el, 1.78, 0.36, 0.19, 0.84) * 4.4;
      const c = box(az, el, -0.1, 1.18, 1.07, 0.18) * 5.2;
      const fill = 0.065 + 0.08 * Math.max(0, Math.sin(el));
      data.set(
        [
          fill + a + b * 0.8 + c,
          fill + a * 0.92 + b * 0.94 + c * 0.9,
          fill + a * 0.78 + b + c * 0.77,
          1,
        ],
        4 * (y * w + x),
      );
    }
  const texture = new THREE.DataTexture(
    data,
    w,
    h,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.needsUpdate = true;
  const pmrem = new THREE.PMREMGenerator(renderer),
    env = pmrem.fromEquirectangular(texture);
  texture.dispose();
  pmrem.dispose();
  return env;
}
function boardTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 384;
  const g = c.getContext('2d'),
    image = g.createImageData(384, 384);
  let seed = 41;
  for (let y = 0; y < 384; y++)
    for (let x = 0; x < 384; x++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const n =
          (seed / 4294967296 - 0.5) * 7 +
          2 * Math.sin(x * 0.048 + Math.sin(y * 0.014) * 3),
        i = 4 * (y * 384 + x);
      image.data.set([47 + n, 66 + n, 60 + n, 255], i);
    }
  g.putImageData(image, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5, 5);
  return tex;
}
export class StudioView {
  constructor(mesh) {
    this.canvas = document.createElement('canvas');
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    const scene = (this.scene = new THREE.Scene());
    scene.background = new THREE.Color(0x263832);
    scene.fog = new THREE.Fog(0x263832, 260, 740);
    this.environment = lightTent(this.renderer);
    scene.environment = this.environment.texture;
    scene.environmentIntensity = 0.92;
    this.camera = new THREE.PerspectiveCamera(28, 1, 1, 1800);
    scene.add(new THREE.HemisphereLight(0xffedd1, 0x52685a, 0.72));
    const key = new THREE.DirectionalLight(0xffdcaf, 2.9);
    key.position.set(-70, 135, 100);
    key.castShadow = true;
    key.shadow.mapSize.set(1536, 1536);
    Object.assign(key.shadow.camera, {
      left: -99,
      right: 99,
      top: 111,
      bottom: -89,
      near: 1,
      far: 343,
    });
    key.shadow.bias = -0.00025;
    key.shadow.normalBias = 0.09;
    this.key = key;
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xd8f4e9, 2.6);
    rim.position.set(49, 68, -77);
    scene.add(rim);
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(1600, 1600),
      matte(0xd0dfc9, 0.91),
    );
    ground.material.map = boardTexture();
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -8.6;
    ground.receiveShadow = true;
    scene.add(ground);
    const base = turned(
      [
        [0, -8.45],
        [34.8, -8.45],
        [37.8, -7.65],
        [39.1, -5.9],
        [39.1, -3.5],
        [38.3, -2.7],
        [0, -2.7],
      ],
      matte(0x233631, 0.48, 0.49),
    );
    scene.add(base);
    const rimRing = turned(
      [
        [38.9, -5.8],
        [39.18, -5.7],
        [39.18, -5.2],
        [38.9, -5.12],
      ],
      matte(0xa77546, 0.36, 0.64),
    );
    scene.add(rimRing);
    this.turn = new THREE.Group();
    scene.add(this.turn);
    this.turn.add(
      turned(
        [
          [0, -3],
          [35.7, -3],
          [36.3, -2.3],
          [36.3, -1.2],
          [35.3, -0.1],
          [0, -0.1],
        ],
        matte(0x334139, 0.66, 0.14),
      ),
    );
    const positions = [];
    for (let i = 0; i < mesh.positions.length; i += 3)
      positions.push(
        mesh.positions[i],
        mesh.positions[i + 2],
        -mesh.positions[i + 1],
      );
    const body = new THREE.BufferGeometry();
    body.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(positions, 3),
    );
    body.setIndex(mesh.indices);
    const sculpture = new THREE.Mesh(
      toCreasedNormals(body, radians(32)),
      alloy(),
    );
    body.dispose();
    sculpture.castShadow = true;
    sculpture.receiveShadow = true;
    this.turn.add(sculpture);
    const ticks = [];
    for (let i = 0; i < 72; i++) {
      const a = (2 * Math.PI * i) / 72,
        r = i % 9 === 0 ? 31.9 : i % 3 === 0 ? 33.1 : 34;
      ticks.push(
        Math.sin(a) * r,
        0.025,
        Math.cos(a) * r,
        Math.sin(a) * 35,
        0.025,
        Math.cos(a) * 35,
      );
    }
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.Float32BufferAttribute(ticks, 3));
    this.turn.add(
      new THREE.LineSegments(
        tg,
        new THREE.LineBasicMaterial({
          color: 0xc29661,
          transparent: true,
          opacity: 0.76,
        }),
      ),
    );
    const pin = new THREE.Mesh(
      new THREE.BoxGeometry(1.2, 0.38, 3.5),
      matte(0xd95431),
    );
    pin.position.set(0, -2.2, 37.3);
    scene.add(pin);
    this.w = 0;
    this.h = 0;
  }
  render(w, h, angle, motion = 0, film = false) {
    w = Math.max(2, Math.round(w));
    h = Math.max(2, Math.round(h));
    if (w !== this.w || h !== this.h) {
      this.w = w;
      this.h = h;
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
    this.turn.rotation.y = -radians(angle);
    const pitch = 0.24 + 0.045 * motion,
      yaw = -0.52 + 0.14 * motion;
    const view = Math.max(film ? 109 : 91, 96 / this.camera.aspect),
      dist = view / (2 * Math.tan(radians(14)));
    const y = film ? 18.5 : 24.7,
      flat = dist * Math.cos(pitch);
    this.camera.position.set(
      Math.sin(yaw) * flat,
      y + Math.sin(pitch) * dist,
      Math.cos(yaw) * flat,
    );
    this.camera.lookAt(0, y, 0);
    this.renderer.render(this.scene, this.camera);
    return this.canvas;
  }
  dispose() {
    this.scene.traverse((o) => {
      o.geometry?.dispose();
      if (o.material) {
        o.material.map?.dispose();
        o.material.dispose();
      }
    });
    this.key.shadow.dispose();
    this.environment.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
