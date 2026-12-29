import type { StateCreator } from "zustand";

export type SimPhase = "PICKER" | "FLYING" | "PAUSED";
export type WorldMode = "cesium" | "fpvmap";

export interface SessionSlice {
  phase: SimPhase;
  worldMode: WorldMode;
  setWorldMode: (mode: WorldMode) => void;
  cacheOnlyPractice: boolean;
  setCacheOnlyPractice: (enabled: boolean) => void;
  location: { lat: number; lng: number; name: string } | null;
  setPhase: (phase: SimPhase) => void;
  setLocation: (location: { lat: number; lng: number; name: string }) => void;
  resetSession: () => void;
}

export const createSessionSlice: StateCreator<SessionSlice> = (set) => ({
  phase: "PICKER",
  worldMode: "cesium",
  setWorldMode: (worldMode) => set({ worldMode }),
  cacheOnlyPractice: false,
  setCacheOnlyPractice: cacheOnlyPractice => set({ cacheOnlyPractice }),
  location: null,
  setPhase: (phase) => set({ phase }),
  setLocation: (location) => set({ location }),
  resetSession: () => set({ phase: "PICKER", worldMode: "cesium", location: null }),
});
