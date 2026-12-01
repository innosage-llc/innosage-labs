import Module from 'manifold-3d';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { cat, mountain, apertures } from '../src/targets.js';
import { writeSTL, readSTL } from '../src/mesh.js';

const lib = await Module();
lib.setup();
const { Manifold, CrossSection } = lib;
const printRoot = fileURLToPath(new URL('../public/sample/', import.meta.url));

// Positive-rule sections can be sensitive to drawing order; both original
// outlines are simple loops and the even/odd rule preserves either winding.
const prism = (path) =>
  new CrossSection([path], 'EvenOdd')
    .extrude(84)
    .translate([0, 0, -42])
    .rotate([90, 0, 0]);
const front = prism(cat),
  side = prism(mountain).rotate([0, 0, 90]);
let form = front.intersect(side);
for (const { x, depth, z, radius, length } of apertures) {
  const drill = Manifold.cylinder(length, radius, radius, 60, true)
    .rotate([90, 0, 0])
    .translate([x, depth, z]);
  const old = form;
  form = old.subtract(drill);
  drill.delete();
  old.delete();
}
if (form.status() !== 'NoError' || form.isEmpty())
  throw new Error('Invalid visual hull: ' + form.status());
const pieces = form.decompose();
if (pieces.length !== 1)
  throw new Error('Sculpture has ' + pieces.length + ' components');
for (const part of pieces) part.delete();
const gpu = form.getMesh();
const positions = [];
for (let i = 0; i < gpu.vertProperties.length; i += gpu.numProp)
  positions.push(...gpu.vertProperties.slice(i, i + 3));
const bytes = writeSTL({ positions, indices: Array.from(gpu.triVerts) });
const canonical = readSTL(bytes);
await writeFile(printRoot + 'mountain-cat.stl', bytes);
await writeFile(
  new URL('../src/solid.json', import.meta.url),
  JSON.stringify(canonical) + '\n',
);
console.log(
  JSON.stringify({
    triangles: form.numTri(),
    volume_mm3: form.volume(),
    bounds_mm: form.boundingBox(),
    pieces: 1,
  }),
);
gpu.delete?.();
form.delete();
front.delete();
side.delete();
