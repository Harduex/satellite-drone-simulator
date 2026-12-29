import type { ContactPlane } from '../../core/physics/SurfaceContact';
import type { DroneState, Vector3 } from '../../core/physics/types';
import type { FlightNavigationSnapshot } from '../../core/navigation/types';
import type { RecordingFrameSource } from '../RecordingFrameSource';

export interface ContactFrame {
  readonly planes: readonly ContactPlane[];
  readonly groundHeight: number | null;
  readonly overlap: boolean;
}

export interface IWorldBackend {
  readonly id: 'cesium' | 'fpvmap';

  /** Subscribe to per-frame render ticks. Callback runs physics + camera sync before render. */
  subscribeFrame(onFrame: (timestampMs: number) => void): () => void;

  /** Sample or compute contact planes around the drone in ENU meters. */
  prepareContacts(
    state: DroneState,
    contactRadius: number,
    wallDt: number,
    nowSec: number,
  ): ContactFrame;

  /** Fallback ground height when prepareContacts returns groundHeight === null. */
  getFallbackGroundHeight(): number;

  /** Find a collision-free recovery position near `candidate` in ENU meters. */
  findClearPosition(candidate: Vector3, contactRadius: number, out: Vector3): boolean;

  /** Reset backend-owned contact/navigation state on drone reset. */
  reset(): void;

  /** Sync FPV camera (and optional drone mesh) from ENU DroneState. */
  syncCamera(state: DroneState, fovDegrees: number, tiltDegrees: number): void;

  /** Optional navigation snapshot for the minimap (null when minimap is not applicable). */
  updateNavigation(state: DroneState, timestampMs: number): FlightNavigationSnapshot | null;

  /** Create a video recording frame source hooked to this backend's post-render cycle. */
  createRecordingFrameSource(): Promise<RecordingFrameSource>;

  /** Clean up GPU resources, listeners, and DOM elements. */
  dispose(): void;
}
