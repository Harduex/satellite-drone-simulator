import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { DroneState, Vector3 } from '../../core/physics/types';
import type { FlightNavigationSnapshot } from '../../core/navigation/types';
import type { RecordingFrameSource } from '../RecordingFrameSource';
import type { ContactFrame, IWorldBackend } from '../backend/IWorldBackend';
import type { ParsedFpvMap } from './types';
import { dronePoseToThreeCamera, headingDegToEnuYawRad, threeToEnuVec3 } from './enuThree';
import { MeshCollider } from './MeshCollider';
import { createFpvMapRecordingFrameSource } from './FpvMapRecordingSource';
import { FpvMapLivingWorld } from './FpvMapLivingWorld';
import { optimizeStaticChunk, SharedMaterialCache } from './chunkOptimizer';

interface LoadedChunk {
  group: THREE.Group;
  sphere: THREE.Sphere;
  maxDistance: number;
}

interface ThreeRendererLike {
  domElement: HTMLCanvasElement;
  toneMapping: THREE.ToneMapping;
  toneMappingExposure: number;
  outputColorSpace: string;
  setPixelRatio(value: number): void;
  setSize(width: number, height: number, updateStyle?: boolean): void;
  render(scene: THREE.Scene, camera: THREE.Camera): void;
  dispose(): void;
}

async function createBestRenderer(): Promise<{ renderer: ThreeRendererLike; isWebGPU: boolean }> {
  if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
    try {
      const webgpuMod = await import('three/webgpu');
      const WebGPURendererCtor = (webgpuMod as unknown as {
        WebGPURenderer?: new (opts: { antialias?: boolean }) => ThreeRendererLike & { init: () => Promise<void> };
      }).WebGPURenderer;
      if (WebGPURendererCtor) {
        const gpuRenderer = new WebGPURendererCtor({ antialias: true });
        await gpuRenderer.init();
        return { renderer: gpuRenderer, isWebGPU: true };
      }
    } catch {
      // Fall back cleanly to WebGL2 below.
    }
  }

  const glRenderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  });
  return { renderer: glRenderer, isWebGPU: false };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function sanitizeGlbTextures(root: THREE.Object3D, maxDim = 4096): void {
  const seen = new Set<THREE.Texture>();
  const clampTex = (tex: THREE.Texture | null | undefined) => {
    if (!tex || seen.has(tex)) return;
    seen.add(tex);
    const img = tex.image as { width?: number; height?: number } | undefined;
    if (!img || typeof img.width !== 'number' || typeof img.height !== 'number') return;
    if (img.width <= maxDim && img.height <= maxDim) return;
    const scale = Math.min(maxDim / img.width, maxDim / img.height);
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(img as CanvasImageSource, 0, 0, w, h);
    tex.image = canvas;
    tex.needsUpdate = true;
  };
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      for (const value of Object.values(m)) {
        if (value && typeof value === 'object' && 'isTexture' in value) {
          clampTex(value as THREE.Texture);
        }
      }
    }
  });
}

function freezeStaticSubtree(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    obj.matrixAutoUpdate = false;
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
    }
  });
}

async function loadGlb(bytes: Uint8Array): Promise<THREE.Group> {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    if (url.startsWith('blob:') || url.startsWith('data:')) return url;
    throw new Error(`Blocked external URL inside .fpvmap GLB: ${url}`);
  });
  const loader = new GLTFLoader(manager);
  loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.parseAsync(toArrayBuffer(bytes), '');
  sanitizeGlbTextures(gltf.scene);
  return gltf.scene;
}

