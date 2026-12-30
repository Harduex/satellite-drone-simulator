import type * as Cesium from 'cesium';
import type { PerformanceTimings } from './PerformanceTimings';

type PrepareSurfaces = (allowQuery: () => boolean) => void;
const OPTIONAL_SLICE_MS = 2;
const BOOTSTRAP_SLICE_MS = 10;
const UPDATE_DEADLINE_MS = 24;
const MAX_QUERIES = 2;
const BOOTSTRAP_MAX_QUERIES = 4;
const MAX_STARVATION_FRAMES = 4;
const BOOTSTRAP_STARVATION_FRAMES = 2;

/** Admission limits cannot interrupt a synchronous scene query already in progress. */
export class PopulationSurfaceScheduler {
  private removePreUpdate: Cesium.Event.RemoveCallback | null = null;
  private removePostUpdate: Cesium.Event.RemoveCallback | null = null;
  private frameStart: number | null = null;
  private deadline = 0;
  private queries = 0;
  private queryLimit = MAX_QUERIES;
  private roadsFirst = true;
  private paused = false;
  private starvedFrames = 0;
  private readonly allowQuery = () => {
    if (this.queries >= this.queryLimit || performance.now() >= this.deadline) return false;
    this.queries++;
    return true;
  };

  constructor(
    private scene: Pick<Cesium.Scene, 'preUpdate' | 'postUpdate'>,
    private roads: PrepareSurfaces,
    private paths: PrepareSurfaces,
    private timings?: PerformanceTimings,
    private isBootstrapping?: () => boolean,
  ) {}

  /** Register before flight listeners so the deadline includes the flight update. */
  start(): void {
    if (this.removePreUpdate) return;
    this.removePreUpdate = this.scene.preUpdate.addEventListener(() => {
      this.frameStart = this.paused ? null : performance.now();
    });
    this.removePostUpdate = this.scene.postUpdate.addEventListener(() => {
      const start = this.timings?.begin() ?? 0;
      this.prepare();
      this.timings?.end('populationSurfaces', start);
    });
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.frameStart = null;
    this.starvedFrames = 0;
  }

  private prepare(): void {
    if (this.paused || this.frameStart === null) return;
    const now = performance.now();
    const frameElapsed = now - this.frameStart;
    this.frameStart = null;

    const bootstrapping = this.isBootstrapping?.() ?? false;
    const starvationLimit = bootstrapping ? BOOTSTRAP_STARVATION_FRAMES : MAX_STARVATION_FRAMES;
    if (frameElapsed >= UPDATE_DEADLINE_MS) {
      this.starvedFrames++;
      if (this.starvedFrames < starvationLimit) {
        return;
      }
      this.starvedFrames = 0;
    } else {
      this.starvedFrames = 0;
    }

    this.deadline = now + (bootstrapping ? BOOTSTRAP_SLICE_MS : OPTIONAL_SLICE_MS);
    this.queries = 0;
    this.queryLimit = bootstrapping ? BOOTSTRAP_MAX_QUERIES : MAX_QUERIES;
    const first = this.roadsFirst ? this.roads : this.paths;
    const second = this.roadsFirst ? this.paths : this.roads;
    this.roadsFirst = !this.roadsFirst;
    first(this.allowQuery);
    if (this.queries < this.queryLimit && performance.now() < this.deadline) second(this.allowQuery);
  }

  dispose(): void {
    this.removePreUpdate?.(); this.removePreUpdate = null;
    this.removePostUpdate?.(); this.removePostUpdate = null;
    this.frameStart = null;
    this.starvedFrames = 0;
  }
}
