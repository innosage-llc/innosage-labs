import * as THREE from 'three';

// Fictional streetscape, in metres. Y runs down the boulevard and Z is up.
const TAU = 2 * Math.PI;
const { sin, cos, sqrt, floor, abs } = Math;
const SEED = 0x4e495445;
function randomSource() {
  let seed = SEED;
  return () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
}
const palette = new Map();
function color(hex) {
  if (!palette.has(hex)) palette.set(hex, new THREE.Color(hex));
  return palette.get(hex);
}

// Bake the lighting of the illustration into a single indexed mesh. The same
// vertex colours and triangles become the source for the aerial point view.
function batch() {
  const xyz = [],
    rgb = [],
    index = [];
  function face(points, hex, light = 1) {
    const c = color(hex),
      n = xyz.length / 3;
    for (const p of points) {
      xyz.push(...p);
      rgb.push(c.r * light, c.g * light, c.b * light);
    }
    index.push(n, n + 1, n + 2);
    if (points.length === 4) index.push(n + 2, n + 3, n);
  }
  function wall(x, y, z, length, h, c, axis = 0, light = 1) {
    const a = axis ? length / 2 : 0,
      b = axis ? 0 : length / 2;
    face(
      [
        [x - a, y - b, z],
        [x + a, y + b, z],
        [x + a, y + b, z + h],
        [x - a, y - b, z + h],
      ],
      c,
      light,
    );
  }
  function plane(x, y, z, w, d, c, light = 1) {
    const a = w / 2,
      b = d / 2;
    face(
      [
        [x - a, y - b, z],
        [x + a, y - b, z],
        [x + a, y + b, z],
        [x - a, y + b, z],
      ],
      c,
      light,
    );
  }
  function box(x, y, z, w, d, h, c) {
    wall(x - w / 2, y, z, d, h, c, 0, 0.84);
    wall(x + w / 2, y, z, d, h, c, 0, 1.03);
    wall(x, y - d / 2, z, w, h, c, 1, 1.24);
    wall(x, y + d / 2, z, w, h, c, 1, 0.56);
    plane(x, y, z + h, w, d, c, 1.45);
    plane(x, y, z, w, d, c, 0.46);
  }
  function rod(a, b, r, c, n = 5, r2 = r) {
    const dz = new THREE.Vector3().fromArray(b).sub(new THREE.Vector3().fromArray(a)).normalize();
    const u = dz
      .clone()
      .cross(new THREE.Vector3(...(abs(dz.z) > 0.9 ? [0, 1, 0] : [0, 0, 1])))
      .normalize();
    const v = dz.clone().cross(u);
    const ring = (p, j, rad) =>
      p.map(
        (s, k) =>
          s + rad * (cos((j * TAU) / n) * u.getComponent(k) + sin((j * TAU) / n) * v.getComponent(k)),
      );
    for (let j = 0; j < n; j++)
      face(
        [ring(a, j, r), ring(a, j + 1, r), ring(b, j + 1, r2), ring(b, j, r2)],
        c,
        0.85 + 0.3 * cos((j * TAU) / n),
      );
  }
  function mesh(name) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(rgb, 3));
    g.setIndex(index);
    const m = new THREE.Mesh(
      g,
      new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false }),
    );
    m.name = name;
    return m;
  }
  return { face, plane, box, wall, rod, mesh };
}

const noise = `
  float hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * .1031);
    p3 += dot(p3,p3.yzx+33.33);
    return fract((p3.x+p3.y)*p3.z);
  }
  float smoothNoise(vec2 p) {
    vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
    return mix(mix(hash(i), hash(i+vec2(1,0)),f.x),
               mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
  }
`;