function extractTrianglesEnu(root: THREE.Object3D): { triangles: Float32Array; minZ: number } {
  root.updateMatrixWorld(true);
  const coords: number[] = [];
  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const vc = new THREE.Vector3();
  const ea: Vector3 = { x: 0, y: 0, z: 0 };
  const eb: Vector3 = { x: 0, y: 0, z: 0 };
  const ec: Vector3 = { x: 0, y: 0, z: 0 };
  let minZ = Infinity;

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const pos = mesh.geometry.getAttribute('position');
    if (!pos) return;
    const index = mesh.geometry.getIndex();
    const matrix = mesh.matrixWorld;

    const pushTri = (i0: number, i1: number, i2: number) => {
      va.fromBufferAttribute(pos, i0).applyMatrix4(matrix);
      vb.fromBufferAttribute(pos, i1).applyMatrix4(matrix);
      vc.fromBufferAttribute(pos, i2).applyMatrix4(matrix);
      threeToEnuVec3(va, ea);
      threeToEnuVec3(vb, eb);
      threeToEnuVec3(vc, ec);
      coords.push(ea.x, ea.y, ea.z, eb.x, eb.y, eb.z, ec.x, ec.y, ec.z);
      if (ea.z < minZ) minZ = ea.z;
      if (eb.z < minZ) minZ = eb.z;
      if (ec.z < minZ) minZ = ec.z;
    };

    if (index) {
      for (let i = 0; i + 2 < index.count; i += 3) {
        pushTri(index.getX(i), index.getX(i + 1), index.getX(i + 2));
      }
    } else {
      for (let i = 0; i + 2 < pos.count; i += 3) {
        pushTri(i, i + 1, i + 2);
      }
    }
  });

  return {
    triangles: new Float32Array(coords),
    minZ: Number.isFinite(minZ) ? minZ : 0,
  };
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = mesh.material;
    const mats = Array.isArray(mat) ? mat : mat ? [mat] : [];
    for (const m of mats) {
      for (const value of Object.values(m)) {
        if (value && typeof value === 'object' && 'isTexture' in value && typeof (value as THREE.Texture).dispose === 'function') {
          (value as THREE.Texture).dispose();
        }
      }
      m.dispose();
    }
  });
}

export class FpvMapWorldBackend implements IWorldBackend {
  readonly id = 'fpvmap' as const;
  readonly parsed: ParsedFpvMap;
  readonly isWebGPU: boolean;

  private readonly container: HTMLElement;
  private readonly ownedContainer: boolean;
  private readonly renderer: ThreeRendererLike;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly collider: MeshCollider;
  private readonly chunks: LoadedChunk[];
  private readonly livingWorld: FpvMapLivingWorld;
  private readonly postRenderListeners = new Set<() => void>();
  private readonly envTextures: THREE.Texture[] = [];
  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private rafId: number | null = null;
  private lastLivingTs = 0;
  private lastDronePosEnu: Vector3 = { x: 0, y: 0, z: 0 };
  private disposed = false;
  private readonly onResize: () => void;

  private constructor(params: {
    parsed: ParsedFpvMap;
    container: HTMLElement;
    ownedContainer: boolean;
    renderer: ThreeRendererLike;
    isWebGPU: boolean;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    collider: MeshCollider;
    chunks: LoadedChunk[];
    livingWorld: FpvMapLivingWorld;
    initialSpawnEnu: Vector3;
    envTextures: THREE.Texture[];
  }) {
    this.parsed = params.parsed;
    this.container = params.container;
    this.ownedContainer = params.ownedContainer;
    this.renderer = params.renderer;
    this.isWebGPU = params.isWebGPU;
    this.scene = params.scene;
    this.camera = params.camera;
    this.collider = params.collider;
    this.chunks = params.chunks;
    this.livingWorld = params.livingWorld;
    this.lastDronePosEnu = { ...params.initialSpawnEnu };
    this.envTextures = params.envTextures;

    this.onResize = () => {
      if (this.disposed) return;
      const w = Math.max(1, this.container.clientWidth || window.innerWidth);
      const h = Math.max(1, this.container.clientHeight || window.innerHeight);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
      this.renderer.render(this.scene, this.camera);
    };
    window.addEventListener('resize', this.onResize);
    this.onResize();
  }

