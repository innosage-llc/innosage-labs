import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CARD, clamp, cubic01, filmPose, foldPoint, hinges } from './model.js';
import { cardSurfaces } from './art.js';

const { width: W, leaf: H, artWidth: AW, artHeight: AH, stock } = CARD;
const rad = THREE.MathUtils.degToRad;
function texture(source) {
  const t = new THREE.CanvasTexture(source);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
function material(color, map = null) {
  return new THREE.MeshStandardMaterial({
    color,
    map,
    roughness: 0.97,
    metalness: 0,
  });
}
function sheetShape() {
  const s = new THREE.Shape(),
    l = -W / 2,
    r = W / 2,
    k = 2.3;
  s.moveTo(l + k, 0);
  s.lineTo(r - k, 0);
  s.quadraticCurveTo(r, 0, r, k);
  s.lineTo(r, H - k);
  s.quadraticCurveTo(r, H, r - k, H);
  s.lineTo(l + k, H);
  s.quadraticCurveTo(l, H, l, H - k);
  s.lineTo(l, k);
  s.quadraticCurveTo(l, 0, l + k, 0);
  return s;
}
function traced(part) {
  const points = (ring) =>
    ring.map(([u, v]) => new THREE.Vector2((u - 0.5) * AW, (1 - v) * AH));
  const s = new THREE.Shape(points(part.outline));
  s.holes = part.holes.map((ring) => new THREE.Path(points(ring)));
  return s;
}
function texturedFace(shape, w, h, image, z = 0, reverse = false) {
  const geometry = new THREE.ShapeGeometry(shape);
  const pos = geometry.attributes.position,
    uv = geometry.attributes.uv;
  for (let i = 0; i < pos.count; i++)
    uv.setXY(
      i,
      pos.getX(i) / w + 0.5,
      reverse ? 1 - pos.getY(i) / h : pos.getY(i) / h,
    );
  const mat = material(0xffffff, texture(image));
  mat.side = reverse ? THREE.BackSide : THREE.FrontSide;
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.position.z = z;
  mesh.receiveShadow = true;
  return mesh;
}
function sheet(shape, thickness, color) {
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: false,
    curveSegments: 6,
  });
  geom.translate(0, 0, -thickness);
  const mesh = new THREE.Mesh(geom, material(color));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}
