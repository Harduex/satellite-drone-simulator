import type { StateCreator } from "zustand";
import type { PhysicsConfig, RatesConfig } from "../core/physics/types";
import type { AxisMapping } from "../core/input/AxisMapper";
import { FlightMode } from "../core/flight-controller/FlightModes";
import { SettingsPersistence } from "./SettingsPersistence";
import { WIND_PRESETS } from "../core/physics/WindConfig";
import { currentAircraft, type EnvironmentPreferences } from './EnvironmentPreferences';

export interface SavedLocation {
  lat: number;
  lng: number;
  name: string;
}

export interface SettingsSlice {
  axisMapping: AxisMapping | null;
  rates: RatesConfig;
  physicsConfig: PhysicsConfig;
  flightMode: FlightMode;
  fov: number;
  cameraTilt: number;
  godMode: boolean;
  audioVolume: number;
  showStickOverlay: boolean;
  minimapCollapsed: boolean;
  setMinimapCollapsed: (collapsed: boolean) => void;
  realTimeOfDay: boolean;
  roadTrafficEnabled: boolean;
  pedestriansEnabled: boolean;
  birdsEnabled: boolean;
  setPedestriansEnabled: (enabled: boolean) => void;
  setRoadTrafficEnabled: (enabled: boolean) => void;
  setBirdsEnabled: (enabled: boolean) => void;
  setRealTimeOfDay: (enabled: boolean) => void;
  setWindPreset: (preset: keyof typeof WIND_PRESETS) => void;
  defaultLocation: SavedLocation | null;
  pickerInitialLocation: SavedLocation | null;
  setAxisMapping: (mapping: AxisMapping) => void;
  setRates: (rates: Partial<RatesConfig>) => void;
  setEnvironmentPreferences: (config: Partial<EnvironmentPreferences>) => void;
  setFlightMode: (mode: FlightMode) => void;
  setFov: (fov: number) => void;
  setCameraTilt: (tilt: number) => void;
  setGodMode: (enabled: boolean) => void;
  setAudioVolume: (volume: number) => void;
  setShowStickOverlay: (enabled: boolean) => void;
  setDefaultLocation: (location: SavedLocation) => void;
  setPickerInitialLocation: (location: SavedLocation | null) => void;
  clearPickerInitialLocation: () => void;
}

export const createSettingsSlice: StateCreator<SettingsSlice> = (set) => ({
  axisMapping: null,
  rates: SettingsPersistence.readRates(),
  physicsConfig: SettingsPersistence.readPhysicsConfig(),
  flightMode: FlightMode.ACRO,
  fov: SettingsPersistence.readFov(),
  cameraTilt: SettingsPersistence.readCameraTilt(),
  godMode: SettingsPersistence.readGodMode(),
  audioVolume: SettingsPersistence.readAudioVolume(),
  showStickOverlay: SettingsPersistence.readShowStickOverlay(),
  minimapCollapsed: SettingsPersistence.readMinimapCollapsed(),
  setMinimapCollapsed: (collapsed) => {
    SettingsPersistence.writeMinimapCollapsed(collapsed);
    set({ minimapCollapsed: collapsed });
  },
  realTimeOfDay: SettingsPersistence.readRealTimeOfDay(),
  roadTrafficEnabled: SettingsPersistence.readRoadTrafficEnabled(),
  pedestriansEnabled: SettingsPersistence.readPedestriansEnabled(),
  birdsEnabled: SettingsPersistence.readBirdsEnabled(),
  setPedestriansEnabled: enabled => {
    SettingsPersistence.writePedestriansEnabled(enabled);
    set({ pedestriansEnabled: enabled });
  },
  setRoadTrafficEnabled: enabled => {
    SettingsPersistence.writeRoadTrafficEnabled(enabled);
    set({ roadTrafficEnabled: enabled });
  },
  setBirdsEnabled: enabled => {
    SettingsPersistence.writeBirdsEnabled(enabled);
    set({ birdsEnabled: enabled });
  },
  setRealTimeOfDay: (enabled) => {
    SettingsPersistence.writeRealTimeOfDay(enabled);
    set({ realTimeOfDay: enabled });
  },
  setWindPreset: (preset) => set((state) => {
    const next = currentAircraft({ ...state.physicsConfig, ...WIND_PRESETS[preset] });
    SettingsPersistence.writePhysicsConfig(next);
    return { physicsConfig: next };
  }),
  defaultLocation: SettingsPersistence.readDefaultLocation(),
  pickerInitialLocation: null,
  setAxisMapping: (mapping) => set({ axisMapping: mapping }),
  setRates: (rates) =>
    set((state) => {
      const next = { ...state.rates, ...rates };
      SettingsPersistence.writeRates(next);
      return { rates: next };
    }),
  setEnvironmentPreferences: (config) =>
    set((state) => {
      const combined = { ...state.physicsConfig, ...config };
      const next = currentAircraft(combined);
      SettingsPersistence.writePhysicsConfig(next);
      return { physicsConfig: next };
    }),
  setFlightMode: (mode) => set({ flightMode: mode }),
  setFov: (fov) => {
    const clamped = Math.max(60, Math.min(140, fov));
    SettingsPersistence.writeFov(clamped);
    set({ fov: clamped });
  },
  setCameraTilt: (tilt) => {
    const clamped = Math.max(0, Math.min(45, tilt));
    SettingsPersistence.writeCameraTilt(clamped);
    set({ cameraTilt: clamped });
  },
  setGodMode: (enabled) => {
    SettingsPersistence.writeGodMode(enabled);
    set({ godMode: enabled });
  },
  setAudioVolume: (volume) => {
    if (!Number.isFinite(volume)) return;
    const clamped = Math.max(0, Math.min(1, volume));
    SettingsPersistence.writeAudioVolume(clamped);
    set({ audioVolume: clamped });
  },
  setShowStickOverlay: (enabled) => {
    SettingsPersistence.writeShowStickOverlay(enabled);
    set({ showStickOverlay: enabled });
  },
  setDefaultLocation: (location) => {
    if (!SettingsPersistence.isFiniteLatLng(location.lat, location.lng)) return;
    SettingsPersistence.writeDefaultLocation(location);
    set({ defaultLocation: location });
  },
  setPickerInitialLocation: (location) => set({ pickerInitialLocation: location }),
  clearPickerInitialLocation: () => set({ pickerInitialLocation: null }),
});
