import { useEffect, useCallback, useState } from 'react';
import { useStore } from '../store';
import { LocationPicker } from './LocationPicker/LocationPicker';
import { SimView } from './SimView/SimView';
import { ServiceProvider, useServices } from './ServiceProvider';
import { DeveloperOverlay } from './DeveloperOverlay/DeveloperOverlay';
import { PlacesDialog } from './Places/PlacesDialog';
import type { SavedLocation } from '../store/settingsSlice';
import { RecordingControls } from './RecordingControls/RecordingControls';

export function App() {
  return (
    <ServiceProvider>
      <AppContent />
    </ServiceProvider>
  );
}

function AppContent() {
  const phase = useStore((s) => s.phase);
  const worldMode = useStore((s) => s.worldMode);
  const [places, setPlaces] = useState<{ selection: SavedLocation | null } | null>(null);
  const { simSession } = useServices();

  // ESC key handler
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.code !== 'Escape') return;
    const store = useStore.getState();
    if (store.phase === 'FLYING') {
      simSession.pause();
    } else if (store.phase === 'PAUSED') {
      simSession.resume();
    }
  }, [simSession]);

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);

  const hideLocationPicker = phase !== 'PICKER' && worldMode === 'fpvmap';

  return (
    <>
      <RecordingControls session={simSession} />
      <DeveloperOverlay session={simSession} />
      {!hideLocationPicker && (
        <LocationPicker compact={phase !== 'PICKER'}
          onOpenPlaces={selection => setPlaces({ selection })}
          onFlyHere={(location) => simSession.startSession(location)}
          onFlyFpvMap={(map, spawnId) => simSession.startFpvMapSession(map, spawnId)}
        />
      )}
      {(phase === 'FLYING' || phase === 'PAUSED') && (
        <SimView
          session={simSession}
          isPaused={phase === 'PAUSED'}
          onOpenPlaces={() => setPlaces({ selection: simSession.getCurrentLocationForPicker() })}
        />
      )}
      {places && <PlacesDialog selection={places.selection} onClose={() => setPlaces(null)}
        onLaunch={location => simSession.launchSavedPlace(location)}
        onReturnToPicker={async () => { await simSession.endSession(); setPlaces(null); }} />}
    </>
  );
}