  static async create(parsed: ParsedFpvMap, hostContainer?: HTMLElement): Promise<FpvMapWorldBackend> {
    let container = hostContainer;
    let ownedContainer = false;
    let renderer: ThreeRendererLike | null = null;
    const scene = new THREE.Scene();
    const envTextures: THREE.Texture[] = [];

    try {
      // Parse GLBs first so corrupt archives fail cleanly before mounting any DOM or GPU context.
      const worldRoot = await loadGlb(parsed.worldGlb);
      scene.add(worldRoot);
      freezeStaticSubtree(worldRoot);

      const sharedCache = new SharedMaterialCache();
      const loadedChunks: LoadedChunk[] = [];
      for (const ch of parsed.chunks) {
        const chunkRoot = await loadGlb(ch.glb);
        const optimized = optimizeStaticChunk(chunkRoot, sharedCache, {
          disableEnvMapForMatte: parsed.chunks.length >= 8,
        });
        const displayGroup = optimized.afterMeshes > 0 ? optimized.group : chunkRoot;
        scene.add(displayGroup);
        freezeStaticSubtree(displayGroup);
        if (optimized.afterMeshes > 0) {
          chunkRoot.traverse((obj) => {
            const mesh = obj as THREE.Mesh;
            if (mesh.isMesh && mesh.geometry) mesh.geometry.dispose();
          });
        }
        const minV = new THREE.Vector3(...ch.meta.min);
        const maxV = new THREE.Vector3(...ch.meta.max);
        const center = minV.clone().add(maxV).multiplyScalar(0.5);
        const radius = minV.distanceTo(maxV) * 0.5;
        loadedChunks.push({
          group: displayGroup,
          sphere: new THREE.Sphere(center, radius),
          maxDistance: ch.meta.maxDistance ?? Infinity,
        });
      }

      let collisionRoot: THREE.Object3D = worldRoot;
      let disposeCollisionSeparately = false;
      if (parsed.collisionGlb) {
        collisionRoot = await loadGlb(parsed.collisionGlb);
        disposeCollisionSeparately = true;
      }

      const { triangles, minZ } = extractTrianglesEnu(collisionRoot);
      if (disposeCollisionSeparately) {
        disposeObject3D(collisionRoot);
      }

      if (!container) {
        container = document.createElement('div');
        container.id = 'fpvmap-container';
        Object.assign(container.style, {
          position: 'fixed',
          inset: '0',
          width: '100%',
          height: '100%',
          zIndex: '0',
          overflow: 'hidden',
          background: parsed.manifest.environment.skyColor,
        });
        document.body.appendChild(container);
        ownedContainer = true;
      }

      const created = await createBestRenderer();
      renderer = created.renderer;
      const isWebGPU = created.isWebGPU;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.0;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      const isLargeWorld = parsed.chunks.length >= 8 || triangles.length / 9 > 500_000;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isLargeWorld ? 1.5 : 2));
      Object.assign(renderer.domElement.style, {
        width: '100%',
        height: '100%',
        display: 'block',
      });
      container.appendChild(renderer.domElement);

      const env = parsed.manifest.environment;
      scene.background = new THREE.Color(env.skyColor);
      scene.fog = new THREE.Fog(env.horizonColor, env.fogNear, env.fogFar);

      const hemi = new THREE.HemisphereLight(env.skyColor, env.groundColor, env.ambientIntensity);
      scene.add(hemi);

      const sun = new THREE.DirectionalLight(env.sunColor, env.sunIntensity);
      const [sx, sy, sz] = env.sunDirection;
      sun.position.set(sx * 200, sy * 200, sz * 200);
      scene.add(sun);

      if (parsed.environmentHdr) {
        try {
          const hdrLoader = new HDRLoader();
          const hdrTex = hdrLoader.parse(toArrayBuffer(parsed.environmentHdr));
          if (hdrTex) {
            const dataTex = new THREE.DataTexture(
              hdrTex.data,
              hdrTex.width,
              hdrTex.height,
              THREE.RGBAFormat,
              hdrTex.type,
            );
            dataTex.mapping = THREE.EquirectangularReflectionMapping;
            dataTex.flipY = true;
            dataTex.minFilter = THREE.LinearFilter;
            dataTex.magFilter = THREE.LinearFilter;
            dataTex.generateMipmaps = false;
            dataTex.colorSpace = THREE.LinearSRGBColorSpace;
            dataTex.needsUpdate = true;
            scene.environment = dataTex;
            scene.background = dataTex;
            envTextures.push(dataTex);
          }
        } catch (e) {
          console.warn('Optional .fpvmap HDR environment failed to load:', e);
        }
      }

