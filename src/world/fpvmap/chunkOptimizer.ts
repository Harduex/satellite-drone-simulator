import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Fast content signature for a texture image to enable deduplication.
 * Uses dimensions + byteLength + data hash (for DataTexture).
 * Does NOT use texture UUID - purely content-based for deduplication.
 * Works in both browser and Node.js environments.
 */
function textureSignature(texture: THREE.Texture): string | null {
  const img = texture.image;
  if (!img) return null;

  const width = (img as { width?: number }).width ?? 0;
  const height = (img as { height?: number }).height ?? 0;
  const imgData = (img as { data?: Uint8Array | ArrayBuffer }).data;
  // Only content-deduplicate textures with readable raw byte buffers (DataTexture).
  // HTMLImageElement / ImageBitmap lack raw bytes and must NOT collide by dimensions alone.
  if (imgData instanceof Uint8Array) {
    const len = imgData.length;
    if (len === 0) return null;
    return `u8:${width}x${height}:${len}:${imgData[0]},${imgData[len >> 1]},${imgData[len - 1]}`;
  }
  if (imgData instanceof ArrayBuffer) {
    const view = new Uint8Array(imgData);
    const len = view.length;
    if (len === 0) return null;
    return `ab:${width}x${height}:${len}:${view[0]},${view[len >> 1]},${view[len - 1]}`;
  }
  return null;
}

/**
 * Cache for sharing texture instances across chunks.
 * Keyed by fast content signature so duplicate textures reuse one GPU Texture.
 */
export class SharedMaterialCache {
  private readonly cache = new Map<string, THREE.Texture>();

  /**
   * Get or create a cached texture by content signature.
   * Returns the cached texture if found, otherwise stores and returns the provided texture.
   */
  getOrCreate(texture: THREE.Texture): THREE.Texture {
    const sig = textureSignature(texture);
    if (!sig) return texture;
    const existing = this.cache.get(sig);
    if (existing) {
      if (existing !== texture) texture.dispose();
      return existing;
    }
    this.cache.set(sig, texture);
    return texture;
  }

  /**
   * Dispose all cached textures and clear the cache.
   */
  dispose(): void {
    for (const texture of this.cache.values()) {
      texture.dispose();
    }
    this.cache.clear();
  }

  /** Number of cached textures. */
  get size(): number {
    return this.cache.size;
  }
}

/**
 * Material key for grouping meshes that can be merged.
 * Includes all properties that affect the visual result.
 */
interface MaterialKey {
  color: number;
  opacity: number;
  alphaTest: number;
  transparent: boolean;
  side: THREE.Side;
  mapId: string | null;
  metalness: number;
  roughness: number;
}

/**
 * Generate a material key for grouping.
 */
function getMaterialKey(material: THREE.MeshStandardMaterial, cache?: SharedMaterialCache): MaterialKey {
  let mapId: string | null = null;
  if (material.map) {
    const tex = cache ? cache.getOrCreate(material.map) : material.map;
    if (tex !== material.map) material.map = tex;
    mapId = tex.uuid;
  }
  return {
    color: material.color.getHex(),
    opacity: material.opacity,
    alphaTest: material.alphaTest,
    transparent: material.transparent,
    side: material.side,
    mapId,
    metalness: material.metalness,
    roughness: material.roughness,
  };
}

/**
 * Convert material key to a string for Map keying.
 */
function materialKeyToString(key: MaterialKey): string {
  return `${key.color}:${key.opacity}:${key.alphaTest}:${key.transparent}:${key.side}:${key.mapId ?? 'none'}:${key.metalness}:${key.roughness}`;
}

/**
 * Ensure geometry has required attributes and is non-indexed.
 */
function prepareGeometry(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const geom = geometry.clone();

  // Ensure normal attribute exists
  if (!geom.attributes.normal) {
    if (geom.attributes.uv) {
      geom.computeVertexNormals();
    } else {
      // Create dummy normals if no UVs either
      const position = geom.attributes.position;
      if (position) {
        const count = position.count;
        const normals = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
          normals[i * 3 + 1] = 1; // Up vector as default
        }
        geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
      }
    }
  }

  // Keep only position, normal, uv
  const allowedAttributes = new Set(['position', 'normal', 'uv']);
  for (const name of Object.keys(geom.attributes)) {
    if (!allowedAttributes.has(name)) {
      geom.deleteAttribute(name);
    }
  }

  // Convert to non-indexed for consistent merging
  if (geom.index) {
    return geom.toNonIndexed();
  }
  return geom;
}

