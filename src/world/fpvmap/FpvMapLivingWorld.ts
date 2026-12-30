import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { TrafficSimulation } from '../../traffic/TrafficSimulation';
import { buildRoadGraph } from '../../traffic/RoadGraph';
import { generateParkedCars, type ParkedCar } from '../../traffic/ParkedCars';
import { TRAFFIC } from '../../traffic/TrafficConfig';
import type { Point3, RoadSegment } from '../../traffic/TrafficTypes';
import { PedestrianSimulation } from '../../pedestrians/PedestrianSimulation';
import { PEDESTRIANS } from '../../pedestrians/PedestrianConfig';
import type { WalkingEdge, WalkingGraph } from '../../pedestrians/PedestrianTypes';
import { BirdSimulation } from '../../birds/BirdSimulation';
import { BIRDS_CONFIG, SPECIES_CONFIGS } from '../../birds/BirdConfig';
import type { BirdSpecies } from '../../birds/BirdTypes';
import { interpolatePose } from '../traffic/TrafficRenderer';
import { useStore } from '../../store';
import { enuToThreeVec3, threeToEnuVec3 } from './enuThree';
import type { FpvMapPathSegment, FpvMapRoadSegment, FpvMapTree, ParsedFpvMap } from './types';
import {
  pickRocketboxClipName,
  pickRocketboxTemplateIndex,
  ROCKETBOX_ANIMATION_FILES,
  ROCKETBOX_PEDESTRIANS,
  stripRocketboxRootMotion,
  type RocketboxSkeleton,
} from './rocketboxPedestrians';
import { REALISTIC_CARS } from './realisticCars';
import {
  ActorGroundResolver,
  computeRoadSlopePitch,
  updateActorGround,
  type GroundTrackerState,
} from './actorGround';
import type { MovingVehicleHazard } from '../../traffic/environmentHazards';

const TREE_PALETTE = ['#3d6636', '#4a753d', '#2f542d', '#5d7c3a', '#6d7a36', '#8a7638'];

interface LoadedModelTemplate {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
}

interface ActiveActor {
  root: THREE.Object3D;
  mixer?: THREE.AnimationMixer;
  action?: THREE.AnimationAction;
  clipName?: string;
  templateIndex?: number;
  ground: GroundTrackerState;
  smoothedPitch?: number;
  smoothedHeading?: number;
  reactOffsetX?: number;
  reactOffsetY?: number;
  reactDuckScaleY?: number;
  anchorX?: number;
  anchorY?: number;
}

const Z_UP_X_FORWARD_TO_THREE_QUAT = new THREE.Quaternion().setFromRotationMatrix(
  new THREE.Matrix4().makeBasis(
    new THREE.Vector3(0, 0, 1), // local +X (front) -> Three +Z (front)
    new THREE.Vector3(1, 0, 0), // local +Y (side)  -> Three +X (side)
    new THREE.Vector3(0, 1, 0), // local +Z (up)    -> Three +Y (up)
  ),
);

/**
 * Normalizes a loaded traffic car GLB into a wrapper Group that is strictly:
 * - Y-up, +Z-forward (matching actor.root.rotation.set(0, Math.PI - pose.heading, 0))
 * - Scaled to targetLength along Z
 * - Grounded with min.y === 0 (tires flush on road surface)
 *
 * Handles both Kenney (Y-up, +Z-forward) and custom Blender (Z-up, +X-forward) car GLBs.
 */
export function normalizeCarModel(
  scene: THREE.Object3D,
  targetLength: number,
  forwardSign: 1 | -1 = 1,
): THREE.Group {
  const wrapper = new THREE.Group();
  scene.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(scene);
  const rawSize = new THREE.Vector3();
  rawBox.getSize(rawSize);

  const isZUpXForward = rawSize.x > rawSize.z && rawSize.z < rawSize.y;
  const nativeLen = Math.max(rawSize.x, rawSize.z, 0.1);
  scene.scale.setScalar(targetLength / nativeLen);
  if (isZUpXForward) {
    scene.quaternion.copy(Z_UP_X_FORWARD_TO_THREE_QUAT);
  } else if (forwardSign === -1) {
    scene.rotation.y = Math.PI;
  }
  scene.updateMatrixWorld(true);
  const scaledBox = new THREE.Box3().setFromObject(scene);
  scene.position.y -= scaledBox.min.y;
  wrapper.add(scene);
  return wrapper;
}

/**
 * Computes a pedestrian dodge offset & facing angle when the drone buzzes close.
 * Returns null when the drone is outside the reaction radius.
 */
