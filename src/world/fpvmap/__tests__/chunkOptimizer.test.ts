import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { SharedMaterialCache, optimizeStaticChunk } from '../chunkOptimizer';

function createTestMesh(
  color: number,
  position: [number, number, number] = [0, 0, 0],
  options: { metalness?: number; roughness?: number; alphaTest?: number; transparent?: boolean } = {},
): THREE.Mesh {
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshStandardMaterial({
    color,
    metalness: options.metalness ?? 0.5,
    roughness: options.roughness ?? 0.5,
    alphaTest: options.alphaTest ?? 0,
    transparent: options.transparent ?? false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(...position);
  mesh.updateMatrixWorld(true);
  return mesh;
}

function createTestTexture(width = 16, height = 16, color = 0xff0000): THREE.DataTexture {
  const data = new Uint8Array(width * height * 4);
  const r = (color >> 16) & 0xff;
  const g = (color >> 8) & 0xff;
  const b = color & 0xff;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  texture.needsUpdate = true;
  return texture;
}

describe('SharedMaterialCache', () => {
  let cache: SharedMaterialCache;

  beforeEach(() => {
    cache = new SharedMaterialCache();
  });

  afterEach(() => {
    cache.dispose();
  });

  it('returns same texture for identical content signature', () => {
    const tex1 = createTestTexture();
    const tex2 = createTestTexture(); // Same dimensions/content

    const cached1 = cache.getOrCreate(tex1);
    const cached2 = cache.getOrCreate(tex2);

    expect(cached1).toBe(cached2);
    expect(cache.size).toBe(1);
  });

  it('stores different textures separately', () => {
    const tex1 = createTestTexture(16, 16, 0xff0000);
    const tex2 = createTestTexture(32, 32, 0x00ff00);

    const cached1 = cache.getOrCreate(tex1);
    const cached2 = cache.getOrCreate(tex2);

    expect(cached1).not.toBe(cached2);
    expect(cache.size).toBe(2);
  });

  it('disposes all textures on dispose()', () => {
    const tex1 = createTestTexture(16, 16, 0xff0000);
    const tex2 = createTestTexture(16, 16, 0x00ff00); // Different color = different signature

    cache.getOrCreate(tex1);
    cache.getOrCreate(tex2);
    expect(cache.size).toBe(2);

    cache.dispose();
    expect(cache.size).toBe(0);
  });
});

describe('optimizeStaticChunk', () => {
  let root: THREE.Group;

  beforeEach(() => {
    root = new THREE.Group();
  });

  afterEach(() => {
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (obj.material instanceof THREE.Material) {
          obj.material.dispose();
        } else if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        }
      }
    });
  });

  it('merges 4 meshes sharing material into 1 draw call', () => {
    // Create 4 meshes with identical material
    const mesh1 = createTestMesh(0xff0000, [0, 0, 0]);
    const mesh2 = createTestMesh(0xff0000, [2, 0, 0]);
    const mesh3 = createTestMesh(0xff0000, [0, 2, 0]);
    const mesh4 = createTestMesh(0xff0000, [2, 2, 0]);

    root.add(mesh1, mesh2, mesh3, mesh4);

    const result = optimizeStaticChunk(root);

    expect(result.beforeMeshes).toBe(4);
    expect(result.afterMeshes).toBe(1);
    expect(result.group.children.length).toBe(1);
    expect(result.group.children[0]).toBeInstanceOf(THREE.Mesh);
  });

  it('keeps meshes with different colors separate', () => {
    const mesh1 = createTestMesh(0xff0000, [0, 0, 0]);
    const mesh2 = createTestMesh(0x00ff00, [2, 0, 0]);
    const mesh3 = createTestMesh(0x0000ff, [0, 2, 0]);

    root.add(mesh1, mesh2, mesh3);

    const result = optimizeStaticChunk(root);

    expect(result.beforeMeshes).toBe(3);
    expect(result.afterMeshes).toBe(3);
    expect(result.group.children.length).toBe(3);
  });

  it('keeps meshes with different alphaTest separate', () => {
    const mesh1 = createTestMesh(0xff0000, [0, 0, 0], { alphaTest: 0 });
    const mesh2 = createTestMesh(0xff0000, [2, 0, 0], { alphaTest: 0.5 });

    root.add(mesh1, mesh2);

    const result = optimizeStaticChunk(root);

    expect(result.beforeMeshes).toBe(2);
    expect(result.afterMeshes).toBe(2);
    expect(result.group.children.length).toBe(2);
  });

  it('sets matrixAutoUpdate=false, disables shadows, enables frustumCulled on merged meshes', () => {
    const mesh1 = createTestMesh(0xff0000, [0, 0, 0]);
    const mesh2 = createTestMesh(0xff0000, [2, 0, 0]);

    root.add(mesh1, mesh2);

    const result = optimizeStaticChunk(root);

    expect(result.afterMeshes).toBe(1);
    const mergedMesh = result.group.children[0] as THREE.Mesh;
    expect(mergedMesh.matrixAutoUpdate).toBe(false);
    expect(mergedMesh.castShadow).toBe(false);
    expect(mergedMesh.receiveShadow).toBe(false);
    expect(mergedMesh.frustumCulled).toBe(true);
  });

  it('disables envMap on matte materials when option enabled', () => {
    // Matte material: metalness < 0.1 && roughness > 0.65
    const mesh1 = createTestMesh(0xff0000, [0, 0, 0], { metalness: 0.0, roughness: 0.8 });
    const mesh2 = createTestMesh(0xff0000, [2, 0, 0], { metalness: 0.0, roughness: 0.8 });

    root.add(mesh1, mesh2);

    const result = optimizeStaticChunk(root, undefined, { disableEnvMapForMatte: true });

    expect(result.afterMeshes).toBe(1);
    const mergedMesh = result.group.children[0] as THREE.Mesh;
    const material = mergedMesh.material as THREE.MeshStandardMaterial;
    expect(material.envMapIntensity).toBe(0);
  });

  it('does not disable envMap on non-matte materials', () => {
    // Non-matte material: metalness >= 0.1 or roughness <= 0.65
    const mesh1 = createTestMesh(0xff0000, [0, 0, 0], { metalness: 0.5, roughness: 0.5 });
    const mesh2 = createTestMesh(0xff0000, [2, 0, 0], { metalness: 0.5, roughness: 0.5 });

    root.add(mesh1, mesh2);

    const result = optimizeStaticChunk(root, undefined, { disableEnvMapForMatte: true });

    expect(result.afterMeshes).toBe(1);
    const mergedMesh = result.group.children[0] as THREE.Mesh;
    const material = mergedMesh.material as THREE.MeshStandardMaterial;
    // Default envMapIntensity is 1
    expect(material.envMapIntensity).toBe(1);
  });

  it('handles meshes with textures and deduplicates via cache', () => {
    const cache = new SharedMaterialCache();

    const mesh1 = createTestMesh(0xff0000, [0, 0, 0]);
    const mesh2 = createTestMesh(0xff0000, [2, 0, 0]);

    // Add same texture to both materials (create separate instances with same content)
    (mesh1.material as THREE.MeshStandardMaterial).map = createTestTexture();
    (mesh2.material as THREE.MeshStandardMaterial).map = createTestTexture();

    root.add(mesh1, mesh2);

    const result = optimizeStaticChunk(root, cache);

    expect(result.afterMeshes).toBe(1);
    expect(cache.size).toBe(1);

    cache.dispose();
  });

  it('preserves geometry attributes (position, normal, uv) and drops others', () => {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    // Add extra attribute
    geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(24 * 3), 3));
    geometry.setAttribute('tangent', new THREE.BufferAttribute(new Float32Array(24 * 4), 4));

    const material = new THREE.MeshStandardMaterial({ color: 0xff0000 });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(0, 0, 0);
    mesh.updateMatrixWorld(true);

    root.add(mesh);

    const result = optimizeStaticChunk(root);

    expect(result.afterMeshes).toBe(1);
    const mergedMesh = result.group.children[0] as THREE.Mesh;
    const geom = mergedMesh.geometry;

    expect(geom.attributes.position).toBeDefined();
    expect(geom.attributes.normal).toBeDefined();
    expect(geom.attributes.uv).toBeDefined();
    expect(geom.attributes.color).toBeUndefined();
    expect(geom.attributes.tangent).toBeUndefined();
  });

  it('computes vertex normals if missing but uv exists', () => {
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array([
      0, 0, 0,
      1, 0, 0,
      0, 1, 0,
    ]);
    const uvs = new Float32Array([
      0, 0,
      1, 0,
      0, 1,
    ]);
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    // No normal attribute

    const material = new THREE.MeshStandardMaterial({ color: 0xff0000 });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.updateMatrixWorld(true);

    root.add(mesh);

    const result = optimizeStaticChunk(root);

    expect(result.afterMeshes).toBe(1);
    const mergedMesh = result.group.children[0] as THREE.Mesh;
    expect(mergedMesh.geometry.attributes.normal).toBeDefined();
  });
});