/**
 * Check if a material is "matte" (low metalness, high roughness).
 */
function isMatteMaterial(material: THREE.MeshStandardMaterial): boolean {
  return material.metalness < 0.1 && material.roughness > 0.65;
}

/**
 * Optimize a static Three.js chunk at load time.
 * Merges meshes sharing the same material, deduplicates textures, and prepares for efficient rendering.
 */
export function optimizeStaticChunk(
  root: THREE.Object3D,
  cache?: SharedMaterialCache,
  options?: { disableEnvMapForMatte?: boolean },
): { beforeMeshes: number; afterMeshes: number; group: THREE.Group } {
  root.updateMatrixWorld(true);

  const meshes: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      meshes.push(obj);
    }
  });

  const beforeMeshes = meshes.length;

  // Group meshes by material key
  const groups = new Map<string, { meshes: THREE.Mesh[]; material: THREE.MeshStandardMaterial; key: MaterialKey }>();

  for (const mesh of meshes) {
    const material = mesh.material as THREE.MeshStandardMaterial;
    if (!material || !(material instanceof THREE.MeshStandardMaterial)) {
      continue; // Skip non-standard materials
    }

    const key = getMaterialKey(material, cache);
    const keyStr = materialKeyToString(key);

    let group = groups.get(keyStr);
    if (!group) {
      group = { meshes: [], material, key };
      groups.set(keyStr, group);
    }
    group.meshes.push(mesh);
  }

  const resultGroup = new THREE.Group();
  let afterMeshes = 0;

  for (const group of groups.values()) {
    const { meshes: groupMeshes, material } = group;

    if (groupMeshes.length === 1) {
      // Single mesh - just prepare and add
      const mesh = groupMeshes[0]!;
      const geom = prepareGeometry(mesh.geometry);
      geom.applyMatrix4(mesh.matrixWorld);
      if (options?.disableEnvMapForMatte && isMatteMaterial(material)) {
        material.envMapIntensity = 0;
      }

      const newMesh = new THREE.Mesh(geom, material);
      newMesh.matrixAutoUpdate = false;
      newMesh.castShadow = false;
      newMesh.receiveShadow = false;
      newMesh.frustumCulled = true;
      resultGroup.add(newMesh);
      afterMeshes++;
    } else {
      // Multiple meshes - merge geometries
      const geometries: THREE.BufferGeometry[] = [];
      for (const mesh of groupMeshes) {
        const geom = prepareGeometry(mesh.geometry);
        geom.applyMatrix4(mesh.matrixWorld);
        geometries.push(geom);
      }

      const mergedGeom = mergeGeometries(geometries, false);
      if (mergedGeom) {
        // Apply matte optimization if enabled
        const mat = material.clone();
        if (options?.disableEnvMapForMatte && isMatteMaterial(material)) {
          mat.envMapIntensity = 0;
        }

        const newMesh = new THREE.Mesh(mergedGeom, mat);
        newMesh.matrixAutoUpdate = false;
        newMesh.castShadow = false;
        newMesh.receiveShadow = false;
        newMesh.frustumCulled = true;
        resultGroup.add(newMesh);
        afterMeshes++;

        // Dispose intermediate geometries
        for (const geom of geometries) {
          geom.dispose();
        }
      } else {
        // Fallback: add individually if merge fails
        for (const mesh of groupMeshes) {
          const geom = prepareGeometry(mesh.geometry);
          geom.applyMatrix4(mesh.matrixWorld);
          const newMesh = new THREE.Mesh(geom, material);
          newMesh.matrixAutoUpdate = false;
          newMesh.castShadow = false;
          newMesh.receiveShadow = false;
          newMesh.frustumCulled = true;
          resultGroup.add(newMesh);
          afterMeshes++;
        }
      }
    }
  }

  return { beforeMeshes, afterMeshes, group: resultGroup };
}