      // Provide a subtle procedural sky-to-ground equirectangular IBL so metallic & glass materials
      // reflect warm sky light instead of black when no custom environment.hdr is bundled.
      if (!scene.environment) {
        const iw = 64, ih = 32;
        const data = new Uint8Array(iw * ih * 4);
        const skyC = new THREE.Color(env.skyColor);
        const horC = new THREE.Color(env.horizonColor);
        const gndC = new THREE.Color(env.groundColor);
        const sunC = new THREE.Color(env.sunColor);
        const sunV = new THREE.Vector3(...env.sunDirection).normalize();
        const dir = new THREE.Vector3();
        const tmp = new THREE.Color();
        for (let y = 0; y < ih; y++) {
          const v = (y + 0.5) / ih;
          const phi = v * Math.PI; // 0 = zenith (+Y), PI = nadir (-Y)
          const sinP = Math.sin(phi), cosP = Math.cos(phi);
          for (let x = 0; x < iw; x++) {
            const theta = ((x + 0.5) / iw) * Math.PI * 2;
            dir.set(sinP * Math.cos(theta), cosP, sinP * Math.sin(theta));
            if (cosP >= 0) {
              tmp.copy(horC).lerp(skyC, Math.pow(cosP, 0.55));
            } else {
              tmp.copy(horC).lerp(gndC, Math.min(1, Math.pow(-cosP, 0.45)));
            }
            const sunDot = Math.max(0, dir.dot(sunV));
            if (sunDot > 0.85) {
              const s = Math.pow((sunDot - 0.85) / 0.15, 3);
              tmp.lerp(sunC, Math.min(1, s * 0.9));
            }
            const idx = (y * iw + x) * 4;
            data[idx] = Math.min(255, Math.round(tmp.r * 255));
            data[idx + 1] = Math.min(255, Math.round(tmp.g * 255));
            data[idx + 2] = Math.min(255, Math.round(tmp.b * 255));
            data[idx + 3] = 255;
          }
        }
        const skyEnv = new THREE.DataTexture(data, iw, ih, THREE.RGBAFormat);
        skyEnv.mapping = THREE.EquirectangularReflectionMapping;
        skyEnv.colorSpace = THREE.SRGBColorSpace;
        skyEnv.minFilter = THREE.LinearFilter;
        skyEnv.magFilter = THREE.LinearFilter;
        skyEnv.needsUpdate = true;
        scene.environment = skyEnv;
        envTextures.push(skyEnv);
      }

      const fallbackFloorZ = parsed.manifest.bounds ? parsed.manifest.bounds.min[1] : minZ;
      const collider = new MeshCollider(triangles, fallbackFloorZ);

      const w = Math.max(1, container.clientWidth || window.innerWidth);
      const h = Math.max(1, container.clientHeight || window.innerHeight);
      const camera = new THREE.PerspectiveCamera(75, w / h, 0.025, Math.max(1500, env.fogFar * 1.15));

      const firstSpawn = parsed.manifest.spawns[0]!;
      const initialSpawnEnu = threeToEnuVec3(
        { x: firstSpawn.position[0], y: firstSpawn.position[1], z: firstSpawn.position[2] },
        { x: 0, y: 0, z: 0 },
      );
      const livingWorld = new FpvMapLivingWorld(
        scene,
        parsed,
        initialSpawnEnu,
        (x, y, maxZ) => collider.sampleGroundHeight(x, y, maxZ),
      );

