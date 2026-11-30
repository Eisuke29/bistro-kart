import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { TextureLoader, SRGBColorSpace } from 'three';
import { setFoodAtlas } from './food-racers.js';
import { validateCourse } from './race.js';

const loader = new GLTFLoader();
const dracoLoader = new DRACOLoader();
const decoderBase = new URL(import.meta.env.BASE_URL, document.baseURI);
dracoLoader.setDecoderPath(new URL('decoders/draco/', decoderBase).href);
dracoLoader.preload();
loader.setDRACOLoader(dracoLoader);

export function publicAssetUrl(relativePath) {
  const base = new URL(import.meta.env.BASE_URL, document.baseURI);
  return new URL(`assets/${relativePath.replace(/^\/+/, '')}`, base).href;
}

async function fetchChecked(url, label, signal) {
  const response = await fetch(url, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error(`${label}: HTTP ${response.status} ${response.statusText}`);
  return response;
}

async function loadJson(url, label, signal) {
  const response = await fetchChecked(url, label, signal);
  try { return await response.json(); }
  catch (error) { throw new Error(`${label}: JSONを読めません (${error.message})`); }
}

async function loadGltf(url, label, signal) {
  if (signal?.aborted) throw new DOMException('読み込みを中止しました', 'AbortError');
  try { return await loader.loadAsync(url); }
  catch (error) { throw new Error(`${label}: glTFを読めません (${error?.message || error})`); }
}

function littleEndianFloats(buffer) {
  if (buffer.byteLength % 4) throw new Error('collision vertex binaryのbyte数が4の倍数ではありません');
  const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  if (littleEndian) return new Float32Array(buffer);
  const view = new DataView(buffer);
  const out = new Float32Array(buffer.byteLength / 4);
  for (let i = 0; i < out.length; i += 1) out[i] = view.getFloat32(i * 4, true);
  return out;
}

function littleEndianIndices(buffer) {
  if (buffer.byteLength % 4) throw new Error('collision index binaryのbyte数が4の倍数ではありません');
  const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  if (littleEndian) return new Uint32Array(buffer);
  const view = new DataView(buffer);
  const out = new Uint32Array(buffer.byteLength / 4);
  for (let i = 0; i < out.length; i += 1) out[i] = view.getUint32(i * 4, true);
  return out;
}

async function loadCollision(signal) {
  const jsonUrl = publicAssetUrl('bistro/collision.json');
  const config = await loadJson(jsonUrl, 'collision.json', signal);
  for (const key of ['verticesUrl', 'indicesUrl', 'vertexCount', 'indexCount']) {
    if (!(key in config)) throw new Error(`collision.json に ${key} がありません`);
  }
  if (!Number.isInteger(config.vertexCount) || config.vertexCount < 3 || !Number.isInteger(config.indexCount) || config.indexCount < 3 || config.indexCount % 3 !== 0) {
    throw new Error('collision.json の頂点数またはindex数が不正です');
  }
  const verticesUrl = new URL(config.verticesUrl, jsonUrl).href;
  const indicesUrl = new URL(config.indicesUrl, jsonUrl).href;
  const [vertexResponse, indexResponse] = await Promise.all([
    fetchChecked(verticesUrl, 'collision vertices', signal),
    fetchChecked(indicesUrl, 'collision indices', signal),
  ]);
  const [vertexBuffer, indexBuffer] = await Promise.all([vertexResponse.arrayBuffer(), indexResponse.arrayBuffer()]);
  const vertices = littleEndianFloats(vertexBuffer);
  const indices = littleEndianIndices(indexBuffer);
  if (vertices.length !== config.vertexCount * 3) throw new Error(`collision頂点数が不一致です: expected ${config.vertexCount * 3}, got ${vertices.length}`);
  if (indices.length !== config.indexCount) throw new Error(`collision index数が不一致です: expected ${config.indexCount}, got ${indices.length}`);
  for (let i = 0; i < vertices.length; i += 1) if (!Number.isFinite(vertices[i])) throw new Error(`collision頂点 ${Math.floor(i / 3)} に有限でない値があります`);
  for (let i = 0; i < indices.length; i += 1) if (indices[i] >= config.vertexCount) throw new Error(`collision index ${i} が頂点数を超えています`);
  return { config, vertices, indices, sourceUrl: jsonUrl };
}

export async function loadAssetBundle({ signal, onProgress = () => {} } = {}) {
  const required = [
    ['街の表示', 'bistro/city.glb', (url) => loadGltf(url, 'city.glb', signal)],
    ['市街地サーキット', 'bistro/course-d36.json', (url) => loadJson(url, 'course-d36.json', signal)],
    ['食品の表面', 'food/food-atlas-d34.png', (url) => new TextureLoader().loadAsync(url)],
  ];
  let completed = 0;
  const loadOne = async ([label, path, load]) => {
    onProgress(`素材を読み込み中: ${label} (${completed}/${required.length})`);
    const value = await load(publicAssetUrl(path));
    completed += 1;
    onProgress(`素材を読み込み中: ${label} (${completed}/${required.length})`);
    return value;
  };

  const [city, course, texture, collision, environment] = await Promise.all([
    ...required.map(loadOne),
    loadCollision(signal),
    new HDRLoader().loadAsync(publicAssetUrl('bistro/environment.hdr')),
  ]);
  validateCourse(course);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  setFoodAtlas(texture);
  const drivers = { croissant: null, macaron: null, baguette: null, coffee: null };
  return { city, course, kart: null, drivers, collision, environment };
}