function sky() {
  const shader = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    vertexShader: `
      varying vec3 ray;
      void main() {
        ray = position;
        gl_Position = (projectionMatrix * vec4(mat3(viewMatrix)*position,1.)).xyww;
      }`,
    fragmentShader: `
      varying vec3 ray;
      ${noise}
      void main() {
        vec3 d=normalize(ray);
        vec3 sun=normalize(vec3(.035,1.,.115));
        float h=max(0.,d.z), l=length(d-sun);
        float west=pow(max(0.,dot(d,sun)),3.);
        vec3 gold=mix(vec3(.77,.51,.65),vec3(1.,.70,.47),west);
        vec3 rgb=mix(gold,vec3(.44,.37,.62),smoothstep(-.055,.36,h));
        rgb=mix(rgb,vec3(.075,.12,.32),smoothstep(.19,.81,h));
        vec2 p=d.xy/(.085+h)*vec2(2.7,7.8);
        float cloud=smoothNoise(p)*.56 + smoothNoise(p*2.3)*.27 + smoothNoise(p*5.2)*.17;
        rgb += vec3(.24,.10,.05)*smoothstep(.52,.79,cloud)*(1.-smoothstep(.01,.53,h));
        rgb += vec3(1.,.55,.23)*.38*exp(-7.6*l);
        rgb=mix(rgb,vec3(1.,.96,.73),1.-smoothstep(.038,.040,l));
        rgb += vec3(.55)*step(.9986,hash(floor(d.xy*490.)))*smoothstep(.32,.68,h);
        float hills=.022 + .059*smoothNoise(d.xy*13.) + .016*smoothNoise(d.xy*60.);
        rgb=mix(vec3(.44,.34,.53),rgb,smoothstep(hills-.004,hills+.003,h));
        gl_FragColor=vec4(pow(max(rgb,vec3(0.)),vec3(2.2)),1.);
        #include <colorspace_fragment>
      }`,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), shader);
  m.frustumCulled = false;
  m.renderOrder = -100;
  return m;
}

// Broken ribbons of light, fixed to the road. No screen-space reflection pass.
function asphalt() {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(145, 530),
    new THREE.ShaderMaterial({
      uniforms: { brakes: { value: 0 } },
      vertexShader: `
      varying vec3 pos;
      void main() {
        pos=(modelMatrix*vec4(position,1.)).xyz;
        gl_Position=projectionMatrix*viewMatrix*vec4(pos,1.);
      }`,
      fragmentShader: `
      varying vec3 pos;
      uniform float brakes;
      ${noise}
      void main() {
        vec2 p=pos.xy;
        vec2 v=cameraPosition.xy-p;
        float d=length(v);
        float grit=hash(floor(p*95.));
        float wet=mix(smoothNoise(p*vec2(1.9,8.3))*.73+grit*.27,.5,smoothstep(9.,47.,d));
        float x=abs(p.x);
        float dy=mod(p.y+9.,18.)-9.;
        float lamp=exp(-.15*pow(abs(x-4.6),2.)-.059*dy*dy);
        float neon=exp(-.65*pow(abs(x-5.8),2.));
        vec3 ink=mix(vec3(.125,.135,.25),vec3(.31,.31,.43),wet*.65);
        ink+=vec3(.37,.225,.08)*lamp*(.19+wet);
        vec3 store=p.x<0.?vec3(.92,.16,.4):vec3(.11,.61,.73);
        ink+=store*neon*wet*(.12+.39*smoothNoise(p*.15));
        ink+=vec3(.9,.39,.24)*smoothstep(2.,24.,d)*pow(max(0.,-v.y/max(d,.1)),60.)*(.064+.26*wet);
        float rear=p.y-brakes+3.5;
        ink+=vec3(.74,.04,.05)*wet*exp(-4.*pow(abs(x-.62),2.)-.16*rear*rear);
        ink*=1.-.46*smoothstep(5.3,6.6,x);
        ink=mix(ink,vec3(.63,.47,.59),smoothstep(25.,165.,d));
        gl_FragColor=vec4(pow(ink,vec3(2.2)),1.);
        #include <colorspace_fragment>
      }`,
    }),
  );
  m.position.y = 120;
  return m;
}

