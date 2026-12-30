import * as Cesium from "cesium";
import { createENUFrame, enuToEcef } from "../world/CoordUtils";
import { buildGoogleMapsUrl } from "./mapsUrl";
import { CesiumManager } from "../world/CesiumManager";
import { TileLoader } from "../world/TileLoader";
import { TerrainSampler } from "../world/TerrainSampler";
import { GameLoop } from "./GameLoop";
import { RenderDiagnostics } from "./RenderDiagnostics";
import { PerformanceTimings } from './PerformanceTimings';
import { PopulationSurfaceScheduler } from './PopulationSurfaceScheduler';
import { DroneAudio } from "./DroneAudio";
import { FlightRecorder } from './FlightRecorder';
import { TrafficController } from './TrafficController';
import { PedestrianController } from './PedestrianController';
import { BirdController } from './BirdController';
import { createRecordingFrameSource } from '../world/RecordingFrameSource';
import type { IWorldBackend } from '../world/backend/IWorldBackend';
import { CesiumWorldBackend } from '../world/backend/CesiumWorldBackend';
import type { ParsedFpvMap } from '../world/fpvmap/types';
import { useStore } from "../store";
import { meanWindInto, resolveWindConfig } from "../core/physics/WindConfig";
import type { SavedLocation } from "../store/settingsSlice";
import { getRandomLocation } from "./randomLocation";
import { waitForDetailedTileCoverage } from "../world/TileCoverage";

export interface SpawnOrigin {
  longitude: number;
  latitude: number;
  terrainHeight: number;
  name: string;
}

export class SimSession {
  private cesiumManager: CesiumManager;
  private tileLoader: TileLoader;
  private gameLoop: GameLoop | null = null;
  private activeBackend: IWorldBackend | null = null;
  private spawnOrigin: SpawnOrigin | null = null;
  private isStarting = false;
  private isRandomizing = false;
  private renderDiagnostics: RenderDiagnostics | null = null;
  private readonly timings = new PerformanceTimings();
  private surfaceScheduler: PopulationSurfaceScheduler | null = null;
  private droneAudio = new DroneAudio();
  private flightRecorder: FlightRecorder;
  private exitPromise: Promise<void> | null = null;
  private disposed = false;
  private sessionGeneration = 0;
  private traffic: TrafficController | null = null;
  private pedestrians: PedestrianController | null = null;
  private birds: BirdController | null = null;
  private environmentExposure = 1;
  private trafficSettingsCleanup: (() => void) | null = null;

  constructor(cesiumManager: CesiumManager) {
    this.cesiumManager = cesiumManager;
    this.tileLoader = new TileLoader();
    this.flightRecorder = new FlightRecorder({
      createFrameSource: () =>
        this.activeBackend
          ? this.activeBackend.createRecordingFrameSource()
          : createRecordingFrameSource(this.cesiumManager.getViewer()),
      createAudioSource: () => this.droneAudio.createRecordingSource(),
      publish: snapshot => useStore.getState().setRecording(snapshot),
    });
  }

  private isCesiumInitialized(): boolean {
    return typeof this.cesiumManager.isInitialized === 'function'
      ? this.cesiumManager.isInitialized()
      : true;
  }

  setDiagnosticsEnabled(enabled: boolean): void {
    if (enabled) {
      if (!this.isCesiumInitialized()) return;
      this.renderDiagnostics ??= new RenderDiagnostics(
        this.cesiumManager.getViewer(), this.tileLoader,
        snapshot => useStore.getState().updateRenderDiagnostics(snapshot),
        this.timings,
      );
      this.renderDiagnostics.start();
    } else {
      this.renderDiagnostics?.stop();
      useStore.getState().updateRenderDiagnostics(null);
      useStore.getState().updateTrafficDiagnostics(null);
      useStore.getState().updatePedestrianDiagnostics(null);
    }
  }

  setCacheOnlyPractice(enabled: boolean): void {
    this.tileLoader.setCacheOnlyPractice(enabled);
    useStore.getState().setCacheOnlyPractice(enabled);
  }

  async flyToRandomLocation(): Promise<void> {
    if (this.disposed || this.isStarting || this.isRandomizing || this.exitPromise) return;
    const generation = this.sessionGeneration;
    this.isRandomizing = true;
    try {
      const loc = await getRandomLocation();
      if (generation !== this.sessionGeneration || this.disposed || this.exitPromise) return;
      await this.startSession({ lon: loc.lng, lat: loc.lat, name: loc.name, random: true });
    } finally {
      this.isRandomizing = false;
    }
  }