export function computePedestrianDroneReaction(
  pedX: number,
  pedY: number,
  pedZ: number,
  droneX: number,
  droneY: number,
  droneZ: number,
  radius = 14,
): { offsetX: number; offsetY: number; heading: number; duckScaleY: number } | null {
  const dx = pedX - droneX;
  const dy = pedY - droneY;
  const dz = pedZ - droneZ;
  const distSq = dx * dx + dy * dy + dz * dz;
  if (distSq > radius * radius || distSq < 0.001) return null;
  const dist = Math.sqrt(distSq);
  const strength = 1 - dist / radius;
  const hDist = Math.hypot(dx, dy) || 1;
  const dodge = strength * 1.4;
  return {
    offsetX: (dx / hDist) * dodge,
    offsetY: (dy / hDist) * dodge,
    heading: Math.atan2(-dx, -dy), // Face the approaching drone
    duckScaleY: 1 - strength * 0.16,
  };
}

export function buildEnuRoadSegments(roads: readonly FpvMapRoadSegment[]): RoadSegment[] {
  const segments: RoadSegment[] = [];
  for (const r of roads) {
    if (r.points.length < 2) continue;
    const pts: Point3[] = r.points.map(([x, y, z]) =>
      threeToEnuVec3({ x, y, z }, { x: 0, y: 0, z: 0 }),
    );
    segments.push({
      id: r.id,
      points: pts,
      roadClass: r.roadClass ?? 'secondary',
      oneway: r.oneway ?? 0,
      bridge: false,
      layer: 0,
    });
  }
  return segments;
}

export function buildEnuWalkingGraph(paths: readonly FpvMapPathSegment[]): WalkingGraph {
  const edges = new Map<string, WalkingEdge>();
  const nodes = new Map<string, Point3[]>();
  const pointKey = (pt: Point3): string => {
    const ix = Math.floor(pt.x);
    const iy = Math.floor(pt.y);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const other of nodes.get(`${ix + dx},${iy + dy}`) ?? []) {
          if (Math.hypot(pt.x - other.x, pt.y - other.y) < 1.0) {
            return `${other.x.toFixed(2)},${other.y.toFixed(2)}`;
          }
        }
      }
    }
    const key = `${ix},${iy}`;
    let cell = nodes.get(key);
    if (!cell) { cell = []; nodes.set(key, cell); }
    cell.push(pt);
    return `${pt.x.toFixed(2)},${pt.y.toFixed(2)}`;
  };

  for (const path of paths) {
    if (path.points.length < 2) continue;
    const pts = path.points.map(([x, y, z]) =>
      threeToEnuVec3({ x, y, z }, { x: 0, y: 0, z: 0 }),
    );
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length < 0.8) continue;
      for (const dir of [1, -1] as const) {
        const from = dir === 1 ? a : b;
        const to = dir === 1 ? b : a;
        const start = pointKey(from);
        const end = pointKey(to);
        const id = `${start}>${end}`;
        if (edges.has(id) || edges.size >= PEDESTRIANS.edges * 4) continue;
        edges.set(id, {
          id,
          start,
          end,
          length,
          pathClass: 'footway',
          bridge: false,
          layer: 0,
          points: [from, to],
          outgoing: [],
        });
      }
    }
  }

  const starts = new Map<string, WalkingEdge[]>();
  for (const e of edges.values()) {
    let list = starts.get(e.start);
    if (!list) { list = []; starts.set(e.start, list); }
    list.push(e);
  }
  for (const e of edges.values()) {
    const outgoing = (starts.get(e.end) ?? [])
      .filter((next) => next.end !== e.start)
      .map((next) => next.id);
    // Allow pedestrians to turn around on isolated/dead-end walkway segments instead of despawning.
    e.outgoing = outgoing.length > 0
      ? outgoing
      : (starts.get(e.end) ?? []).map((next) => next.id);
  }
  return { edges };
}

export function createInstancedTreesGroup(trees: readonly FpvMapTree[]): THREE.Group | null {
  if (trees.length === 0) return null;
  const group = new THREE.Group();
  group.name = 'FpvMapTrees';

  const trunkGeo = new THREE.CylinderGeometry(0.14, 0.24, 1, 6);
  trunkGeo.translate(0, 0.5, 0);
  const trunkMat = new THREE.MeshStandardMaterial({
    color: '#4c3a2b',
    roughness: 0.92,
    metalness: 0.0,
  });

  const crownGeo = new THREE.IcosahedronGeometry(1, 1);
  const crownMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.88,
    metalness: 0.0,
  });

  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);
  const crowns = new THREE.InstancedMesh(crownGeo, crownMat, trees.length);
  trunks.frustumCulled = false;
  crowns.frustumCulled = false;

  const mat = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const color = new THREE.Color();

  for (let i = 0; i < trees.length; i++) {
    const t = trees[i]!;
    const trunkH = Math.max(1.2, t.height * 0.42);
    const crownR = Math.max(1.0, t.radius);
    const crownH = Math.max(1.4, t.height * 0.64);
    const yaw = ((t.x * 13.7 + t.z * 7.3) % (Math.PI * 2));
    quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);

    pos.set(t.x, t.y, t.z);
    scale.set(Math.max(0.7, crownR * 0.32), trunkH, Math.max(0.7, crownR * 0.32));
    mat.compose(pos, quat, scale);
    trunks.setMatrixAt(i, mat);

    pos.set(t.x, t.y + trunkH + crownH * 0.38, t.z);
    scale.set(crownR, crownH * 0.58, crownR);
    mat.compose(pos, quat, scale);
    crowns.setMatrixAt(i, mat);

    const paletteIdx = Math.abs(Math.floor((t.kind ?? 0) + i * 7)) % TREE_PALETTE.length;
    color.set(TREE_PALETTE[paletteIdx]!);
    crowns.setColorAt(i, color);
  }

  trunks.instanceMatrix.needsUpdate = true;
  crowns.instanceMatrix.needsUpdate = true;
  if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;

  group.add(trunks, crowns);
  return group;
}

