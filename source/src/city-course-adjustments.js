import * as THREE from 'three';

function requireValue(condition, message) {
  if (!condition) throw new Error(`City course adjustment: ${message}`);
}

function entriesFor(course) {
  const data = course?.sceneAdjustments;
  if (!data) return { id: null, entries: [] };
  requireValue(data.schemaVersion === 1 && Array.isArray(data.entries), 'unsupported schema');
  const ids = new Set();
  for (const entry of data.entries) {
    requireValue(typeof entry.id === 'string' && !ids.has(entry.id), 'duplicate/invalid component id');
    ids.add(entry.id);
    requireValue(typeof entry.materialName === 'string' && entry.materialName.length > 0, 'material identity missing');
    requireValue(entry.worldDelta?.length === 3 && entry.worldDelta.every(Number.isFinite), 'nonfinite world delta');
    requireValue(entry.sourceBounds?.length === 2 && entry.sourceBounds.every(p => p.length === 3 && p.every(Number.isFinite)), 'invalid source bounds');
    requireValue(Number.isFinite(entry.tolerance) && entry.tolerance > 0 && entry.tolerance <= .002, 'source tolerance exceeds 2 mm');
  }
  return data;
}

function validateVertices(values, indices, expectedPositions, expectedCount, bounds, tolerance, label) {
  requireValue(indices?.length === expectedCount && expectedPositions?.length === expectedCount * 3, `${label} affected count mismatch`);
  const used = new Set();
  for (let k = 0; k < indices.length; k++) {
    const index = indices[k];
    requireValue(Number.isInteger(index) && index >= 0 && index * 3 + 2 < values.length && !used.has(index), `${label} invalid/duplicate vertex index`);
    used.add(index);
    for (let axis = 0; axis < 3; axis++) {
      const actual = values[index * 3 + axis], source = expectedPositions[k * 3 + axis];
      requireValue(Number.isFinite(actual) && Number.isFinite(source), `${label} nonfinite source vertex`);
      requireValue(Math.abs(actual - source) <= tolerance, `${label} source vertex differs at ${index}`);
      requireValue(actual >= bounds[0][axis] - tolerance && actual <= bounds[1][axis] + tolerance, `${label} unrelated vertex outside component`);
    }
  }
}

/** New collision object; source vertices/indices and the on-disk source remain unchanged. */
export function applyCollisionCourseAdjustments(collision, course) {
  requireValue(collision?.vertices instanceof Float32Array && collision?.indices instanceof Uint32Array, 'Float32 vertices / Uint32 indices required');
  const data = entriesFor(course);
  if (data.entries.length) {
    requireValue(collision.vertices.length / 3 === data.sourceCollisionVertexCount
      && collision.indices.length === data.sourceCollisionIndexCount, 'source collision shape differs');
    requireValue(!collision.adjustmentsReport?.appliedIds?.length, 'collision already adjusted');
  }
  const vertices = new Float32Array(collision.vertices), touched = new Set(), moves = [];
  for (const entry of data.entries) {
    validateVertices(collision.vertices, entry.collisionVertexIndices, entry.collisionSourcePositions,
      entry.expectedCollisionMovedVertices, entry.sourceBounds, entry.tolerance, entry.id);
    for (const index of entry.collisionVertexIndices) {
      requireValue(!touched.has(index), 'components share a collision vertex'); touched.add(index);
      for (let axis = 0; axis < 3; axis++) vertices[index * 3 + axis] += entry.worldDelta[axis];
    }
    moves.push({ id: entry.id, worldDelta: [...entry.worldDelta], movedVertices: entry.collisionVertexIndices.length });
  }
  return { ...collision, vertices, indices: collision.indices,
    adjustmentsReport: { id: data.id, appliedIds: moves.map(m => m.id), movedVertices: touched.size, moves, sourceCloned: true } };
}

/** Translate exactly the identified display components and their cloned collision vertices. */
export function applyCityCourseAdjustments({ city, collision, course }) {
  const data = entriesFor(course), adjustedCollision = applyCollisionCourseAdjustments(collision, course);
  const root = city?.scene ?? city;
  requireValue(root?.isObject3D, 'loaded city scene required');
  root.updateMatrixWorld(true);
  const plans = [];
  for (const entry of data.entries) {
    const candidates = [];
    root.traverse(object => {
      if (!object.isMesh || !object.geometry?.getAttribute('position')) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      if (!materials.some(m => m?.name === entry.materialName)) return;
      const position = object.geometry.getAttribute('position');
      if (position.count !== entry.visualPositionCount) return;
      let matches = true;
      const v = new THREE.Vector3();
      for (let k = 0; k < entry.visualVertexIndices.length && matches; k++) {
        const index = entry.visualVertexIndices[k];
        if (!Number.isInteger(index) || index < 0 || index >= position.count) { matches = false; break; }
        v.fromBufferAttribute(position, index).applyMatrix4(object.matrixWorld);
        for (let axis = 0; axis < 3; axis++) if (Math.abs(v.getComponent(axis) - entry.visualSourcePositions[k * 3 + axis]) > entry.tolerance) matches = false;
      }
      if (matches) candidates.push(object);
    });
    requireValue(candidates.length === 1, `${entry.id}: expected one exact material/component mesh, found ${candidates.length}`);
    requireValue(entry.visualVertexIndices.length === entry.expectedVisualMovedVertices, 'display affected count mismatch');
    const object = candidates[0], inverse = object.matrixWorld.clone().invert();
    const localDelta = new THREE.Vector3(...entry.worldDelta).applyMatrix4(inverse)
      .sub(new THREE.Vector3().applyMatrix4(inverse));
    plans.push({ entry, object, localDelta });
  }
  const cloned = new Map(), visualMoves = [];
  for (const { entry, object, localDelta } of plans) {
    if (!cloned.has(object)) {
      const copy = object.geometry.clone(); cloned.set(object, copy); object.geometry = copy;
    }
    const geometry = cloned.get(object), position = geometry.getAttribute('position');
    for (const index of entry.visualVertexIndices) position.setXYZ(index,
      position.getX(index) + localDelta.x, position.getY(index) + localDelta.y, position.getZ(index) + localDelta.z);
    position.needsUpdate = true; geometry.computeBoundingBox(); geometry.computeBoundingSphere();
    visualMoves.push({ id: entry.id, materialName: entry.materialName, movedVertices: entry.visualVertexIndices.length,
      worldDelta: [...entry.worldDelta], localDelta: localDelta.toArray(), clonedGeometry: true });
  }
  return { city, collision: adjustedCollision, report: { id: data.id, collision: adjustedCollision.adjustmentsReport, visualMoves,
    originalFilesUnchanged: true, normalsUVAndMaterialsUnchanged: true } };
}