  async launchSavedPlace(location: SavedLocation): Promise<boolean> {
    if (this.disposed || this.isStarting || this.isRandomizing || this.exitPromise) return false;
    const generation = this.sessionGeneration + 1;
    try {
      await this.startSession({ lon: location.lng, lat: location.lat, name: location.name });
      return generation === this.sessionGeneration && this.gameLoop !== null;
    } catch (error) {
      if (generation === this.sessionGeneration) {
        await this.endSession();
        useStore.getState().setPickerInitialLocation(location);
      }
      throw error;
    }
  }

  async startSession(
    location: { lon: number; lat: number; name: string; random?: boolean },
  ): Promise<void> {
    if (this.disposed || this.isStarting || this.exitPromise) return;
    const generation = ++this.sessionGeneration;
    this.droneAudio.unlock();
    this.setCacheOnlyPractice(false);
    this.isStarting = true;
    try {
      if (this.gameLoop) {
        await this.teardownActiveRun(generation);
        if (generation !== this.sessionGeneration) return;
      }

      if (!this.isCesiumInitialized()) {
        this.cesiumManager.init('cesium-container');
      }

      const attempts = location.random ? 3 : 1;
      let candidate = location;
      for (let attempt = 0; attempt < attempts; attempt++) {
        if (attempt > 0) {
          const next = await getRandomLocation();
          candidate = { lon: next.lng, lat: next.lat, name: next.name, random: true };
        }
        if (generation !== this.sessionGeneration) return;
        if (await this.loadLocation(candidate, generation, Boolean(location.random))) return;
        if (generation !== this.sessionGeneration) return;
      }
      throw new Error('No nearby detailed Google 3D geometry found after three urban locations. Try again.');
    } finally {
      if (generation === this.sessionGeneration) {
        if (!this.gameLoop) this.droneAudio.dispose();
        this.isStarting = false;
      }
    }
  }