function stockGroup(shape, w, h, image, thickness, reverseImage) {
  const obj = new THREE.Group();
  obj.add(sheet(shape, thickness, 0xe8d9b9));
  obj.add(texturedFace(shape, w, h, image, 0.035));
  if (reverseImage)
    obj.add(texturedFace(shape, w, h, reverseImage, -thickness - 0.035, true));
  return obj;
}
function release(group) {
  group.traverse((o) => {
    o.geometry?.dispose();
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      m?.map?.dispose();
      m?.dispose();
    }
  });
}
function tableTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(250, 250, 16, 250, 250, 305);
  grad.addColorStop(0, '#46665a');
  grad.addColorStop(0.47, '#34544c');
  grad.addColorStop(1, '#1e3e38');
  g.fillStyle = grad;
  g.fillRect(0, 0, 512, 512);
  const d = g.getImageData(0, 0, 512, 512);
  let state = 29;
  for (let i = 0; i < d.data.length; i += 4) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const v = (state / 4294967296 - 0.5) * 5;
    for (let j = 0; j < 3; j++) d.data[i + j] += v;
  }
  g.putImageData(d, 0, 0);
  return texture(c);
}
export class PaperStage {
  constructor(canvas, interactive = true) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: !interactive,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1e3e38);
    this.camera = new THREE.PerspectiveCamera(34, 1, 1, 1800);
    this.scene.add(new THREE.HemisphereLight(0xfff5e8, 0xcbbcab, 1.75));
    const sun = new THREE.DirectionalLight(0xffe7c2, 1.9);
    sun.position.set(-97, 168, 92);
    sun.target.position.set(0, 18, 21);
    this.scene.add(sun, sun.target);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, {
      left: -114,
      right: 114,
      top: 112,
      bottom: -112,
      near: 1,
      far: 430,
    });
    sun.shadow.bias = -0.00018;
    sun.shadow.normalBias = 0.13;
    this.sun = sun;
    const fill = new THREE.DirectionalLight(0xe1f3ec, 0.55);
    fill.position.set(80, 62, -80);
    this.scene.add(fill);
    const table = new THREE.Mesh(
      new THREE.PlaneGeometry(1200, 1200),
      new THREE.MeshBasicMaterial({ map: tableTexture() }),
    );
    table.rotation.x = -Math.PI / 2;
    table.position.set(0, -0.7, 0);
    this.scene.add(table);
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1000, 1000),
      new THREE.ShadowMaterial({ opacity: 0.29, depthWrite: false }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = -0.67;
    shadow.receiveShadow = true;
    this.scene.add(shadow);
    this.insertScene = new THREE.Scene();
    this.insertCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
    this.insertCamera.position.z = 1;
    this.insert = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.insertScene.add(this.insert);
    this.degrees = 90;
    this.model = null;
    if (interactive) {
      this.controls = new OrbitControls(this.camera, canvas);
      Object.assign(this.controls, {
        enablePan: false,
        enableDamping: false,
        rotateSpeed: 0.62,
        zoomSpeed: 0.7,
        minPolarAngle: 0.13,
        maxPolarAngle: 1.46,
        minAzimuthAngle: -1.17,
        maxAzimuthAngle: 1.17,
      });
      this.controls.addEventListener('change', () => {
        if (this.model) this.draw();
      });
    }
  }
  setSize(w, h, pixelRatio = 1) {
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(Math.max(1, w), Math.max(1, h), false);
    this.camera.aspect = Math.max(1, w) / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }
  setModel(art, title) {
    if (this.model) {
      this.scene.remove(this.model);
      release(this.model);
    }
    this.isSample = art.isSample;
    this.insert.material.map?.dispose();
    this.insert.material.map = texture(
      art.isSample ? art.images.back : art.photo,
    );
    this.insert.material.needsUpdate = true;
    const surfaces = cardSurfaces(art, title);
    this.model = new THREE.Group();
    this.scene.add(this.model);
    const board = sheetShape();
    this.base = stockGroup(board, W, H, surfaces.base, stock);
    // Local +Y runs from the reader back to the spine, with ink facing up.
    this.base.rotation.x = -Math.PI / 2;
    this.base.position.z = H;
    this.base.position.y = 0;
    this.model.add(this.base);
    this.back = stockGroup(board, W, H, surfaces.back, stock, surfaces.cover);
    this.model.add(this.back);
    this.parts = {};
    this.links = [];
    for (const id of ['mid', 'near']) {
      const part = art.parts[id];
      const g = stockGroup(traced(part), AW, AH, art.images[id], part.stock);
      g.position.z = part.depth;
      this.model.add(g);
      this.parts[id] = g;
      for (const h of hinges(part, id === 'near' ? art.parts.mid.depth : 0)) {
        const link = new THREE.Mesh(
          new THREE.BoxGeometry(3.8, 0.21, h.span),
          material(0xe8dbc4),
        );
        link.castShadow = true;
        link.receiveShadow = true;
        this.model.add(link);
        this.links.push({ mesh: link, ...h });
      }
    }
    this.canopy = null;
    if (art.parts.canopy) {
      const part = art.parts.canopy;
      const hingeHeight = (1 - part.outline[0][1]) * AH;
      this.canopy = new THREE.Group();
      const flap = stockGroup(
        traced(part),
        AW,
        AH,
        art.images.canopy,
        part.stock,
      );
      flap.position.y = -hingeHeight;
      this.canopy.position.set(0, hingeHeight, 0.48);
      this.canopy.add(flap);
      this.parts.mid.add(this.canopy);
    }
    this.setFold(this.degrees);
  }
  setFold(degrees) {
    this.insert.material.opacity = 0;
    this.degrees = clamp(degrees, 0, 92);
    if (!this.model) return;
    const lean = Math.PI / 2 - rad(this.degrees);
    this.back.rotation.x = lean;
    this.back.position.y = stock * 0.8;
    for (const g of Object.values(this.parts)) {
      g.rotation.x = lean;
      g.position.y = 0.53;
    }
    for (const link of this.links) {
      const p = foldPoint(link.height, link.parentDepth, this.degrees);
      link.mesh.position.set(link.x, 0.53 + p.y, p.z + link.span / 2);
    }
    if (this.canopy) this.canopy.rotation.x = -rad(this.degrees) * 0.34;
  }
  cameraPose(yaw, pitch, width, target, height = 0) {
    const dist =
      Math.max(width / this.camera.aspect, height) /
      (2 * Math.tan(rad(this.camera.fov) / 2));
    const flat = dist * Math.cos(pitch),
      [x, y, z] = target;
    this.camera.position.set(
      x + Math.sin(yaw) * flat,
      y + Math.sin(pitch) * dist,
      z + Math.cos(yaw) * flat,
    );
    this.camera.lookAt(x, y, z);
    if (this.controls) {
      this.controls.target.set(x, y, z);
      this.controls.minDistance = dist * 0.43;
      this.controls.maxDistance = dist * 2.0;
    }
  }
  home() {
    this.cameraPose(0.39, 0.47, 173, [0, 28.5, 24], 127);
    this.controls?.update();
    this.draw();
  }
  filmFrame(t) {
    const [angle, yaw, pitch, width, x, y, z] = filmPose(t);
    this.camera.fov = 34;
    this.camera.updateProjectionMatrix();
    this.setFold(angle);
    this.cameraPose(yaw, pitch, width, [x, y, z], width * 0.62);
    if (this.isSample && t > 0.6 && t < 0.87) {
      // Glide physically between the front and shop flats, under the right
      // end of the awning. The far wall is the original photographic lane.
      const u = cubic01((t - 0.6) / 0.145) * (1 - cubic01((t - 0.785) / 0.085));
      const travel = cubic01((t - 0.7) / 0.105);
      const eye = new THREE.Vector3(24 + 2 * travel, 35 - 0.8 * travel, 15.4);
      const look = new THREE.Vector3(30 + travel, 30.5, 0);
      this.camera.fov = 34 + 49 * u;
      this.camera.updateProjectionMatrix();
      this.camera.position.lerp(eye, u);
      const aim = new THREE.Vector3(x, y, z).lerp(look, u);
      this.camera.lookAt(aim);
      this.controls?.target.copy(aim);
    }
    // Match the very close paper grain to the full source plate for the
    // held interior shot. The photo in the postcard supplies this insert.
    const opacity =
      cubic01((t - 0.698) / 0.04) * (1 - cubic01((t - 0.788) / 0.038));
    if (opacity > 0) {
      const tex = this.insert.material.map,
        aspect = tex.image.width / tex.image.height;
      const zoom = 0.97 - 0.05 * cubic01((t - 0.7) / 0.13);
      const sw = zoom * Math.min(1, this.camera.aspect / aspect),
        sh = zoom * Math.min(1, aspect / this.camera.aspect);
      tex.repeat.set(sw, sh);
      tex.offset.set((1 - sw) * (this.isSample ? 0.76 : 0.5), (1 - sh) * 0.5);
      this.insert.material.opacity = opacity;
    }
    this.draw();
  }
  draw() {
    this.renderer.render(this.scene, this.camera);
    if (this.insert.material.opacity > 0) {
      this.renderer.autoClear = false;
      this.renderer.render(this.insertScene, this.insertCamera);
      this.renderer.autoClear = true;
    }
  }
  dispose() {
    this.controls?.dispose();
    release(this.scene);
    release(this.insertScene);
    this.sun.shadow.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