      return new FpvMapWorldBackend({
        parsed,
        container,
        ownedContainer,
        renderer,
        isWebGPU,
        scene,
        camera,
        collider,
        chunks: loadedChunks,
        livingWorld,
        initialSpawnEnu,
        envTextures,
      });
    } catch (err) {
      disposeObject3D(scene);
      for (const tex of envTextures) tex.dispose();
      if (renderer) {
        renderer.dispose();
        renderer.domElement.remove();
      }
      if (ownedContainer && container) {
        container.remove();
      }
      throw err;
    }
  }

  getSpawnEnu(spawnId?: string): { position: Vector3; yawRad: number; name: string } {
    const spawns = this.parsed.manifest.spawns;
    const spawn = (spawnId ? spawns.find((s) => s.id === spawnId) : null) ?? spawns[0]!;
    const position = threeToEnuVec3(
      { x: spawn.position[0], y: spawn.position[1], z: spawn.position[2] },
      { x: 0, y: 0, z: 0 },
    );
    const yawRad = headingDegToEnuYawRad(spawn.headingDeg);
    const label = spawns.length > 1
      ? `${this.parsed.manifest.name} — ${spawn.name}`
      : this.parsed.manifest.name;
    return { position, yawRad, name: label };
  }

  subscribeFrame(onFrame: (timestampMs: number) => void): () => void {
    let active = true;
    this.lastLivingTs = performance.now();
    const step = (ts: number) => {
      if (!active || this.disposed) return;
      onFrame(ts);
      if (!active || this.disposed) return;
      const dt = Math.max(0, Math.min(0.1, (ts - this.lastLivingTs) / 1000));
      this.lastLivingTs = ts;
      try {
        this.livingWorld.update(dt, this.lastDronePosEnu);
      } catch (err) {
        console.warn('Living world update failed:', err);
      }
      this.renderer.render(this.scene, this.camera);
      for (const listener of this.postRenderListeners) {
        listener();
      }
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
    return () => {
      active = false;
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    };
  }

  prepareContacts(
    state: DroneState,
    contactRadius: number,
    wallDt: number,
    _nowSec: number,
  ): ContactFrame {
    return this.collider.prepareContacts(state, contactRadius, wallDt);
  }

  getFallbackGroundHeight(): number {
    return this.collider.getFallbackGroundHeight();
  }

  findClearPosition(candidate: Vector3, contactRadius: number, out: Vector3): boolean {
    return this.collider.findClearPosition(candidate, contactRadius, out);
  }

  reset(): void {
    this.livingWorld.reset(this.lastDronePosEnu);
  }

  syncCamera(state: DroneState, fovDegrees: number, tiltDegrees: number): void {
    this.lastDronePosEnu.x = state.position.x;
    this.lastDronePosEnu.y = state.position.y;
    this.lastDronePosEnu.z = state.position.z;

    const aspect = this.camera.aspect || 1;
    // Match FPVCamera's horizontal-FOV semantics cleanly on vertical PerspectiveCamera.fov
    const hFovRad = (fovDegrees * Math.PI) / 180;
    const vFovDeg = (2 * Math.atan(Math.tan(hFovRad / 2) / Math.max(aspect, 0.25)) * 180) / Math.PI;
    if (Math.abs(this.camera.fov - vFovDeg) > 0.05) {
      this.camera.fov = vFovDeg;
      this.camera.updateProjectionMatrix();
    }
    dronePoseToThreeCamera(state, tiltDegrees, this.camera.position, this.camera.quaternion);

    // Distance- and frustum-cull spatial GLB chunks around the camera (zero allocations)
    if (this.chunks.length > 0) {
      this.camera.updateMatrixWorld();
      this.projScreenMatrix.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.projScreenMatrix);
      for (let i = 0; i < this.chunks.length; i++) {
        const ch = this.chunks[i]!;
        const inRange = !Number.isFinite(ch.maxDistance)
          || this.camera.position.distanceTo(ch.sphere.center) - ch.sphere.radius <= ch.maxDistance;
        ch.group.visible = inRange && this.frustum.intersectsSphere(ch.sphere);
      }
    }
  }

  updateNavigation(_state: DroneState, _timestampMs: number): FlightNavigationSnapshot | null {
    return null;
  }

  async createRecordingFrameSource(): Promise<RecordingFrameSource> {
    const { attribution, author, license, name } = this.parsed.manifest;
    const label = attribution || [name, author, license].filter(Boolean).join(' · ');
    return createFpvMapRecordingFrameSource(
      this.renderer.domElement,
      (cb) => {
        this.postRenderListeners.add(cb);
        return () => this.postRenderListeners.delete(cb);
      },
      label || undefined,
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.postRenderListeners.clear();
    window.removeEventListener('resize', this.onResize);
    this.livingWorld.dispose();
    disposeObject3D(this.scene);
    for (const tex of this.envTextures) tex.dispose();
    this.envTextures.length = 0;
    this.renderer.dispose();
    this.renderer.domElement.remove();
    if (this.ownedContainer) {
      this.container.remove();
    }
  }
}
