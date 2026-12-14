#!/usr/bin/env node
// Rewrites .glb files keeping only the binary data something still references: removing clips or
// meshes from a glTF's JSON leaves their bytes in the buffer, and this drops them.
// Optionally keeps only some animation clips.
//
//   node tools/prune-glb.mjs in.glb [out.glb] [--keep=Idle,Walking_A,...]
import { readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const keepArg = args.find((a) => a.startsWith('--keep='));
const files = args.filter((a) => !a.startsWith('--'));
const [input, output = input] = files;
if (!input) {
  console.error('usage: node tools/prune-glb.mjs in.glb [out.glb] [--keep=Clip1,Clip2]');
  process.exit(1);
}

const glb = readFileSync(input);
if (glb.readUInt32LE(0) !== 0x46546c67) throw new Error('not a .glb');
const jsonLen = glb.readUInt32LE(12);
const json = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8'));
const binStart = 20 + jsonLen + 8;
const bin = glb.subarray(binStart, binStart + glb.readUInt32LE(20 + jsonLen));

if (keepArg) {
  const keep = new Set(keepArg.slice(7).split(','));
  json.animations = (json.animations ?? []).filter((a) => keep.has(a.name));
}

// Accessors still referenced, then remap them densely.
const usedAcc = new Set();
for (const m of json.meshes ?? []) for (const p of m.primitives) {
  Object.values(p.attributes).forEach((a) => usedAcc.add(a));
  if (p.indices !== undefined) usedAcc.add(p.indices);
  for (const t of p.targets ?? []) Object.values(t).forEach((a) => usedAcc.add(a));
}
for (const a of json.animations ?? []) for (const s of a.samplers) { usedAcc.add(s.input); usedAcc.add(s.output); }
for (const s of json.skins ?? []) if (s.inverseBindMatrices !== undefined) usedAcc.add(s.inverseBindMatrices);
const accMap = new Map([...usedAcc].sort((a, b) => a - b).map((old, i) => [old, i]));
const remapAcc = (a) => accMap.get(a);
for (const m of json.meshes ?? []) for (const p of m.primitives) {
  for (const k in p.attributes) p.attributes[k] = remapAcc(p.attributes[k]);
  if (p.indices !== undefined) p.indices = remapAcc(p.indices);
  for (const t of p.targets ?? []) for (const k in t) t[k] = remapAcc(t[k]);
}
for (const a of json.animations ?? []) for (const s of a.samplers) { s.input = remapAcc(s.input); s.output = remapAcc(s.output); }
for (const s of json.skins ?? []) if (s.inverseBindMatrices !== undefined) s.inverseBindMatrices = remapAcc(s.inverseBindMatrices);
json.accessors = [...accMap.keys()].map((old) => json.accessors[old]);

// Copy only the bytes still referenced into a compact buffer. Exporters often pack every clip into one
// buffer view, so tightly packed views are split per accessor; interleaved views are kept whole.
const SIZE = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const views = [];
const chunks = [];
let offset = 0;
const addView = (src, start, length, extra = {}) => {
  const pad = (4 - (offset % 4)) % 4;
  if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad; }
  chunks.push(bin.subarray(start, start + length));
  const { byteOffset: _o, byteLength: _l, ...rest } = src;
  views.push({ ...rest, ...extra, buffer: 0, byteOffset: offset, byteLength: length });
  offset += length;
  return views.length - 1;
};
const wholeView = new Map();
const keepWhole = (old) => {
  if (!wholeView.has(old)) { const v = json.bufferViews[old]; wholeView.set(old, addView(v, v.byteOffset ?? 0, v.byteLength)); }
  return wholeView.get(old);
};
for (const a of json.accessors) {
  if (a.bufferView === undefined) continue;
  const v = json.bufferViews[a.bufferView];
  if (v.byteStride) { a.bufferView = keepWhole(a.bufferView); continue; }
  const len = a.count * COMPONENTS[a.type] * SIZE[a.componentType];
  a.bufferView = addView(v, (v.byteOffset ?? 0) + (a.byteOffset ?? 0), len);
  a.byteOffset = 0;
}
for (const im of json.images ?? []) if (im.bufferView !== undefined) im.bufferView = keepWhole(im.bufferView);
json.bufferViews = views;

let newBin = Buffer.concat(chunks);
newBin = Buffer.concat([newBin, Buffer.alloc((4 - (newBin.length % 4)) % 4)]);
json.buffers = [{ byteLength: newBin.length }];

let jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc((4 - (jsonBuf.length % 4)) % 4, 0x20)]);
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0);
header.writeUInt32LE(2, 4);
header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + newBin.length, 8);
const chunkHead = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
writeFileSync(output, Buffer.concat([header, chunkHead(jsonBuf.length, 0x4e4f534a), jsonBuf, chunkHead(newBin.length, 0x004e4942), newBin]));
console.log(`${input}: ${(glb.length / 1024).toFixed(0)} KB -> ${output}: ${((28 + jsonBuf.length + newBin.length) / 1024).toFixed(0)} KB, ${json.animations?.length ?? 0} clips`);
