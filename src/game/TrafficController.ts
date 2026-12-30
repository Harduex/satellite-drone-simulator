import * as Cesium from "cesium";
import { enuToEcef, ecefToEnu } from "../world/CoordUtils";
import { RoadSource, selectCoverageTiles } from "../traffic/RoadSource";
import { buildRoadGraph } from "../traffic/RoadGraph";
import { TrafficSimulation } from "../traffic/TrafficSimulation";
import { TRAFFIC } from "../traffic/TrafficConfig";
import { TrafficSurface } from "../world/traffic/TrafficSurface";
import { TrafficRenderer } from "../world/traffic/TrafficRenderer";
import type { MovingVehicleHazard } from "../traffic/environmentHazards";
import type { PerformanceTimings } from './PerformanceTimings';
import type { Point3, TrafficCounters } from "../traffic/TrafficTypes";

export function advanceTrafficTime(
  accumulator: number,
  delta: number,
): { steps: number; remainder: number } {
  const total =
    accumulator +
    Math.min(0.2, Math.max(0, Number.isFinite(delta) ? delta : 0));
  const steps = Math.min(2, Math.floor((total + 1e-9) / TRAFFIC.step));
  return {
    steps,
    remainder: Math.max(0, total - steps * TRAFFIC.step) % TRAFFIC.step,
  };
}
interface TrafficOptions {
  viewer: Cesium.Viewer;
  enuFrame: Cesium.Matrix4;
  spawn: Point3;
  longitude: number;
  readDronePosition: () => Point3;
  readEnvironmentInstant: () => Date;
  exclusionsChanged: (objects: readonly object[]) => void;
  readBaseExclusions: () => readonly object[];
  publish: (counters: TrafficCounters | null) => void;
  diagnosticsEnabled: () => boolean;
  readPedestrianPositions?: () => readonly Point3[];
  timings?: PerformanceTimings;
}
export interface CameraVisibilityFilter {
  refresh(): void;
  isVisible(point: Point3): boolean;
}

/**
 * Fast CPU horizontal frustum filter so Cesium scene.sampleHeight() focuses on
 * roads/walkways near or ahead of the camera instead of wasting GPU picks behind it.
 * Uses horizontal 2D direction (independent of uninitialized z=0 road elevation).
 */
export function createCameraVisibilityFilter(
  viewer: Cesium.Viewer,
  _enuFrame: Cesium.Matrix4,
  inverseEnu: Cesium.Matrix4,
  maxRange: number,
): CameraVisibilityFilter {
  const maxRangeSq = maxRange * maxRange;
  let active = false;
  let camX = 0;
  let camY = 0;
  let fwdX = 0;
  let fwdY = 1;
  const scratchAhead = new Cesium.Cartesian3();

  return {
    refresh(): void {
      const scene = viewer.scene;
      const camera = viewer.camera ?? scene?.camera;
      if (!camera?.positionWC || !camera?.directionWC) {
        active = false;
        return;
      }
      const camEnu = ecefToEnu(camera.positionWC, inverseEnu);
      Cesium.Cartesian3.add(camera.positionWC, camera.directionWC, scratchAhead);
      const aheadEnu = ecefToEnu(scratchAhead, inverseEnu);
      const fx = aheadEnu.x - camEnu.x;
      const fy = aheadEnu.y - camEnu.y;
      const fLen = Math.hypot(fx, fy);
      camX = camEnu.x;
      camY = camEnu.y;
      fwdX = fLen > 1e-4 ? fx / fLen : 0;
      fwdY = fLen > 1e-4 ? fy / fLen : 1;
      active = true;
    },
    isVisible(point: Point3): boolean {
      if (!active) return true;
      const dx = point.x - camX;
      const dy = point.y - camY;
      const distSq = dx * dx + dy * dy;
      if (distSq > maxRangeSq) return false;
      // Always allow sampling immediately around the drone (<= 45m), or inside the forward camera cone.
      if (distSq <= 45 * 45) return true;
      const dot = (dx * fwdX + dy * fwdY) / Math.sqrt(distSq);
      return dot >= 0.15;
    },
  };
}

