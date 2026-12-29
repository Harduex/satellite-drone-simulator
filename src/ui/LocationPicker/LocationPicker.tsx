import { useRef, useEffect, useState } from 'react';
import { MapController } from './MapController';
import { SettingsDialog } from '../Settings/SettingsDialog';
import { FlightBrand } from '../FlightBrand';
import controls from '../controls.module.css';
import type { SavedLocation } from '../../store/settingsSlice';
import { useStore } from '../../store';
import { getRandomLocation } from '../../game/randomLocation';
import { parseFpvMap } from '../../world/fpvmap/parseFpvMap';
import type { ParsedFpvMap } from '../../world/fpvmap/types';
import css from './LocationPicker.module.css';
import { FlightMinimap } from '../SimView/FlightMinimap';
import minimapCss from '../SimView/FlightMinimap.module.css';

interface Props {
  compact?: boolean;
  onOpenPlaces?: (selection: SavedLocation | null) => void;
  onFlyHere: (location: { lon: number; lat: number; name: string; random?: boolean }) => Promise<void>;
  onFlyFpvMap?: (map: ParsedFpvMap, spawnId?: string) => Promise<void>;
}

export function LocationPicker({ onFlyHere, onFlyFpvMap, onOpenPlaces, compact = false }: Props) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mapControllerRef = useRef<MapController | null>(null);
  const selectionGeneration = useRef(0);
  const defaultLocation = useStore((s) => s.defaultLocation);
  const pickerInitialLocation = useStore((s) => s.pickerInitialLocation);
  const clearPickerInitialLocation = useStore((s) => s.clearPickerInitialLocation);
  const [selectedLocation, setSelectedLocation] = useState<{
    lat: number;
    lng: number;
    name: string;
    random?: boolean;
  } | null>(null);
  const [loadedFpvMap, setLoadedFpvMap] = useState<ParsedFpvMap | null>(null);
  const [selectedSpawnId, setSelectedSpawnId] = useState<string>('');
  const [loadingMapFile, setLoadingMapFile] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [locatingUser, setLocatingUser] = useState(false);
  const [locatingQuery, setLocatingQuery] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [randomizing, setRandomizing] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const collapsed = useStore(s => s.minimapCollapsed);
  const setCollapsed = useStore(s => s.setMinimapCollapsed);
  const navigation = useStore(s => s.navigation);

  useEffect(() => {
    const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string;
    if (!apiKey || !mapContainerRef.current || !searchInputRef.current) {
      if (!apiKey) setMapError('Google Maps API key not configured');
      return;
    }

    const controller = new MapController();
    const fallbackCenter = { lat: 48.8584, lng: 2.2945 };
    const seededLocation = pickerInitialLocation ?? defaultLocation;
    const initialCenter = seededLocation
      ? { lat: seededLocation.lat, lng: seededLocation.lng }
      : fallbackCenter;

    controller.onLocationSelect = (loc) => {
      selectionGeneration.current++;
      setSelectedLocation(loc);
    };
    controller
      .init(
        mapContainerRef.current,
        apiKey,
        searchInputRef.current,
        initialCenter,
        seededLocation ?? undefined,
      )
      .then(ready => { if (ready) setMapReady(true); })
      .catch((e) => {
        setMapError(`Failed to load Google Maps: ${String(e)}`);
      });
    mapControllerRef.current = controller;

    if (pickerInitialLocation) {
      clearPickerInitialLocation();
    }

    return () => {
      controller.destroy();
      mapControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!mapReady) return;
    mapControllerRef.current?.setFlightMode(compact);
    if (!compact && pickerInitialLocation) {
      const { lat, lng } = pickerInitialLocation;
      mapControllerRef.current?.setMarker(lat, lng);
      mapControllerRef.current?.flyTo(lat, lng, 16);
      setSelectedLocation(pickerInitialLocation);
      clearPickerInitialLocation();
    }
  }, [compact, mapReady, pickerInitialLocation, clearPickerInitialLocation]);

  useEffect(() => {
    if (compact && !collapsed && navigation && mapReady) mapControllerRef.current?.updateFlight(navigation);
  }, [compact, collapsed, navigation, mapReady]);

  const handleLoadMapFile = async (file: File | null | undefined) => {
    if (!file || launching || loadingMapFile) return;
    setLoadingMapFile(true);
    setLaunchError(null);
    try {
      const buffer = await file.arrayBuffer();
      const parsed = await parseFpvMap(buffer, file.name);
      setLoadedFpvMap(parsed);
      setSelectedSpawnId(parsed.manifest.spawns[0]?.id ?? '');
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : 'Unable to load .fpvmap file.');
    } finally {
      setLoadingMapFile(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleFlyHere = async () => {
    if (launching || randomizing || locatingQuery || loadingMapFile) return;
    if (loadedFpvMap && onFlyFpvMap) {
      setLaunching(true);
      setLaunchError(null);
      try {
        await onFlyFpvMap(loadedFpvMap, selectedSpawnId || undefined);
      } catch (err) {
        setLaunchError(err instanceof Error ? err.message : 'Unable to start flight in this .fpvmap.');
      } finally {
        setLaunching(false);
      }
      return;
    }
    if (!selectedLocation) return;
    setLaunching(true);
    setLaunchError(null);
    try {
      await onFlyHere({
        lon: selectedLocation.lng,
        lat: selectedLocation.lat,
        name: selectedLocation.name,
        random: selectedLocation.random,
      });
    } catch {
      setLaunchError(selectedLocation.random
        ? 'No usable Google 3D geometry found. Try Random again or choose a location.'
        : 'Unable to start flight. Check your Cesium ion token and access to Google Photorealistic 3D Tiles, then retry.');
    } finally {
      setLaunching(false);
    }
  };

  const handleMyLocation = () => {
    const ctrl = mapControllerRef.current;
    if (!ctrl || locatingUser || launching || randomizing || locatingQuery) return;
    setLocatingUser(true);
    ctrl.goToCurrentLocation()
      .catch((e) => console.warn("Geolocation failed:", e))
      .finally(() => setLocatingUser(false));
  };

  const handleRandomLocation = async () => {
    const ctrl = mapControllerRef.current;
    if (!ctrl || launching || randomizing || locatingQuery) return;
    const generation = ++selectionGeneration.current;
    setRandomizing(true);
    try {
      const loc = await getRandomLocation();
      if (mapControllerRef.current !== ctrl || generation !== selectionGeneration.current) return;
      ctrl.setMarker(loc.lat, loc.lng);
      ctrl.flyTo(loc.lat, loc.lng, 15);
      setSelectedLocation(loc);
      setLaunchError(null);
      if (searchInputRef.current) searchInputRef.current.value = loc.name;
    } catch {
      setLaunchError('Unable to select a random urban location. Try again.');
    } finally {
      setRandomizing(false);
    }
  };

  const handleLocate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const query = searchInputRef.current?.value?.trim();
    const ctrl = mapControllerRef.current;
    if (!ctrl || !query || launching || randomizing || locatingQuery) return;

    setLocatingQuery(true);
    setLaunchError(null);
    try {
      await ctrl.locateQuery(query);
    } catch {
      setLaunchError('Location not found. Check address or coordinates and try again.');
    } finally {
      setLocatingQuery(false);
    }
  };

  const busy = launching || randomizing || locatingQuery || loadingMapFile;
  const canFly = Boolean((loadedFpvMap && onFlyFpvMap) || selectedLocation);

  return (
    <div
      className={compact ? `${minimapCss.panel} ${collapsed ? minimapCss.collapsed : ''}` : css.root}
      onDragOver={!compact ? (e) => { e.preventDefault(); if (!dragActive) setDragActive(true); } : undefined}
      onDragLeave={!compact ? (e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragActive(false); } : undefined}
      onDrop={!compact ? (e) => {
        e.preventDefault();
        setDragActive(false);
        void handleLoadMapFile(e.dataTransfer?.files?.[0]);
      } : undefined}
    >
      <div className={compact ? `${minimapCss.mapClip} ${collapsed ? minimapCss.hidden : ''}` : css.mapContainer}>
        <div ref={mapContainerRef} className={compact ? minimapCss.map : minimapCss.mapFull} />
      </div>
      {compact && <FlightMinimap collapsed={collapsed} onToggle={() => setCollapsed(!collapsed)} error={mapError} />}
      <div hidden={compact}>
        <header className={css.header}><FlightBrand />
          <button className={controls.quiet} onClick={() => setShowSettings(true)}>Settings</button>
        </header>
        {mapError && <div role="alert" className={css.errorOverlay}>
          <h1>Google Map unavailable</h1><p>{mapError}</p><p>You can still load an offline <strong>.fpvmap</strong> file below, or check your API configuration and reload.</p>
        </div>}
        {dragActive && (
          <div className={css.dropOverlay} aria-live="polite">
            <span>Drop a <strong>.fpvmap</strong> file to load</span>
          </div>
        )}
        <main className={css.launchDock} aria-label="Choose flight location" aria-busy={busy}>
          <div className={css.discovery}>
            <form onSubmit={handleLocate} className={css.searchForm}>
              <label className={css.searchBar}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></svg>
                <input
                  ref={searchInputRef}
                  type="text"
                  aria-label="Search location"
                  placeholder="Search a place or coordinates"
                  className={css.searchInput}
                  disabled={!mapReady || busy}
                />
                <button
                  type="submit"
                  onClick={handleLocate}
                  title="Locate"
                  aria-label="Locate address or coordinates"
                  disabled={!mapReady || busy}
                  className={css.locateBtn}
                >
                  {locatingQuery ? 'Locating…' : 'Locate'}
                </button>
              </label>
            </form>
            <div className={css.discoveryActions}>
              <button
                type="button"
                className={controls.quiet}
                disabled={busy}
                title="Load a single-file .fpvmap"
                onClick={() => fileInputRef.current?.click()}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m0 0-4 4m4-4 4 4M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></svg>
                {loadingMapFile ? 'Loading…' : 'Load Map'}
              </button>
              {onOpenPlaces && <button type="button" className={controls.quiet} disabled={busy}
                onClick={() => onOpenPlaces(selectedLocation)}>Places</button>}
              <button onClick={handleRandomLocation} title="Random location" disabled={!mapReady || busy} className={controls.quiet}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m17 3 4 4-4 4M3 17h3c5 0 5-10 10-10h5M17 13l4 4-4 4M3 7h3c2 0 3 1 4 3m4 4c1 2 2 3 4 3h3" /></svg>
                {randomizing ? 'Choosing…' : 'Random location'}
              </button>
              <button onClick={handleMyLocation} disabled={!mapReady || locatingUser || busy} title="Go to my location" className={controls.quiet}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2" /><path d="M12 2v3m0 14v3M2 12h3m14 0h3" /></svg>
                {locatingUser ? 'Locating…' : 'My location'}
              </button>
            </div>
          </div>
          {loadedFpvMap ? (
            <div className={css.destination}>
              <svg className={css.locationIcon} viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7l6-3 6 3 6-3v13l-6 3-6-3-6 3V7Z" /><path d="M9 4v13m6-10v13" /></svg>
              <div className={css.place}>
                <div className={css.fpvMapHeader}>
                  <h1 title={loadedFpvMap.manifest.name}>{loadedFpvMap.manifest.name}</h1>
                  <button
                    type="button"
                    className={css.clearMapBtn}
                    disabled={busy}
                    onClick={() => { setLoadedFpvMap(null); setSelectedSpawnId(''); setLaunchError(null); }}
                  >
                    Clear
                  </button>
                </div>
                <span>
                  {[
                    'Offline .fpvmap',
                    loadedFpvMap.manifest.author,
                    loadedFpvMap.manifest.license,
                  ].filter(Boolean).join(' · ')}
                </span>
                {loadedFpvMap.manifest.spawns.length > 1 && (
                  <label className={css.spawnRow}>
                    <span>Spawn</span>
                    <select
                      aria-label="Spawn point"
                      className={css.spawnSelect}
                      value={selectedSpawnId}
                      disabled={busy}
                      onChange={(e) => setSelectedSpawnId(e.target.value)}
                    >
                      {loadedFpvMap.manifest.spawns.map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </div>
          ) : (
            <div className={css.destination}>
              <svg className={css.locationIcon} viewBox="0 0 24 24" aria-hidden="true"><path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z" /><circle cx="12" cy="10" r="2.5" /></svg>
              <div className={css.place}>
                <h1 title={selectedLocation?.name}>{selectedLocation?.name ?? 'Choose a flight location'}</h1>
                <span>{selectedLocation
                  ? `${Math.abs(selectedLocation.lat).toFixed(4)}°${selectedLocation.lat >= 0 ? 'N' : 'S'} / ${Math.abs(selectedLocation.lng).toFixed(4)}°${selectedLocation.lng >= 0 ? 'E' : 'W'}`
                  : 'Click the map, search above, or load an offline .fpvmap.'}</span>
              </div>
            </div>
          )}
          <div className={css.launchAction}>
            <button onClick={handleFlyHere} disabled={!canFly || busy} className={controls.primary}>
              {launching ? 'Loading...' : 'Fly Here'}
            </button>
          </div>
          {launchError && <p role="alert" className={css.launchError}>{launchError}</p>}
        </main>
        <input
          ref={fileInputRef}
          type="file"
          accept=".fpvmap,.zip"
          className={css.hiddenFileInput}
          onChange={(e) => void handleLoadMapFile(e.target.files?.[0])}
        />
        {!compact && showSettings && <SettingsDialog onClose={() => setShowSettings(false)} />}
      </div>
    </div>
  );
}