function disposeGroup(root: THREE.Object3D): void {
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

export class FpvMapLivingWorld {
  private readonly root = new THREE.Group();
  private readonly loader = new GLTFLoader();
  private readonly trafficSim: TrafficSimulation | null = null;
  private readonly pedSim: PedestrianSimulation | null = null;
  private readonly birdSim: BirdSimulation | null = null;

  private readonly carTemplates = new Map<number, LoadedModelTemplate>();
  private readonly pedTemplates = new Map<number, LoadedModelTemplate>();
  private readonly birdTemplates = new Map<BirdSpecies, LoadedModelTemplate>();
  private readonly loadingPromises = new Set<string>();

  private readonly carActors = new Map<number, ActiveActor>();
  private readonly parkedCarActors = new Map<string, ActiveActor>();
  private parkedCars: ParkedCar[] = [];
  private readonly pedActors = new Map<number, ActiveActor>();
  private readonly birdActors = new Map<number, ActiveActor>();
  private readonly groundResolver: ActorGroundResolver;

  private readonly roadSegments: RoadSegment[] = [];
  private lastRoadGraphCenter: Point3 = { x: Infinity, y: Infinity, z: 0 };
  private lastLifeCenter: Point3 = { x: Infinity, y: Infinity, z: 0 };
  private trafficAcc = 0;
  private pedAcc = 0;
  private birdAcc = 0;
  private roadTrafficEnabled: boolean;
  private pedestriansEnabled: boolean;
  private birdsEnabled: boolean;
  private readonly unsubscribeStore: () => void;
  private disposed = false;

  private readonly scratchThree = new THREE.Vector3();

  constructor(
    private readonly scene: THREE.Scene,
    parsed: ParsedFpvMap,
    initialCenterEnu: Point3,
    sampleSurfaceHeight?: (x: number, y: number, maxZ: number) => number | null,
  ) {
    this.groundResolver = new ActorGroundResolver(sampleSurfaceHeight);
    this.loader.setMeshoptDecoder(MeshoptDecoder);
    this.root.name = 'FpvMapLivingWorld';
    this.scene.add(this.root);

    const store = useStore.getState();
    this.roadTrafficEnabled = store.roadTrafficEnabled;
    this.pedestriansEnabled = store.pedestriansEnabled;
    this.birdsEnabled = store.birdsEnabled && parsed.manifest.life.birds;

    // 1. Instanced trees
    const treesGroup = createInstancedTreesGroup(parsed.trees);
    if (treesGroup) {
      this.root.add(treesGroup);
    }

    // 2. Road traffic
    if (parsed.roads.length > 0) {
      this.roadSegments = buildEnuRoadSegments(parsed.roads);
      this.trafficSim = new TrafficSimulation(42);
      this.rebuildRoadGraph(initialCenterEnu);
      this.trafficSim.reset(initialCenterEnu);
      this.preloadCarTemplates();
    }

    // 3. Pedestrians
    if (parsed.paths.length > 0) {
      const walkGraph = buildEnuWalkingGraph(parsed.paths);
      if (walkGraph.edges.size > 0) {
        this.pedSim = new PedestrianSimulation();
        this.pedSim.reset(initialCenterEnu);
        this.pedSim.setGraph(walkGraph);
        this.preloadPedTemplates();
      }
    }

    // 4. Birds
    if (parsed.manifest.life.birds) {
      this.birdSim = new BirdSimulation();
      this.birdSim.spawnFlocks(initialCenterEnu);
      this.preloadBirdTemplates();
    }

    this.lastLifeCenter = { ...initialCenterEnu };
    console.info('[FpvMapLivingWorld] initialized', {
      roads: parsed.roads.length,
      paths: parsed.paths.length,
      birds: parsed.manifest.life.birds,
      roadTrafficEnabled: this.roadTrafficEnabled,
      pedestriansEnabled: this.pedestriansEnabled,
      birdsEnabled: this.birdsEnabled,
    });

    this.unsubscribeStore = useStore.subscribe((next, prev) => {
      if (next.roadTrafficEnabled !== prev.roadTrafficEnabled) {
        this.roadTrafficEnabled = next.roadTrafficEnabled;
        if (!this.roadTrafficEnabled) {
          this.clearActors(this.carActors);
          this.clearActors(this.parkedCarActors);
        }
      }
      if (next.pedestriansEnabled !== prev.pedestriansEnabled) {
        this.pedestriansEnabled = next.pedestriansEnabled;
        if (!this.pedestriansEnabled) this.clearActors(this.pedActors);
      }
      if (next.birdsEnabled !== prev.birdsEnabled) {
        this.birdsEnabled = next.birdsEnabled && parsed.manifest.life.birds;
        if (!this.birdsEnabled) this.clearActors(this.birdActors);
      }
    });
  }

  private rebuildRoadGraph(center: Point3): void {
    if (!this.trafficSim || this.roadSegments.length === 0) return;
    const graph = buildRoadGraph(this.roadSegments, center);
    // Connect isolated/dead-end road segments back to their reverse lane so cars do not despawn.
    const starts = new Map<string, string[]>();
    for (const edge of graph.edges.values()) {
      let list = starts.get(edge.start);
      if (!list) { list = []; starts.set(edge.start, list); }
      list.push(edge.id);
    }
    for (const edge of graph.edges.values()) {
      if (edge.outgoing.length === 0) {
        edge.outgoing = starts.get(edge.end) ?? [];
      }
    }
    this.trafficSim.setGraph(graph);
    this.parkedCars = generateParkedCars([...graph.edges.values()], center, {
      radius: 350,
      maxCount: 45,
      spacing: 12,
      curbOffset: 2.2,
      modelCount: REALISTIC_CARS.length,
    });
    // Prune only far-away parked cars (> 380m) so visible curb cars stay stable during flight.
    for (const [key, actor] of this.parkedCarActors) {
      if (
        actor.anchorX !== undefined &&
        actor.anchorY !== undefined &&
        Math.hypot(actor.anchorX - center.x, actor.anchorY - center.y) > 380
      ) {
        this.root.remove(actor.root);
        this.parkedCarActors.delete(key);
      }
    }
    this.lastRoadGraphCenter = { ...center };
  }

  private preloadCarTemplates(): void {
    const base = import.meta.env.BASE_URL || '/';
    REALISTIC_CARS.forEach((asset, idx) => {
      const key = `car:${idx}`;
      if (this.loadingPromises.has(key)) return;
      this.loadingPromises.add(key);
      void this.loader.loadAsync(`${base}${asset.file}`).then((gltf) => {
        if (this.disposed) { disposeGroup(gltf.scene); return; }
        const wrapper = normalizeCarModel(gltf.scene, asset.length, asset.forwardSign);
        wrapper.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh) {
            mesh.castShadow = false;
            mesh.receiveShadow = false;
            // SkinnedMesh bind-pose bounding spheres cause edge-of-screen blinking unless disabled.
            mesh.frustumCulled = false;
          }
        });
        this.carTemplates.set(idx, { scene: wrapper, animations: gltf.animations });
      }).catch((err) => {
        console.warn(`[FpvMapLivingWorld] failed to load realistic car ${asset.name}:`, err);
      });
    });
  }

  private preloadPedTemplates(): void {
    const base = import.meta.env.BASE_URL || '/';
    const animPromises: Record<RocketboxSkeleton, Promise<THREE.AnimationClip[]>> = {
      female: this.loader.loadAsync(`${base}${ROCKETBOX_ANIMATION_FILES.female}`)
        .then((gltf) => gltf.animations.map((clip) => stripRocketboxRootMotion(clip)))
        .catch((err) => {
          console.warn('[FpvMapLivingWorld] failed to load female Rocketbox animations:', err);
          return [];
        }),
      male: this.loader.loadAsync(`${base}${ROCKETBOX_ANIMATION_FILES.male}`)
        .then((gltf) => gltf.animations.map((clip) => stripRocketboxRootMotion(clip)))
        .catch((err) => {
          console.warn('[FpvMapLivingWorld] failed to load male Rocketbox animations:', err);
          return [];
        }),
    };

    ROCKETBOX_PEDESTRIANS.forEach((asset, idx) => {
      const key = `ped:${idx}`;
      if (this.loadingPromises.has(key)) return;
      this.loadingPromises.add(key);
      void Promise.all([
        this.loader.loadAsync(`${base}${asset.file}`),
        animPromises[asset.skeleton],
      ]).then(([gltf, sharedClips]) => {
        if (this.disposed) { disposeGroup(gltf.scene); return; }
        // Normalize Rocketbox avatar height to realistic meters and ground feet at y = 0.
        const wrapper = new THREE.Group();
        gltf.scene.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(gltf.scene);
        const size = new THREE.Vector3();
        box.getSize(size);
        const scale = size.y > 0.1 ? asset.height / size.y : 1;
        gltf.scene.scale.setScalar(scale);
        gltf.scene.updateMatrixWorld(true);
        const scaledBox = new THREE.Box3().setFromObject(gltf.scene);
        gltf.scene.position.y -= scaledBox.min.y;
        wrapper.add(gltf.scene);
        // Disable shadow flags & ensure doubleSided off where unneeded for fast crowd rendering.
        wrapper.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh) {
            mesh.castShadow = false;
            mesh.receiveShadow = false;
            // SkinnedMesh bind-pose bounding spheres cause edge-of-screen blinking unless disabled.
            mesh.frustumCulled = false;
          }
        });
        this.pedTemplates.set(idx, {
          scene: wrapper,
          animations: sharedClips.length > 0
            ? sharedClips
            : gltf.animations.map((clip) => stripRocketboxRootMotion(clip)),
        });
      }).catch((err) => {
        console.warn(`[FpvMapLivingWorld] failed to load Rocketbox pedestrian ${asset.name}:`, err);
      });
    });
  }

  private preloadBirdTemplates(): void {
    const base = import.meta.env.BASE_URL || '/';
    (Object.keys(SPECIES_CONFIGS) as BirdSpecies[]).forEach((species) => {
      const cfg = SPECIES_CONFIGS[species];
      const key = `bird:${species}`;
      if (this.loadingPromises.has(key)) return;
      this.loadingPromises.add(key);
      void this.loader.loadAsync(`${base}models/birds/${cfg.modelName}.glb`).then((gltf) => {
        if (this.disposed) { disposeGroup(gltf.scene); return; }
        gltf.scene.scale.setScalar(cfg.scale);
        this.birdTemplates.set(species, { scene: gltf.scene, animations: gltf.animations });
      }).catch((err) => {
        console.warn(`[FpvMapLivingWorld] failed to load bird model ${cfg.modelName}:`, err);
      });
    });
  }

  private clearActors<K>(map: Map<K, ActiveActor>): void {
    for (const actor of map.values()) {
      actor.mixer?.stopAllAction();
      this.root.remove(actor.root);
    }
    map.clear();
  }

  reset(centerEnu: Point3): void {
    this.clearActors(this.carActors);
    this.clearActors(this.parkedCarActors);
    this.clearActors(this.pedActors);
    this.clearActors(this.birdActors);
    this.lastLifeCenter = { ...centerEnu };
    if (this.trafficSim) {
      this.rebuildRoadGraph(centerEnu);
      this.trafficSim.reset(centerEnu);
    }
    if (this.pedSim) {
      this.pedSim.reset(centerEnu);
    }
    if (this.birdSim) {
      this.birdSim.spawnFlocks(centerEnu);
    }
  }

  update(wallDt: number, dronePosEnu: Point3): void {
    if (this.disposed) return;
    const dt = Math.min(0.1, Math.max(0, wallDt));
    if (dt <= 0) return;

    // Only hard-reset simulations on true spawn teleports (> 900m jump).
    // Normal flight smoothly updates centers & graphs without wiping visible cars or pedestrians.
    const jumpDist = Math.hypot(dronePosEnu.x - this.lastLifeCenter.x, dronePosEnu.y - this.lastLifeCenter.y);
    if (jumpDist > 900) {
      this.lastLifeCenter = { ...dronePosEnu };
      this.clearActors(this.parkedCarActors);
      if (this.pedSim) this.pedSim.reset(dronePosEnu);
      if (this.birdSim) this.birdSim.spawnFlocks(dronePosEnu);
      if (this.trafficSim && this.roadTrafficEnabled) {
        this.rebuildRoadGraph(dronePosEnu);
        this.trafficSim.reset(dronePosEnu);
      }
    } else if (jumpDist > 250) {
      this.lastLifeCenter = { ...dronePosEnu };
      if (this.pedSim) this.pedSim.setCenter(dronePosEnu);
    }

    const pedPositions: Point3[] = this.pedSim && this.pedestriansEnabled
      ? this.pedSim.getFrames().map((f) => f.current.position)
      : [];

    // 1. Traffic
    const vehicleHazards: MovingVehicleHazard[] = [];
    if (this.trafficSim && this.roadTrafficEnabled) {
      if (Math.hypot(dronePosEnu.x - this.lastRoadGraphCenter.x, dronePosEnu.y - this.lastRoadGraphCenter.y) > TRAFFIC.refreshDistance) {
        this.rebuildRoadGraph(dronePosEnu);
      }
      this.trafficSim.setCenter(dronePosEnu);
      this.trafficSim.setEnvironmentHazards(dronePosEnu, pedPositions);
      this.trafficAcc += dt;
      while (this.trafficAcc >= TRAFFIC.step) {
        this.trafficSim.step(TRAFFIC.step);
        this.trafficAcc -= TRAFFIC.step;
      }
      const alpha = this.trafficAcc / TRAFFIC.step;
      const frames = this.trafficSim.getFrames();
      const activeIds = new Set<number>();
      const pitchAlpha = 1 - Math.exp(-8 * dt);
      for (const f of frames) {
        activeIds.add(f.id);
        vehicleHazards.push({
          position: f.current.position,
          heading: f.current.heading,
          speed: f.speed,
          length: f.length,
        });
        let actor = this.carActors.get(f.id);
        if (!actor) {
          const tplIndex = ((f.id % REALISTIC_CARS.length) + REALISTIC_CARS.length) % REALISTIC_CARS.length;
          const tpl = this.carTemplates.get(tplIndex) ?? this.carTemplates.values().next().value;
          if (!tpl) continue;
          const clone = tpl.scene.clone(true);
          this.root.add(clone);
          actor = {
            root: clone,
            templateIndex: tplIndex,
            ground: { lastGroundZ: null, smoothedZ: null, missingSec: 0 },
            smoothedPitch: 0,
          };
          this.carActors.set(f.id, actor);
        }
        const pose = interpolatePose(f.previous, f.current, alpha);
        const sampledZ = this.groundResolver.sampleGround(pose.position.x, pose.position.y, pose.position.z);
        const ground = updateActorGround(actor.ground, sampledZ, dt, 1.2);
        actor.root.visible = ground.visible;
        if (!ground.visible) continue;
        const targetPitch = computeRoadSlopePitch(
          (sx, sy, mz) => this.groundResolver.sampleGround(sx, sy, mz - 3),
          pose.position.x,
          pose.position.y,
          pose.heading,
          ground.z,
          1.8,
        );
        actor.smoothedPitch = (actor.smoothedPitch ?? 0) + (targetPitch - (actor.smoothedPitch ?? 0)) * pitchAlpha;
        enuToThreeVec3({ x: pose.position.x, y: pose.position.y, z: ground.z }, this.scratchThree);
        actor.root.position.set(this.scratchThree.x, this.scratchThree.y + 0.03, this.scratchThree.z);
        actor.root.rotation.set(-actor.smoothedPitch, Math.PI - pose.heading, 0, 'YXZ');
      }
      for (const [id, actor] of this.carActors) {
        if (!activeIds.has(id)) {
          this.root.remove(actor.root);
          this.carActors.delete(id);
        }
      }

      // Stationary curb-side parked cars on eligible streets
      for (const parked of this.parkedCars) {
        const key = `${Math.round(parked.pose.position.x)}:${Math.round(parked.pose.position.y)}`;
        if (this.parkedCarActors.has(key)) continue;
        const tpl = this.carTemplates.get(parked.modelIndex) ?? this.carTemplates.values().next().value;
        if (!tpl) break;
        const px = parked.pose.position.x;
        const py = parked.pose.position.y;
        const pz = parked.pose.position.z;
        const h = parked.pose.heading;
        const rightX = Math.cos(h);
        const rightY = -Math.sin(h);
        const groundZ = this.groundResolver.sampleGround(px, py, pz);
        if (groundZ === null) continue;
        // Reject cliff/embankment spots where the curb or outer wheels drop off from the road deck.
        const roadCenterZ = this.groundResolver.sampleGround(px - rightX * 2.2, py - rightY * 2.2, pz);
        const outerTireZ = this.groundResolver.sampleGround(px + rightX * 0.9, py + rightY * 0.9, pz);
        if (
          roadCenterZ === null ||
          outerTireZ === null ||
          Math.abs(groundZ - roadCenterZ) > 0.5 ||
          Math.abs(outerTireZ - groundZ) > 0.45
        ) {
          continue;
        }
        const slopePitch = computeRoadSlopePitch(
          (sx, sy, mz) => this.groundResolver.sampleGround(sx, sy, mz - 3),
          px,
          py,
          h,
          groundZ,
          1.8,
        );
        if (Math.abs(slopePitch) > 0.22) continue;
        const clone = tpl.scene.clone(true);
        enuToThreeVec3({ x: px, y: py, z: groundZ }, this.scratchThree);
        clone.position.set(this.scratchThree.x, this.scratchThree.y + 0.03, this.scratchThree.z);
        clone.rotation.set(-slopePitch, Math.PI - h, 0, 'YXZ');
        this.root.add(clone);
        this.parkedCarActors.set(key, {
          root: clone,
          templateIndex: parked.modelIndex,
          ground: { lastGroundZ: groundZ, smoothedZ: groundZ, missingSec: 0 },
          anchorX: px,
          anchorY: py,
        });
      }
    }

    // 2. Pedestrians
    if (this.pedSim && this.pedestriansEnabled) {
      this.pedSim.setCenter(dronePosEnu);
      this.pedSim.setDronePosition(dronePosEnu);
      this.pedSim.setVehicleHazards(vehicleHazards);
      this.pedAcc += dt;
      while (this.pedAcc >= PEDESTRIANS.step) {
        this.pedSim.step(PEDESTRIANS.step);
        this.pedAcc -= PEDESTRIANS.step;
      }
      const alpha = this.pedAcc / PEDESTRIANS.step;
      const frames = this.pedSim.getFrames();
      const activeIds = new Set<number>();
      const reactAlpha = 1 - Math.exp(-7 * dt);
      for (const f of frames) {
        activeIds.add(f.id);
        const tplIndex = pickRocketboxTemplateIndex(f.id, f.modelIndex, f.colorIndex);
        let actor = this.pedActors.get(f.id);
        if (!actor) {
          const tpl = this.pedTemplates.get(tplIndex) ?? this.pedTemplates.values().next().value;
          if (!tpl) continue;
          const clone = cloneSkinned(tpl.scene);
          clone.traverse((obj) => {
            const mesh = obj as THREE.Mesh;
            if (mesh.isMesh) mesh.frustumCulled = false;
          });
          this.root.add(clone);
          let mixer: THREE.AnimationMixer | undefined;
          let action: THREE.AnimationAction | undefined;
          const desiredClip = pickRocketboxClipName({ speed: f.speed, id: f.id, reacting: false });
          const walkClip = tpl.animations.find((c) => c.name === desiredClip)
            ?? tpl.animations.find((c) => /walk|stroll/i.test(c.name))
            ?? tpl.animations[0];
          if (walkClip) {
            mixer = new THREE.AnimationMixer(clone);
            action = mixer.clipAction(walkClip);
            action.play();
            mixer.setTime((f.id * 0.23) % Math.max(0.1, walkClip.duration));
          }
          actor = {
            root: clone,
            mixer,
            action,
            clipName: walkClip?.name,
            templateIndex: tplIndex,
            ground: { lastGroundZ: null, smoothedZ: null, missingSec: 0 },
            smoothedHeading: f.current.heading,
            reactOffsetX: 0,
            reactOffsetY: 0,
            reactDuckScaleY: 1,
          };
          this.pedActors.set(f.id, actor);
        }
        const pose = interpolatePose(f.previous, f.current, alpha);
        const sampledZ = this.groundResolver.sampleGround(pose.position.x, pose.position.y, pose.position.z);
        const ground = updateActorGround(actor.ground, sampledZ, dt, 1.2);
        actor.root.visible = ground.visible;
        if (!ground.visible) continue;
        const react = computePedestrianDroneReaction(
          pose.position.x,
          pose.position.y,
          ground.z + 0.9,
          dronePosEnu.x,
          dronePosEnu.y,
          dronePosEnu.z,
        );
        const nextClipName = pickRocketboxClipName({
          speed: f.speed,
          id: f.id,
          reacting: !!react || f.behaviorState === 'react' || f.behaviorState === 'yield',
        });
        if (actor.mixer && actor.clipName !== nextClipName) {
          const tpl = this.pedTemplates.get(actor.templateIndex ?? tplIndex);
          const nextClip = tpl?.animations.find((c) => c.name === nextClipName);
          if (nextClip) {
            const nextAction = actor.mixer.clipAction(nextClip);
            nextAction.reset().play();
            actor.action?.crossFadeTo(nextAction, 0.25, false);
            actor.action = nextAction;
            actor.clipName = nextClipName;
          }
        }
        const targetOffX = react ? react.offsetX : 0;
        const targetOffY = react ? react.offsetY : 0;
        const targetDuck = react ? react.duckScaleY : 1;
        actor.reactOffsetX = (actor.reactOffsetX ?? 0) + (targetOffX - (actor.reactOffsetX ?? 0)) * reactAlpha;
        actor.reactOffsetY = (actor.reactOffsetY ?? 0) + (targetOffY - (actor.reactOffsetY ?? 0)) * reactAlpha;
        actor.reactDuckScaleY = (actor.reactDuckScaleY ?? 1) + (targetDuck - (actor.reactDuckScaleY ?? 1)) * reactAlpha;
        const targetHeading = react ? react.heading : pose.heading;
        const prevHeading = actor.smoothedHeading ?? targetHeading;
        const headingDelta = Math.atan2(Math.sin(targetHeading - prevHeading), Math.cos(targetHeading - prevHeading));
        actor.smoothedHeading = prevHeading + headingDelta * reactAlpha;
        const px = pose.position.x + actor.reactOffsetX;
        const py = pose.position.y + actor.reactOffsetY;
        actor.root.scale.set(1, actor.reactDuckScaleY, 1);
        enuToThreeVec3({ x: px, y: py, z: ground.z }, this.scratchThree);
        actor.root.position.set(this.scratchThree.x, this.scratchThree.y + 0.02, this.scratchThree.z);
        actor.root.rotation.set(0, Math.PI - actor.smoothedHeading, 0);
        // Skip expensive bone-skinning updates for distant Rocketbox pedestrians (>140m).
        const pDx = px - dronePosEnu.x;
        const pDy = py - dronePosEnu.y;
        if (pDx * pDx + pDy * pDy <= 140 * 140) {
          actor.mixer?.update(dt * Math.max(0.6, f.speed * (react ? 1.15 : 0.95)));
        }
      }
      for (const [id, actor] of this.pedActors) {
        if (!activeIds.has(id)) {
          actor.mixer?.stopAllAction();
          this.root.remove(actor.root);
          this.pedActors.delete(id);
        }
      }
    }

    // 3. Birds
    if (this.birdSim && this.birdsEnabled) {
      this.birdAcc += dt;
      while (this.birdAcc >= BIRDS_CONFIG.updateDt) {
        this.birdSim.step(BIRDS_CONFIG.updateDt, dronePosEnu);
        this.birdSim.maintainPopulation(dronePosEnu, () => false);
        this.birdAcc -= BIRDS_CONFIG.updateDt;
      }
      const alpha = this.birdAcc / BIRDS_CONFIG.updateDt;
      const frames = this.birdSim.getFrames();
      const activeIds = new Set<number>();
      for (const f of frames) {
        activeIds.add(f.id);
        let actor = this.birdActors.get(f.id);
        if (!actor) {
          const tpl = this.birdTemplates.get(f.species);
          if (!tpl) continue;
          const clone = cloneSkinned(tpl.scene);
          this.root.add(clone);
          let mixer: THREE.AnimationMixer | undefined;
          let action: THREE.AnimationAction | undefined;
          const clip = tpl.animations[0];
          if (clip) {
            mixer = new THREE.AnimationMixer(clone);
            action = mixer.clipAction(clip);
            action.play();
            mixer.setTime((f.id * 0.17) % Math.max(0.1, clip.duration));
          }
          actor = {
            root: clone,
            mixer,
            action,
            ground: { lastGroundZ: null, smoothedZ: null, missingSec: 0 },
          };
          this.birdActors.set(f.id, actor);
        }
        const prev = f.previous;
        const curr = f.current;
        const px = prev.position.x + (curr.position.x - prev.position.x) * alpha;
        const py = prev.position.y + (curr.position.y - prev.position.y) * alpha;
        const pz = prev.position.z + (curr.position.z - prev.position.z) * alpha;
        // Scatter upward and away when the drone dives close to a flock.
        const bdx = px - dronePosEnu.x;
        const bdy = py - dronePosEnu.y;
        const bdz = pz - dronePosEnu.z;
        const bDistSq = bdx * bdx + bdy * bdy + bdz * bdz;
        let sx = px;
        let sy = py;
        let sz = pz;
        let scatterHeadingOffset = 0;
        let scattering = false;
        if (bDistSq < 25 * 25 && bDistSq > 0.01) {
          const bDist = Math.sqrt(bDistSq);
          const s = (1 - bDist / 25);
          sx += (bdx / bDist) * s * 6.0;
          sy += (bdy / bDist) * s * 6.0;
          sz += s * 4.5;
          scatterHeadingOffset = 0;
          scattering = true;
        }
        enuToThreeVec3({ x: sx, y: sy, z: sz }, this.scratchThree);
        actor.root.position.copy(this.scratchThree);
        let dh = (curr.heading - prev.heading) % (Math.PI * 2);
        if (dh > Math.PI) dh -= Math.PI * 2;
        if (dh < -Math.PI) dh += Math.PI * 2;
        const heading = (scattering ? Math.atan2(bdx, bdy) : prev.heading + dh * alpha) + scatterHeadingOffset;
        const pitch = scattering ? -0.35 : prev.pitch + (curr.pitch - prev.pitch) * alpha;
        const roll = prev.roll + (curr.roll - prev.roll) * alpha;
        actor.root.rotation.set(pitch, Math.PI - heading, -roll, 'YXZ');
        if (f.flapping || scattering) {
          actor.mixer?.update(dt * (scattering ? 2.6 : 1.4));
        }
      }
      for (const [id, actor] of this.birdActors) {
        if (!activeIds.has(id)) {
          actor.mixer?.stopAllAction();
          this.root.remove(actor.root);
          this.birdActors.delete(id);
        }
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeStore();
    this.clearActors(this.carActors);
    this.clearActors(this.parkedCarActors);
    this.clearActors(this.pedActors);
    this.clearActors(this.birdActors);
    for (const tpl of this.carTemplates.values()) disposeGroup(tpl.scene);
    for (const tpl of this.pedTemplates.values()) disposeGroup(tpl.scene);
    for (const tpl of this.birdTemplates.values()) disposeGroup(tpl.scene);
    this.carTemplates.clear();
    this.pedTemplates.clear();
    this.birdTemplates.clear();
    disposeGroup(this.root);
    this.scene.remove(this.root);
  }
}