  private async loadLocation(
    location: { lon: number; lat: number; name: string },
    generation: number,
    requireDetailedTiles: boolean,
  ): Promise<boolean> {
    const viewer = this.cesiumManager.getViewer();

    const tileset = await this.tileLoader.loadPhotorealisticTiles(viewer);
    if (generation !== this.sessionGeneration) return false;

    // Get rough elevation for initial camera placement (may be orthometric from Google API)
    const roughTerrainHeight = await this.resolveTerrainHeight(
      viewer,
      location.lat,
      location.lon,
    );
    if (generation !== this.sessionGeneration) return false;

    // Show Cesium container
    this.cesiumManager.showContainer();

    // Position camera temporarily so globe terrain loads around the spawn point.
    // Use a generous altitude buffer (500m) above the rough estimate to absorb
    // geoid-ellipsoid offset (up to ~100m) — the Google Elevation API returns
    // orthometric heights but Cesium.Cartesian3.fromDegrees expects WGS84.
    const store = useStore.getState();
    const spawnAlt = store.physicsConfig.spawnAltitude;
    viewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(
        location.lon,
        location.lat,
        roughTerrainHeight + 500,
      ),
      orientation: { heading: 0, pitch: -Cesium.Math.PI_OVER_TWO, roll: 0 },
    });
    this.tileLoader.prepareForNewLocation();
    await this.tileLoader.waitForViewRefinement();
    if (generation !== this.sessionGeneration) return false;

    // After tiles/globe have loaded, query WGS84 ellipsoidal height from the globe.
    // This is consistent with what TerrainSampler.toEnuHeight() uses internally,
    // ensuring toEnuHeight returns ~0 for the terrain at the anchor lat/lon rather
    // than a large offset caused by the geoid-ellipsoid separation.
    const anchorCarto = Cesium.Cartographic.fromDegrees(location.lon, location.lat);
    const wgs84H = viewer.scene.globe.getHeight(anchorCarto);
    const terrainHeight =
      wgs84H !== undefined && Number.isFinite(wgs84H) ? wgs84H : roughTerrainHeight;
    if (import.meta.env.DEV) console.log(
      `Terrain height resolved: rough=${roughTerrainHeight.toFixed(1)}m, WGS84=${terrainHeight.toFixed(1)}m`,
    );

    // Create ENU frame at spawn location using WGS84-consistent height
    const enuFrame = createENUFrame(location.lon, location.lat, terrainHeight);

    // Sample actual surface height (including buildings) from 3D tiles
    this.timings.reset();
    const terrainSampler = new TerrainSampler(viewer.scene, enuFrame, this.timings);

    // Find a nearby flyable start point so landmarks and rooftops don't force
    // the drone onto unstable high-detail geometry.
    const spawnPoint = await terrainSampler.findSpawnPoint(spawnAlt);
    if (generation !== this.sessionGeneration) return false;

    if (requireDetailedTiles) {
      const covered = await waitForDetailedTileCoverage(tileset, enuToEcef(spawnPoint, enuFrame));
      if (generation !== this.sessionGeneration || !covered) return false;
    }

    if (import.meta.env.DEV) console.log(
      `Spawn point resolved to ENU (${spawnPoint.x.toFixed(1)}, ${spawnPoint.y.toFixed(1)}, ${spawnPoint.z.toFixed(1)})`,
    );

    this.spawnOrigin = {
      longitude: location.lon,
      latitude: location.lat,
      terrainHeight,
      name: location.name,
    };

    this.applyEnvironmentSettings();
    this.cesiumManager.setEnvironmentPaused(false);
    this.cesiumManager.setEnvironmentExposureListener(exposure => {
      this.environmentExposure = exposure;
      this.tileLoader.setEnvironmentExposure(exposure);
      this.traffic?.setEnvironmentExposure(exposure);
      this.pedestrians?.setEnvironmentExposure(exposure);
      this.birds?.setEnvironmentExposure(exposure);
    });
    this.cesiumManager.setEnvironmentAnchor(
      location.lon,
      location.lat,
      terrainHeight,
    );

    // Position camera at actual spawn altitude above surface, looking forward (North)
    viewer.camera.setView({
      destination: enuToEcef(spawnPoint, enuFrame),
      orientation: {
        heading: 0,
        pitch: 0,
        roll: 0,
      },
    });
    await this.tileLoader.waitForViewRefinement();
    if (generation !== this.sessionGeneration) return false;

    // Start game loop with terrain sampler for real-time ground collision
    const sceneExclusions: object[] = [...this.cesiumManager.getEnvironmentPrimitives()];
    const cloudCollection = this.cesiumManager.getCloudCollection();
    if (cloudCollection) {
      sceneExclusions.push(cloudCollection);
    }

    const backend = new CesiumWorldBackend({
      viewer,
      enuFrame,
      terrainSampler,
      spawnPosition: spawnPoint,
      sceneExclusions,
      fov: store.fov,
      cameraTilt: store.cameraTilt,
    });
    this.activeBackend = backend;

    this.gameLoop = new GameLoop({
      backend,
      physicsConfig: { ...store.physicsConfig, spawnAltitude: spawnAlt },
      ratesConfig: store.rates,
      initialPosition: spawnPoint,
      audio: this.droneAudio,
      timings: this.timings,
    });

    // Wire crash callback to Zustand store (no window globals)
    this.gameLoop.onCrash(() => {
      useStore.getState().triggerCrashFlash();
    });

    this.surfaceScheduler = new PopulationSurfaceScheduler(
      viewer.scene,
      allowQuery => this.traffic?.prepareSurfaces(allowQuery),
      allowQuery => this.pedestrians?.prepareSurfaces(allowQuery),
      this.timings,
      () => {
        const s = useStore.getState();
        const needRoads = s.roadTrafficEnabled && (this.traffic?.getValidatedEdgeCount() ?? 0) < 15;
        const needPaths = s.pedestriansEnabled && (this.pedestrians?.getValidatedEdgeCount() ?? 0) < 15;
        return needRoads || needPaths;
      },
    );
    this.surfaceScheduler.start();
    this.gameLoop.start();

    let carExclusions: readonly object[] = [];
    let pedestrianExclusions: readonly object[] = [];
    let birdExclusions: readonly object[] = [];
    const updateActorExclusions = () => this.gameLoop?.setSceneExclusions([
      ...sceneExclusions, ...carExclusions, ...pedestrianExclusions, ...birdExclusions,
    ]);
    this.traffic = new TrafficController({
      viewer, enuFrame, spawn: spawnPoint, longitude: location.lon,
      readDronePosition: () => this.gameLoop?.getDroneState().position ?? spawnPoint,
      readEnvironmentInstant: () => Cesium.JulianDate.toDate(viewer.clock.currentTime),
      exclusionsChanged: objects => { carExclusions = objects; updateActorExclusions(); },
      readBaseExclusions: () => terrainSampler.getExclusions(),
      publish: counters => useStore.getState().updateTrafficDiagnostics(counters),
      diagnosticsEnabled: () => useStore.getState().diagnosticsVisible,
      readPedestrianPositions: () => this.pedestrians?.getPedestrianPositions() ?? [],
      timings: this.timings,
    });
    this.pedestrians = new PedestrianController({
      viewer, enuFrame, spawn: spawnPoint,
      readDronePosition: () => this.gameLoop?.getDroneState().position ?? spawnPoint,
      readBaseExclusions: () => terrainSampler.getExclusions(),
      exclusionsChanged: objects => { pedestrianExclusions = objects; updateActorExclusions(); },
      publish: counters => useStore.getState().updatePedestrianDiagnostics(counters),
      diagnosticsEnabled: () => useStore.getState().diagnosticsVisible,
      readVehicleHazards: () => this.traffic?.getMovingVehicleHazards() ?? [],
      timings: this.timings,
    });
    this.birds = new BirdController({
      viewer, enuFrame, spawn: spawnPoint,
      readDronePosition: () => this.gameLoop?.getDroneState().position ?? spawnPoint,
      exclusionsChanged: objects => { birdExclusions = objects; updateActorExclusions(); },
      timings: this.timings,
    });
    this.gameLoop.onReset(() => { this.traffic?.reset(); this.pedestrians?.reset(); this.birds?.reset(); });
    this.traffic.setEnvironmentExposure(this.environmentExposure);
    this.traffic.setEnabled(store.roadTrafficEnabled);
    this.traffic.start();
    this.pedestrians.setEnvironmentExposure(this.environmentExposure);
    this.pedestrians.setEnabled(store.pedestriansEnabled);
    this.pedestrians.start();
    this.birds.setEnvironmentExposure(this.environmentExposure);
    this.birds.setEnabled(store.birdsEnabled);
    this.birds.start();
    this.trafficSettingsCleanup = useStore.subscribe((next, previous) => {
      if (next.roadTrafficEnabled !== previous.roadTrafficEnabled) this.traffic?.setEnabled(next.roadTrafficEnabled);
      if (next.pedestriansEnabled !== previous.pedestriansEnabled) this.pedestrians?.setEnabled(next.pedestriansEnabled);
      if (next.birdsEnabled !== previous.birdsEnabled) this.birds?.setEnabled(next.birdsEnabled);
    });

    // Set up distance-based globe toggle (hide within 2km for 3D tile clarity)
    const spawnEcef = enuToEcef(spawnPoint, enuFrame);
    this.cesiumManager.setupGlobeToggle(
      spawnEcef,
      2000,
      () => this.tileLoader.hasRenderableTilesInView(),
    );

    useStore.getState().setWorldMode('cesium');
    useStore.getState().setLocation({ lat: location.lat, lng: location.lon, name: location.name });
    useStore.getState().recordRecentPlace({ lat: location.lat, lng: location.lon, name: location.name });
    useStore.getState().setPhase("FLYING");
    return true;
  }

  private async teardownActiveRun(generation: number): Promise<void> {
    this.trafficSettingsCleanup?.();
    this.trafficSettingsCleanup = null;
    this.traffic?.pause();
    this.pedestrians?.pause();
    this.birds?.pause();
    this.surfaceScheduler?.dispose();
    this.surfaceScheduler = null;
    await this.flightRecorder.stop('session_exit');
    if (generation !== this.sessionGeneration) return;
    this.traffic?.dispose();
    this.traffic = null;
    this.pedestrians?.dispose();
    this.pedestrians = null;
    this.birds?.dispose();
    this.birds = null;
    this.gameLoop?.stop();
    this.gameLoop = null;
    this.activeBackend?.dispose();
    this.activeBackend = null;
    if (this.isCesiumInitialized()) {
      this.cesiumManager.teardownGlobeToggle();
    }
    useStore.getState().updateNavigation(null);
  }

  async startFpvMapSession(parsed: ParsedFpvMap, spawnId?: string): Promise<void> {
    if (this.disposed || this.isStarting || this.exitPromise) return;
    const generation = ++this.sessionGeneration;
    this.droneAudio.unlock();
    this.setCacheOnlyPractice(false);
    this.isStarting = true;
    try {
      if (this.gameLoop || this.activeBackend) {
        await this.teardownActiveRun(generation);
        if (generation !== this.sessionGeneration) return;
      }

      if (this.isCesiumInitialized()) {
        this.cesiumManager.hideContainer();
      }

      const { FpvMapWorldBackend } = await import('../world/fpvmap/FpvMapWorldBackend');
      if (generation !== this.sessionGeneration) return;

      const backend = await FpvMapWorldBackend.create(parsed);
      if (generation !== this.sessionGeneration) {
        backend.dispose();
        return;
      }

      const spawn = backend.getSpawnEnu(spawnId);
      const store = useStore.getState();
      this.activeBackend = backend;
      this.spawnOrigin = {
        longitude: 0,
        latitude: 0,
        terrainHeight: 0,
        name: spawn.name,
      };

      this.timings.reset();
      this.gameLoop = new GameLoop({
        backend,
        physicsConfig: { ...store.physicsConfig },
        ratesConfig: store.rates,
        initialPosition: spawn.position,
        initialYawRad: spawn.yawRad,
        audio: this.droneAudio,
        timings: this.timings,
      });
      this.gameLoop.onCrash(() => {
        useStore.getState().triggerCrashFlash();
      });
      this.gameLoop.start();

      useStore.getState().setWorldMode('fpvmap');
      useStore.getState().setLocation({ lat: 0, lng: 0, name: spawn.name });
      useStore.getState().setPhase('FLYING');
    } finally {
      if (generation === this.sessionGeneration) {
        if (!this.gameLoop) this.droneAudio.dispose();
        this.isStarting = false;
      }
    }
  }

  private async resolveTerrainHeight(
    viewer: Cesium.Viewer,
    lat: number,
    lon: number,
  ): Promise<number> {
    const googleElevation = await this.getElevationFromGoogleAPI(lat, lon);
    if (googleElevation !== null) {
      return googleElevation;
    }

    const cartographic = Cesium.Cartographic.fromDegrees(lon, lat);
    const globeHeight = viewer.scene.globe.getHeight(cartographic);
    if (globeHeight !== undefined && Number.isFinite(globeHeight)) {
      if (import.meta.env.DEV) console.warn(
        `Using Cesium globe height fallback at spawn: ${globeHeight.toFixed(1)}m`,
      );
      return globeHeight;
    }

    return 0;
  }

  /** Get ground elevation using Google Maps Elevation service (client-side) */
  private async getElevationFromGoogleAPI(
    lat: number,
    lon: number,
  ): Promise<number | null> {
    try {
      // Use the Google Maps JavaScript API Elevation service (loaded in LocationPicker)
      const elevator = new google.maps.ElevationService();
      const result = await elevator.getElevationForLocations({
        locations: [{ lat, lng: lon }],
      });
      if (result.results?.[0]) {
        const elevation = result.results[0].elevation;
        if (import.meta.env.DEV) console.log(`Ground elevation at spawn: ${elevation.toFixed(1)}m`);
        return elevation;
      }
    } catch (e) {
      if (import.meta.env.DEV) console.warn("Elevation service failed:", e);
    }
    return null;
  }

  reset(): void {
    this.gameLoop?.reset();
  }

  recover(): void { this.gameLoop?.recover(); }

  getCurrentLocationForPicker(): SavedLocation | null {
    if (this.gameLoop && this.spawnOrigin) {
      try {
        const droneState = this.gameLoop.getDroneState();
        const ecef = enuToEcef(droneState.position, this.gameLoop.getEnuFrame());
        const cartographic = Cesium.Cartographic.fromCartesian(ecef);
        const lat = Cesium.Math.toDegrees(cartographic.latitude);
        const lng = Cesium.Math.toDegrees(cartographic.longitude);

        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          return {
            lat,
            lng,
            name: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
          };
        }
      } catch (err) {
        if (import.meta.env.DEV) console.warn("Failed to convert paused drone position to lat/lng", err);
      }
    }

    if (!this.spawnOrigin) return null;
    return {
      lat: this.spawnOrigin.latitude,
      lng: this.spawnOrigin.longitude,
      name: this.spawnOrigin.name,
    };
  }

  saveCurrentLocationAsDefault(): void {
    const currentLocation = this.getCurrentLocationForPicker();
    if (!currentLocation) return;

    const store = useStore.getState();
    store.setDefaultLocation(currentLocation);
    store.setPickerInitialLocation(currentLocation);
  }

  async copyLocationLink(): Promise<boolean> {
    const location = this.getCurrentLocationForPicker();
    if (!location) return false;
    try {
      await navigator.clipboard.writeText(buildGoogleMapsUrl(location.lat, location.lng));
      return true;
    } catch (err) {
      if (import.meta.env.DEV) console.warn("Failed to copy location link", err);
      return false;
    }
  }

  async changeLocationFromPause(): Promise<void> {
    if (this.activeBackend?.id !== 'fpvmap') {
      const currentLocation = this.getCurrentLocationForPicker();
      if (currentLocation) {
        useStore.getState().setPickerInitialLocation(currentLocation);
      }
    }
    await this.endSession();
  }

  private applyEnvironmentSettings(): void {
    if (!this.isCesiumInitialized()) return;
    const settings = useStore.getState();
    const mean = meanWindInto(resolveWindConfig(settings.physicsConfig), { x: 0, y: 0, z: 0 });
    this.cesiumManager.setEnvironmentOptions(settings.realTimeOfDay, mean.x, mean.y);
  }

  pause(): void {
    this.surfaceScheduler?.setPaused(true);
    this.timings.reset();
    this.pedestrians?.pause();
    this.traffic?.pause();
    this.birds?.pause();
    if (this.activeBackend?.id !== 'fpvmap' && this.isCesiumInitialized()) {
      this.cesiumManager.setEnvironmentPaused(true);
    }
    this.flightRecorder.pause();
    const recording = useStore.getState().recording;
    if (recording.status === 'finalizing' && recording.stopReason === null) void this.flightRecorder.stop();
    this.gameLoop?.stop();
    useStore.getState().setPhase("PAUSED");
  }

  resume(): void {
    if (this.exitPromise || this.disposed || this.isStarting || this.isRandomizing || !this.gameLoop) return;
    this.timings.reset();
    if (this.activeBackend?.id !== 'fpvmap' && this.isCesiumInitialized()) {
      this.applyEnvironmentSettings();
      this.cesiumManager.setEnvironmentPaused(false);
    }
    this.gameLoop?.applyStoreSettings();
    this.gameLoop?.start();
    this.traffic?.resume();
    this.pedestrians?.resume();
    this.birds?.resume();
    this.surfaceScheduler?.setPaused(false);
    this.flightRecorder.resume();
    useStore.getState().setPhase("FLYING");
  }

  endSession(): Promise<void> {
    if (this.exitPromise) return this.exitPromise;
    ++this.sessionGeneration;
    this.exitPromise = this.finishSession().finally(() => { this.exitPromise = null; });
    return this.exitPromise;
  }

  private async finishSession(): Promise<void> {
    this.surfaceScheduler?.dispose(); this.surfaceScheduler = null;
    this.trafficSettingsCleanup?.(); this.trafficSettingsCleanup = null;
    this.traffic?.pause();
    this.pedestrians?.pause();
    await this.flightRecorder.stop('session_exit');
    this.traffic?.dispose(); this.traffic = null;
    this.pedestrians?.dispose(); this.pedestrians = null;
    this.birds?.dispose(); this.birds = null;
    this.setCacheOnlyPractice(false);
    this.gameLoop?.stop();
    this.droneAudio.dispose();
    this.gameLoop = null;
    this.activeBackend?.dispose();
    this.activeBackend = null;
    this.isStarting = false;
    if (this.isCesiumInitialized()) {
      this.cesiumManager.teardownGlobeToggle();
      this.cesiumManager.hideContainer();
    }
    this.spawnOrigin = null;
    useStore.getState().updateNavigation(null);
    useStore.getState().resetSession();
  }

  startRecording(): Promise<void> {
    const store = useStore.getState();
    if (store.phase !== 'FLYING' || this.exitPromise) {
      store.setRecording({ ...store.recording, status: store.recording.status === 'ready' ? 'ready' : 'error',
        error: { code: 'not_flying', message: 'Resume the flight before recording.' } });
      return Promise.resolve();
    }
    return this.flightRecorder.start();
  }

  stopRecording(): Promise<void> { return this.flightRecorder.stop(); }
  downloadRecording(): void { this.flightRecorder.download(); }
  discardRecording(): void { this.flightRecorder.discard(); }

  exportTelemetry(): void {
    const report = this.gameLoop?.exportTelemetryReport();
    if (!report) return;
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const stamp = report.recordedAt.replace(/[:.]/g, '-');
    const link = document.createElement('a');
    link.href = url;
    link.download = `flight-telemetry-${stamp}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.endSession();
    await this.flightRecorder.dispose();
  }

  getSpawnOrigin(): SpawnOrigin | null {
    return this.spawnOrigin;
  }

  getGameLoop(): GameLoop | null {
    return this.gameLoop;
  }
}