export class TrafficController {
  private source: RoadSource;
  private surface: TrafficSurface;
  private visibility: CameraVisibilityFilter;
  private renderer: TrafficRenderer | null = null;
  private simulation = new TrafficSimulation();
  private inverse: Cesium.Matrix4;
  private enabled = false;
  private paused = true;
  private environmentExposure = 1;
  private disposed = false;
  private removeFrame: Cesium.Event.RemoveCallback | null = null;
  private abort: AbortController | null = null;
  private loading: Promise<void> | null = null;
  private generation = 0;
  private center: Point3 | null = null;
  private coverageTriggeredAt: number | null = null;
  private lastFrame = 0;
  private accumulator = 0;
  private surfaceVersion = -1;
  private lastGraphUpdate = 0;
  private seeded = false;
  private refreshes = 0;
  private updateMs = 0;
  private lastPublish = 0;
  private readonly scratchCarto = new Cesium.Cartographic();
  private readonly scratchCartesian = new Cesium.Cartesian3();
  private lastBaseExclusions: readonly object[] | null = null;
  private lastRendererExclusions: readonly object[] | null = null;
  private cachedExclusions: object[] = [];
  constructor(private options: TrafficOptions) {
    this.inverse = Cesium.Matrix4.inverseTransformation(
      options.enuFrame,
      new Cesium.Matrix4(),
    );
    const origin = Cesium.Cartographic.fromCartesian(
      Cesium.Matrix4.getTranslation(options.enuFrame, new Cesium.Cartesian3()),
    );
    this.source = new RoadSource((point) =>
      ecefToEnu(
        Cesium.Cartesian3.fromDegrees(
          point.longitude,
          point.latitude,
          origin.height,
        ),
        this.inverse,
      ),
    );
    this.visibility = createCameraVisibilityFilter(options.viewer, options.enuFrame, this.inverse, 380);
    this.surface = new TrafficSurface(
      (point) => this.sample(point),
      undefined,
      { samples: TRAFFIC.surfaceSamples, ms: 4, spacing: 45, lateral: 6 },
      (point) => this.visibility.isVisible(point),
    );
  }
  private sample(point: Point3): number | undefined {
    const scene = this.options.viewer.scene;
    if (!scene.sampleHeightSupported) return undefined;
    const cartographic = Cesium.Cartographic.fromCartesian(
      enuToEcef(point, this.options.enuFrame),
      undefined,
      this.scratchCarto,
    );
    const baseExclusions = this.options.readBaseExclusions();
    const rendererExclusions = this.renderer?.getExclusions() ?? null;
    if (baseExclusions !== this.lastBaseExclusions || rendererExclusions !== this.lastRendererExclusions) {
      this.lastBaseExclusions = baseExclusions;
      this.lastRendererExclusions = rendererExclusions;
      this.cachedExclusions = rendererExclusions
        ? [...new Set([...baseExclusions, ...rendererExclusions])]
        : [...baseExclusions];
    }
    const queryStart = this.options.timings?.begin() ?? 0;
    let height: number | undefined;
    try {
      height = scene.sampleHeight(cartographic, this.cachedExclusions);
    } finally {
      this.options.timings?.end('surfaceQuery', queryStart);
    }
    if (height === undefined || !Number.isFinite(height)) return undefined;
    const result = ecefToEnu(
      Cesium.Cartesian3.fromRadians(
        cartographic.longitude,
        cartographic.latitude,
        height,
        undefined,
        this.scratchCartesian,
      ),
      this.inverse,
    );
    return Math.abs(result.z) <= 10000 ? result.z : undefined;
  }
  start(): void {
    if (this.disposed) return;
    this.paused = false;
    this.lastFrame = performance.now();
    this.removeFrame ??= this.options.viewer.scene.preUpdate.addEventListener(
      () => this.tick(),
    );
    if (this.enabled) this.activate();
  }
  setEnabled(enabled: boolean): void {
    if (this.disposed || enabled === this.enabled) return;
    this.enabled = enabled;
    if (enabled) {
      if (!this.paused) this.activate();
    } else {
      this.cancel();
      this.renderer?.dispose();
      this.renderer = null;
      this.surface.dispose();
      this.simulation.setGraph({ edges: new Map() });
      this.simulation.reset(this.options.readDronePosition());
      this.center = null;
      this.seeded = false;
      this.options.publish(null);
    }
  }
  setEnvironmentExposure(exposure: number): void {
    if (!Number.isFinite(exposure)) return;
    this.environmentExposure = Math.max(0.01, Math.min(1, exposure));
    this.renderer?.setEnvironmentExposure(this.environmentExposure);
  }
  private activate(): void {
    this.renderer ??= new TrafficRenderer(
      this.options.viewer,
      this.options.enuFrame,
      () =>
        this.options.exclusionsChanged(this.renderer?.getExclusions() ?? []),
    );
    this.renderer.setEnvironmentExposure(this.environmentExposure);
    void this.refresh(this.options.readDronePosition());
  }
  private cancel(): void {
    this.generation++;
    this.abort?.abort();
    this.abort = null;
    this.coverageTriggeredAt = null;
  }
  pause(): void {
    this.paused = true;
    this.renderer?.setPaused(true);
    this.cancel();
    this.accumulator = 0;
  }
  resume(): void {
    if (this.disposed) return;
    this.paused = false;
    this.renderer?.setPaused(false);
    this.lastFrame = performance.now();
    if (this.enabled) this.activate();
  }
  getValidatedEdgeCount(): number {
    return this.surface.getValidatedGraph().edges.size;
  }
  getMovingVehicleHazards(): MovingVehicleHazard[] {
    return this.simulation.getFrames().map((f) => ({
      position: f.current.position,
      heading: f.current.heading,
      speed: f.speed,
      length: f.length,
    }));
  }
  reset(): void {
    if (this.disposed) return;
    this.cancel();
    this.center = null;
    this.seeded = false;
    this.accumulator = 0;
    const validated = this.surface.getValidatedGraph();
    const keepSurface = validated.edges.size > 0 || this.surface.pending > 0;
    if (!keepSurface) {
      this.surface.dispose();
    }
    this.simulation.setGraph(keepSurface ? validated : { edges: new Map() });
    this.simulation.reset(this.options.spawn);
    this.seeded = validated.edges.size >= 1;
    this.renderer?.dispose();
    this.renderer = null;
    if (this.enabled && !this.paused)
      this.renderer = new TrafficRenderer(
        this.options.viewer,
        this.options.enuFrame,
        () =>
          this.options.exclusionsChanged(this.renderer?.getExclusions() ?? []),
      );
    this.renderer?.setEnvironmentExposure(this.environmentExposure);
    if (this.enabled && !this.paused && !keepSurface) void this.refresh(this.options.spawn);
  }
  private async refresh(center: Point3): Promise<void> {
    center = { ...center };
    this.cancel();
    const generation = this.generation;
    const controller = new AbortController();
    this.abort = controller;
    this.center = { ...center };
    this.refreshes++;
    const previous = this.loading;
    const task = async () => {
      if (previous) await previous;
      if (controller.signal.aborted || this.disposed) return;
      const carto = Cesium.Cartographic.fromCartesian(
        enuToEcef(center, this.options.enuFrame),
      );
      try {
        const keys = selectCoverageTiles({
          longitude: Cesium.Math.toDegrees(carto.longitude),
          latitude: Cesium.Math.toDegrees(carto.latitude),
        }).slice(0, 4);
        const segments = await this.source.loadTiles(keys, controller.signal);
        if (
          this.disposed ||
          this.paused ||
          !this.enabled ||
          generation !== this.generation
        )
          return;
        const graphStart = this.options.timings?.begin() ?? 0;
        this.surface.prepare(buildRoadGraph(segments, center));
        this.options.timings?.end('trafficGraph', graphStart);
      } catch (error) {
        if (!controller.signal.aborted)
          console.warn(
            "Traffic roads unavailable",
            error instanceof Error ? error.message : "source failure",
          );
      }
    };
    this.loading = task();
    await this.loading;
  }
  private tick(): void {
    if (this.disposed || this.paused || !this.enabled) return;
    const tickStart = this.options.timings?.begin() ?? 0;
    const now = performance.now(),
      position = this.options.readDronePosition();
    if (
      this.center &&
      Math.hypot(position.x - this.center.x, position.y - this.center.y) >=
        TRAFFIC.refreshDistance
    ) {
      this.coverageTriggeredAt ??= now;
      if (now - this.coverageTriggeredAt >= TRAFFIC.debounceMs)
        void this.refresh(position);
    }
    const graphCooldownMs = this.surface.getValidatedGraph().edges.size < 25 ? 250 : 500;
    if (
      this.surface.version !== this.surfaceVersion &&
      now - this.lastGraphUpdate >= graphCooldownMs
    ) {
      const graphStart = this.options.timings?.begin() ?? 0;
      const validated = this.surface.getValidatedGraph();
      this.simulation.setGraph(validated);
      this.surfaceVersion = this.surface.version;
      this.lastGraphUpdate = now;
      if (!this.seeded && validated.edges.size >= 1) {
        this.simulation.reset(position);
        this.seeded = true;
      }
      this.options.timings?.end('trafficGraph', graphStart);
    }
    this.simulation.setCenter(position);
    this.simulation.setEnvironmentHazards(
      position,
      this.options.readPedestrianPositions?.() ?? [],
    );
    const instant = this.options.readEnvironmentInstant();
    this.simulation.setDemand(
      instant.getUTCHours() +
        instant.getUTCMinutes() / 60 +
        this.options.longitude / 15,
    );
    const clock = advanceTrafficTime(
      this.accumulator,
      (now - this.lastFrame) / 1000,
    );
    this.lastFrame = now;
    this.accumulator = clock.remainder;
    const start = performance.now();
    for (let i = 0; i < clock.steps; i++) this.simulation.step(TRAFFIC.step);
    this.updateMs = performance.now() - start;
    this.options.timings?.record('trafficSimulation', this.updateMs);
    const actorsStart = this.options.timings?.begin() ?? 0;
    this.renderer?.update(
      this.simulation.getFrames(),
      this.accumulator / TRAFFIC.step,
    );
    this.options.timings?.end('trafficActors', actorsStart);
    if (now - this.lastPublish >= 1000 && this.options.diagnosticsEnabled()) {
      this.lastPublish = now;
      this.options.publish({
        cars: this.simulation.getFrames().length,
        edges: this.surface.getValidatedGraph().edges.size,
        cachedTiles: this.source.cachedTiles,
        cachedBytes: this.source.cachedBytes,
        pendingRequests: this.source.pendingRequests,
        requestFailures: this.source.requestFailures,
        refreshes: this.refreshes,
        updateMs: this.updateMs,
        surfaceSamples: this.surface.samples,
        surfaceMs: this.surface.sampleMs,
        pendingSurfaceRoads: this.surface.pending,
        rejectedRoads: this.surface.rejectedRoads,
      });
    }
    this.options.timings?.end('traffic', tickStart);
  }

  prepareSurfaces(allowQuery: () => boolean): void {
    if (this.disposed || this.paused || !this.enabled) return;
    const start = this.options.timings?.begin() ?? 0;
    this.visibility.refresh();
    this.surface.processFrame(this.options.readDronePosition(), allowQuery);
    this.options.timings?.end('trafficSurface', start);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel();
    this.removeFrame?.();
    this.removeFrame = null;
    this.renderer?.dispose();
    this.renderer = null;
    this.surface.dispose();
    this.source.clear();
    this.options.publish(null);
  }
}