function halos(lights) {
  const g = new THREE.BufferGeometry();
  const pos = new THREE.Float32BufferAttribute(
    lights.flatMap((l) => l.slice(0, 3)),
    3,
  );
  g.setAttribute('position', pos);
  g.setAttribute(
    'lightColor',
    new THREE.Float32BufferAttribute(
      lights.flatMap((l) => color(l[3]).toArray()),
      3,
    ),
  );
  g.setAttribute(
    'radius',
    new THREE.Float32BufferAttribute(
      lights.map((l) => l[4]),
      1,
    ),
  );
  const m = new THREE.Points(
    g,
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: `
      attribute float radius;
      attribute vec3 lightColor;
      varying vec3 glow;
      void main() {
        vec4 p=modelViewMatrix*vec4(position,1.);
        glow=lightColor*(1.-smoothstep(45.,160.,-p.z));
        gl_PointSize=clamp(950.*radius/max(1.,-p.z),1.,200.);
        gl_Position=projectionMatrix*p;
      }`,
      fragmentShader: `
      varying vec3 glow;
      void main() {
        float r=length(gl_PointCoord-.5)*2.;
        float alpha=(.55*exp(-r*5.)+.50*exp(-r*24.))*(1.-smoothstep(.75,1.,r));
        gl_FragColor=vec4(glow,alpha);
        #include <colorspace_fragment>
      }`,
    }),
  );
  m.frustumCulled = false;
  return m;
}

function automobile(paint) {
  const { box, face, plane, mesh, rod } = batch();
  box(0, 0, 0.21, 1.82, 4.22, 0.6, paint);
  box(0, 0, 0.8, 1.74, 4, 0.1, paint);
  plane(0, 0, 0.015, 2, 4.42, 0x171526);
  const glass = 0x292a49,
    inkBody = 0x171626;
  for (const s of [-1, 1]) {
    face(
      [
        [s * 0.85, -1.58, 0.9],
        [s * 0.85, 1.19, 0.9],
        [s * 0.69, 0.57, 1.48],
        [s * 0.69, -1.01, 1.48],
      ],
      glass,
    );
    face(
      [
        [-0.85, s === 1 ? 1.19 : -1.58, 0.9],
        [0.85, s === 1 ? 1.19 : -1.58, 0.9],
        [0.69, s === 1 ? 0.57 : -1.01, 1.48],
        [-0.69, s === 1 ? 0.57 : -1.01, 1.48],
      ],
      0x434067,
    );
    rod([s * 0.862, -0.47, 0.91], [s * 0.707, -0.47, 1.47], 0.044, inkBody);
    for (const y of [-1.39, 1.39]) {
      rod([s * 0.67, y, 0.35], [s * 0.96, y, 0.35], 0.336, 0x100f22, 12);
      const spoke = (j, r, x = 0.962) => [
        s * x,
        y + r * cos((j * TAU) / 12),
        0.35 + r * sin((j * TAU) / 12),
      ];
      for (let j = 0; j < 12; j++) {
        face([spoke(j, 0), spoke(j, 0.336), spoke(j + 1, 0.336)], 0x110e21);
        face(
          [spoke(j, 0, 0.967), spoke(j, 0.219, 0.967), spoke(j + 1, 0.219, 0.967)],
          j % 2 === 1 ? 0x77748c : 0x3a3958,
        );
      }
    }
    for (const y of [-0.97, -0.17]) box(s * 0.92, y, 0.72, 0.032, 0.15, 0.033, 0xbdb9c8);
    box(s * 0.96, 0.87, 0.87, 0.23, 0.19, 0.13, paint);
    box(s * 0.62, -2.13, 0.6, 0.48, 0.05, 0.13, 0xff4137);
    box(s * 0.62, 2.13, 0.53, 0.46, 0.05, 0.12, 0xfff6cb);
  }
  box(0, -0.22, 1.47, 1.4, 1.62, 0.08, paint);
  box(0, -2.116, 0.46, 1.64, 0.028, 0.28, 0x241e34);
  box(0, -2.15, 0.59, 1.49, 0.04, 0.038, 0xff6141);
  box(0, -2.13, 0.34, 0.42, 0.04, 0.12, 0xada6a6);
  box(0, 2.13, 0.31, 0.82, 0.04, 0.29, 0x171623);
  return mesh('Traffic');
}

