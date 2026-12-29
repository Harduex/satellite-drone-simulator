import * as Cesium from 'cesium';
import type { DroneState, Vector3 } from '../../core/physics/types';
import type { FlightNavigationSnapshot } from '../../core/navigation/types';
import { FPVCamera, DEFAULT_CAMERA_CONFIG } from '../../camera/FPVCamera';
import { DroneRenderer } from '../DroneRenderer';
import { ContactSampler } from '../ContactSampler';
import type { TerrainSampler } from '../TerrainSampler';
import { FlightNavigation } from '../../game/FlightNavigation';
import { createRecordingFrameSource, type RecordingFrameSource } from '../RecordingFrameSource';
import type { ContactFrame, IWorldBackend } from './IWorldBackend';

export interface CesiumWorldBackendParams {
  viewer: Cesium.Viewer;
  enuFrame: Cesium.Matrix4;
  terrainSampler: TerrainSampler;
  spawnPosition: Vector3;
  sceneExclusions?: object[];
  fov?: number;
  cameraTilt?: number;
}

export class CesiumWorldBackend implements IWorldBackend {
  readonly id = 'cesium' as const;
  private readonly viewer: Cesium.Viewer;
  private readonly enuFrame: Cesium.Matrix4;
  private readonly terrainSampler: TerrainSampler;
  private readonly contactSampler: ContactSampler;
  private readonly fpvCamera: FPVCamera;
  private readonly droneRenderer: DroneRenderer;
  private readonly navigation: FlightNavigation;
  private sceneExclusions: object[];
  private initialized = false;
  private readonly contactFrame: {
    planes: ContactFrame['planes'];
    groundHeight: number | null;
    overlap: boolean;
  } = { planes: [], groundHeight: null, overlap: false };

  constructor(params: CesiumWorldBackendParams) {
    this.viewer = params.viewer;
    this.enuFrame = params.enuFrame;
    this.terrainSampler = params.terrainSampler;
    this.sceneExclusions = params.sceneExclusions ? [...params.sceneExclusions] : [];
    this.contactSampler = new ContactSampler(params.terrainSampler);
    this.fpvCamera = new FPVCamera({
      ...DEFAULT_CAMERA_CONFIG,
      fov: params.fov ?? DEFAULT_CAMERA_CONFIG.fov,
      tiltDegrees: params.cameraTilt ?? DEFAULT_CAMERA_CONFIG.tiltDegrees,
    });
    this.droneRenderer = new DroneRenderer();
    this.navigation = new FlightNavigation(params.enuFrame, params.spawnPosition);
  }

  private ensureInitialized(): void {
    if (this.initialized) return;
    this.initialized = true;
    this.fpvCamera.init(this.viewer);
    this.droneRenderer.init(this.viewer);
    this.applyExclusions();
  }

  private applyExclusions(): void {
    const exclusions: object[] = [...this.sceneExclusions];
    const drone = this.droneRenderer.getEntity();
    if (drone) exclusions.push(drone);
    this.terrainSampler.setExclusions(exclusions);
  }

  setSceneExclusions(objects: readonly object[]): void {
    this.sceneExclusions = [...objects];
    this.applyExclusions();
  }

  getEnuFrame(): Cesium.Matrix4 {
    return this.enuFrame;
  }

  subscribeFrame(onFrame: (timestampMs: number) => void): () => void {
    this.ensureInitialized();
    const remove = this.viewer.scene.preUpdate.addEventListener(() => {
      onFrame(performance.now());
    });
    return () => {
      remove();
    };
  }

  prepareContacts(
    state: DroneState,
    contactRadius: number,
    wallDt: number,
    nowSec: number,
  ): ContactFrame {
    const planes = this.contactSampler.prepare(state, contactRadius, wallDt, nowSec);
    this.contactFrame.planes = planes;
    this.contactFrame.groundHeight = this.contactSampler.groundHeight;
    this.contactFrame.overlap = this.contactSampler.overlap;
    return this.contactFrame;
  }

  getFallbackGroundHeight(): number {
    return this.terrainSampler.getGroundHeight();
  }

  findClearPosition(candidate: Vector3, contactRadius: number, out: Vector3): boolean {
    return this.contactSampler.findClearPosition(candidate, contactRadius, out);
  }

  reset(): void {
    this.contactSampler.reset();
    this.navigation.reset();
  }

  syncCamera(state: DroneState, fovDegrees: number, tiltDegrees: number): void {
    this.ensureInitialized();
    this.fpvCamera.setFov(fovDegrees);
    this.fpvCamera.setTiltDegrees(tiltDegrees);
    this.fpvCamera.sync(state, this.enuFrame);
    this.droneRenderer.update(this.fpvCamera.getLastEcefPosition());
  }

  updateNavigation(state: DroneState, timestampMs: number): FlightNavigationSnapshot | null {
    return this.navigation.update(state, timestampMs);
  }

  createRecordingFrameSource(): Promise<RecordingFrameSource> {
    return createRecordingFrameSource(this.viewer);
  }

  dispose(): void {
    this.droneRenderer.destroy();
    this.initialized = false;
  }
}