const staticMesh = new WeakMap();
export function city() {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xa37b97, 29, 159);
  const street = asphalt();
  scene.add(sky(), street);
  const rand = randomSource();
  const pick = (arr) => arr[floor(rand() * arr.length)];
  const { wall, box, plane, face, rod, mesh } = batch();
  const lights = [];
  const accent = [0xff627b, 0xffbe64, 0x68e5ea, 0xff87ac, 0xa99aff];
  const windows = [0xfdc884, 0xff9e72, 0xffdfaf, 0x81bfcf, 0x9793c2];
  const ink = 0x212038,
    chalk = 0xb7acbb;
  const junction = (y) => abs(((((y + 124) % 70) + 70) % 70) - 35);
  const intersections = [-89, -19, 51, 121, 191, 261, 331];
  for (let y = -129; y < 369; y += 6) {
    if (junction(y) > 9) {
      for (const x of [-1.79, -1.57]) plane(x, y, 0.019, 0.095, 6, 0xffba59);
      for (const x of [1.72, -5.2, 5.2]) plane(x, y, 0.02, 0.12, abs(x) > 4 ? 6 : 2.9, chalk);
    }
  }
  for (const y of intersections) {
    for (const s of [-1, 1]) {
      for (let x = -5.6; x < 5.8; x += 0.8) plane(x, y + s * 7.6, 0.028, 0.42, 2.6, chalk);
      plane(s * 1.74, y - s * 9.83, 0.025, 6.7, 0.28, chalk);
      const mark = s > 0 ? 0 : -3.42;
      plane(mark, y - s * 15.2, 0.031, 0.18, 2.35, chalk);
      face(
        [
          [mark - 0.52, y - s * 14.19, 0.031],
          [mark + 0.52, y - s * 14.19, 0.031],
          [mark, y - s * 12.68, 0.031],
        ],
        chalk,
      );
      for (let j = 0; j < 4; j++) plane(s * 7.8, y - 3 + j * 2, 0.023, 2.7, 0.93, chalk);
      const X = 6 * s,
        Y = y + 5.6 * s;
      rod([X, Y, 0], [X, Y, 6.3], 0.105, ink);
      rod([X, Y, 6.2], [s * 0.2, Y, 6.2], 0.085, ink);
      for (const x of [0.72 * s, 3.65 * s]) {
        box(x, Y, 5.34, 0.42, 0.24, 0.92, ink);
        for (const z of [5.51, 5.78, 6.05]) {
          const c = z === 5.51 ? 0x64ffbe : 0x55354c;
          box(x, Y - s * 0.125, z - 0.087, 0.2, 0.045, 0.17, c);
        }
        lights.push([x, Y - s * 0.23, 5.52, 0x2df8bf, 1.9]);
      }
    }
  }

  function tower(s, y, d, x, h, far) {
    const w = far ? 19 : 13;
    const facade = pick([0x37375b, 0x343357, 0x49476c, 0x524567, 0x303457, 0x373155]);
    const c = pick(accent);
    box(s * (x + w / 2), y, 0, w, d, h, facade);
    box(s * (x + w * 0.53), y, h, w * 0.7, d * 0.7, 1.2, ink);
    const lit = pick(windows);
    const cols = floor(d / (far ? 3 : 2.23)),
      step = d / cols;
    for (let z = 5; z < h - 1.7; z += far ? 3.7 : 3.04) {
      if (!far) wall(s * (x - 0.04), y, z - 0.16, d, 0.16, ink);
      for (let j = 0; j < cols; j++) {
        const a = y - d / 2 + (j + 0.5) * step;
        const pane = rand() > 0.65 ? (rand() > 0.33 ? lit : pick(windows)) : 0x222542;
        wall(s * (x - 0.09), a, z, step * 0.72, 1.62, pane, 0, 0.46 + rand() * 0.51);
      }
      for (const dir of [-1, 1])
        for (let j = 0; j < 5; j++) {
          const a = s * (x + (w * (j + 0.53)) / 5);
          wall(a, y + dir * (d / 2 + 0.065), z, w * 0.135, 1.39, rand() > 0.67 ? lit : ink, 1, 0.56);
        }
    }
    if (far) {
      wall(s * (x - 0.04), y, h - 0.95, d, 0.28, c);
      rod([s * (x + 7), y, h], [s * (x + 7), y, h + 6], 0.09, ink);
      lights.push([s * (x + 7), y, h + 6, 0xff5845, 2.4]);
      return;
    }
    const a = s * (x - 0.3);
    wall(a, y, 0.12, d, 3.78, ink);
    const variant = (floor(y * 1.61) + 1200) % 4;
    if (variant === 1 || variant === 3) {
      box(a - s * 0.29, y, 0.21, 0.69, d * 0.98, 0.33, 0x50455b);
      for (let j = 0; j < 4; j++) {
        const fy = y - d * 0.34 + j * d * 0.23;
        box(a - s * 0.58, fy, 0.54, 0.56, 1.4, 0.34, 0x203840);
        rod([a - s * 0.62, fy, 2.72], [a - s * 0.62, fy, 3.07], 0.032, ink);
        box(a - s * 0.62, fy, 2.32, 0.32, 0.28, 0.44, c);
        lights.push([a - s * 0.88, fy, 2.5, c, 1.45]);
      }
    }
    if (variant === 2) {
      for (let j = 0; j < 16; j++) {
        const f = y - d / 2 + ((j + 0.5) * d) / 16;
        face(
          [
            [a, f - d / 32, 3.57],
            [a, f + d / 32, 3.57],
            [a - s * 2, f + d / 32, 2.93],
            [a - s * 2, f - d / 32, 2.93],
          ],
          j % 2 === 0 ? 0x8a4464 : 0xdaa684,
        );
      }
    }
    for (let j = 0; j < cols; j++) {
      const f = y - d / 2 + (j + 0.5) * step;
      wall(
        a - s * 0.024,
        f,
        0.37,
        step * 0.88,
        2.3,
        pick([0xc07e64, 0x415476, 0x906a84, 0x6d5276, 0xffb273]),
      );
      wall(a - s * 0.05, f, 0.59, step * 0.76, 1.4, 0x3c354e, 0, 0.68);
      wall(a - s * 0.06, f, 2.34, step * 0.71, 0.095, 0xffd79b);
      wall(a - s * 0.077, f, 0.55, 0.078, 1.53, ink);
      wall(a - s * 0.085, f, 0.9, step * 0.79, 0.083, ink);
      if ((j + variant) % 3 === 0) {
        for (let p = 0; p < 4; p++)
          wall(a - s * 0.091, f + 0.44, 1.23 + p * 0.11, p === 3 ? 0.54 : 0.32, 0.038, c);
      } else {
        wall(a - s * 0.091, f - 0.44, 1.29, 0.52, 0.25, c, 0, 0.44);
        wall(a - s * 0.11, f - 0.44, 1.36, 0.27, 0.057, 0xffc692);
      }
      if (j % 3 === 1) lights.push([a - s * 0.3, f, 2.34, 0xffb46a, 2.1]);
    }
    box(a - s * 0.64, y, 3.01, 1.67, d, 0.39, ink);
    wall(a - s * 1.52, y, 3.13, d, 0.11, c);
    wall(a - s * 0.02, y, 3.75, d, 0.07, c);
    // Double-sided projecting lightbox with an abstract, slatted logo.
    const X = a - s * 1.37,
      Y = y - d * 0.32;
    box(X, Y, 4.2, 1.23, 0.46, 4.72, ink);
    for (const dir of [-1, 1]) {
      const yy = Y + dir * 0.24;
      wall(X, yy, 4.32, 0.97, 4.49, c, 1, 0.42);
      for (let j = 0; j < 8; j++)
        wall(X, yy + dir * 0.007, 4.62 + j * 0.49, j % 3 === 0 ? 0.38 : 0.77, 0.18, c, 1);
      lights.push([X, yy + dir * 0.08, 6.5, c, 3.5]);
    }
    for (let j = 0; j < 3; j++)
      wall(a - s * 0.05, y + d * 0.38 + j * 0.22, 4.32, 0.076, h - 4.32, c, 0, 0.7);
  }

  function palm(x, y, h) {
    const drift = (rand() - 0.5) * 1.6;
    rod([x, y, 0.2], [x + drift, y, h], 0.23, 0x463344, 6, 0.105);
    const center = x + drift;
    for (let j = 0; j < 12; j++) {
      const a = j * 2.4,
        r = 2.1 + rand() * 1.62;
      const end = rand() * 3.5 - 2.35;
      const c = pick([0x17343e, 0x244445, 0x182e3c, 0x153340, 0x33494c]);
      function v(t, side = 0) {
        const w = side * (0.08 + 0.43 * sin(Math.PI * t));
        return [
          center + cos(a) * r * t - sin(a) * w,
          y + sin(a) * r * t + cos(a) * w,
          h + t * end + sin(t * Math.PI) * 1.02 - abs(w) * 0.56,
        ];
      }
      for (let k = 0; k < 5; k++)
        for (const s of [-1, 1]) {
          const t = k * 0.2;
          face([v(t), v(t + 0.2), v(t + 0.2, s), v(t + 0.05, s)], c, s === 1 ? 0.78 : 1.3);
        }
    }
  }
  for (const s of [-1, 1]) {
    for (const y of intersections.slice(0, -1)) {
      const width = 60;
      box(s * 11.6, y + 35, 0, 10.9, width, 0.19, 0x595470);
      box(s * 6.13, y + 35, 0.01, 0.24, width, 0.23, 0xa59aae);
      plane(s * 5.87, y + 35, 0.02, 0.28, width, ink);
      for (let j = 0; j < 4; j++)
        tower(s, y + 12.5 + 15 * j, 14.75, 11.38 + rand() * 1.81, 10 + floor(rand() * 7) * 3.1, false);
      for (let j = 0; j < 3; j++)
        tower(s, y + 12 + 22 * j, 20, 27 + rand() * 9, 38 + rand() * 56, true);
      for (let j = 0; j < 15; j++) {
        const yy = y + 7 + j * 4;
        plane(s * 8.63, yy, 0.201, 4.8, 0.051, ink);
        if (j % 3 === 1) {
          plane(s * 8.27, yy, 0.206, 3.7, 3.1, 0x443d59);
          box(s * 7.24, yy, 0.19, 1.5, 2.87, 0.31, ink);
          box(s * 7.24, yy, 0.5, 1.37, 2.68, 0.28, 0x27424a);
          palm(s * 7.24, yy, 6 + rand() * 3.8);
        } else {
          if (j % 3 === 0) {
            box(s * 7.16, yy, 0.195, 0.55, 1.94, 0.19, ink);
            box(s * 7.16, yy, 0.4, 0.65, 2.06, 0.1, 0x755366);
            box(s * 6.94, yy, 0.5, 0.08, 2.04, 0.32, 0x694e62);
          }
          rod([s * 6.67, yy, 0.18], [s * 6.67, yy, 1], 0.068, ink);
          rod([s * 6.67, yy, 0.86], [s * 6.67, yy, 0.96], 0.078, 0xe2a36f);
        }
      }
    }
    for (let y = -90; y <= 342; y += 18) {
      if (junction(y) < 5) continue;
      rod([s * 6.55, y, 0.18], [s * 6.55, y, 6.75], 0.102, ink, 6, 0.075);
      rod([s * 6.55, y, 6.58], [s * 4.92, y, 7.02], 0.081, ink);
      box(s * 4.84, y, 6.92, 0.96, 0.31, 0.13, ink);
      box(s * 4.84, y, 6.85, 0.9, 0.29, 0.07, 0xfff1c5);
      lights.push([s * 4.82, y, 6.78, 0xffb453, 4.55]);
    }
  }
  const buildings = mesh('Afterlight Boulevard');
  staticMesh.set(scene, buildings);
  scene.add(buildings);
  const paints = [0xde6954, 0xb6b3bf, 0x637096, 0x2e3452, 0x525570, 0xadaaba, 0x9e3c47];
  const cars = [];
  for (let j = 0; j < 17; j++) {
    const dir = j > 8 && j < 16 ? -1 : 1;
    const car = automobile(paints[j % paints.length]);
    car.rotation.z = dir === 1 ? 0 : Math.PI;
    car.position.x = j === 0 || j === 16 ? 0 : dir * 3.47;
    scene.add(car);
    const slot = lights.length;
    for (let k = 0; k < 4; k++) lights.push([0, 0, 0.64, k < 2 ? 0xfb211a : 0xffcc82, 2.55]);
    cars.push({ car, dir, slot });
  }
  const bloom = halos(lights);
  scene.add(bloom);
  function update(t, y = t * 7.5) {
    const pos = bloom.geometry.getAttribute('position');
    const radius = bloom.geometry.getAttribute('radius');
    cars.forEach(({ car, dir, slot }, j) => {
      car.position.y =
        j === 0
          ? y + 18 + 4 * sin(0.086 * y + 0.2)
          : j === 16
            ? y - 19 + 3 * sin(0.11 * y)
            : ((j * 59 + dir * t * (dir > 0 ? 8.1 : 10.5) + 992) % 440) - 94;
      if (j === 0) street.material.uniforms.brakes.value = car.position.y;
      for (let k = 0; k < 4; k++) {
        const front = k >= 2;
        const x = car.position.x + ((k % 2) - 0.5) * 1.25;
        pos.setXYZ(slot + k, x, car.position.y + (front ? 2.24 : -2.24) * dir, front ? 0.59 : 0.64);
        radius.setX(slot + k, front ? 2.18 : 1.74 + 1.55 * Math.max(0, -cos(0.61 * t + 0.43 * j)));
      }
    });
    pos.needsUpdate = radius.needsUpdate = true;
  }
  update(0);
  return { scene, update };
}

// Stratified triangle sampling preserves fine details (trims, markings,
// foliage) while limiting the influence of large roof and façade triangles.
export function sampleCity(scene) {
  const g = staticMesh.get(scene).geometry;
  const ids = g.index.array,
    xyz0 = g.attributes.position.array,
    colors = g.attributes.color.array;
  const cumulative = new Float64Array(ids.length / 3);
  const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3();
  let total = 0;
  for (let i = 0; i < ids.length; i += 3) {
    const v = ids[i] * 3;
    a.fromArray(xyz0, v);
    b.fromArray(xyz0, ids[i + 1] * 3);
    c.fromArray(xyz0, ids[i + 2] * 3);
    const x = abs(a.x + b.x + c.x) / 3,
      y = (a.y + b.y + c.y) / 3;
    if (y > -36 && y < 281) {
      const area = b.sub(a).cross(c.sub(a)).length() * 0.5;
      const brightness = Math.max(colors[v], colors[v + 1], colors[v + 2]);
      total += Math.pow(area, 0.63) * (1 + brightness * 1.65) * (x < 7 ? 3.5 : x > 23 ? 0.21 : 1);
    }
    cumulative[i / 3] = total;
  }
  const count = 130000;
  const xyz = new Float32Array(count * 3),
    rgb = new Uint8Array(count * 3);
  const rand = randomSource(),
    col = new THREE.Color();
  let tri = 0;
  for (let i = 0; i < count; i++) {
    const target = ((i + rand()) * total) / count;
    while (cumulative[tri] < target) tri++;
    const v = ids[tri * 3] * 3;
    const u = sqrt(rand()),
      w = u * rand();
    a.fromArray(xyz0, v).multiplyScalar(1 - u);
    a.addScaledVector(b.fromArray(xyz0, ids[tri * 3 + 1] * 3), u - w);
    a.addScaledVector(c.fromArray(xyz0, ids[tri * 3 + 2] * 3), w);
    a.toArray(xyz, i * 3);
    col.fromArray(colors, v).convertLinearToSRGB();
    rgb[i * 3] = Math.min(255, col.r * 255 + 0.5);
    rgb[i * 3 + 1] = Math.min(255, col.g * 255 + 0.5);
    rgb[i * 3 + 2] = Math.min(255, col.b * 255 + 0.5);
  }
  return { xyz, rgb };
}
