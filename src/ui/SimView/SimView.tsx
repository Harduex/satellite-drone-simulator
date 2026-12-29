import { HUD } from './HUD';
import { PauseMenu } from './PauseMenu';
import { CrashFlash } from './CrashFlash';
import { LiveSticks } from './LiveSticks';
import type { SimSession } from '../../game/SimSession';
import { useStore } from '../../store';
import styles from './SimView.module.css';
import { RecoveryPrompt } from './RecoveryPrompt';

interface Props {
  session: SimSession;
  isPaused: boolean;
  onOpenPlaces?: () => void;
}

export function SimView({ session, isPaused, onOpenPlaces }: Props) {
  const worldMode = useStore((s) => s.worldMode);

  return (
    <div className={`${styles.root} ${isPaused ? styles.paused : ''}`}>
      {/* World canvas (CesiumJS or FpvMap Three.js) renders behind this */}
      <HUD locationName={session.getSpawnOrigin()?.name ?? ''} />
      <LiveSticks />
      <CrashFlash />
      {!isPaused && <RecoveryPrompt />}
      {isPaused && (
        <PauseMenu
          worldMode={worldMode}
          onResume={() => session.resume()}
          onOpenPlaces={onOpenPlaces}
          onRestart={() => { session.reset(); session.resume(); }}
          onRandomLocation={() => session.flyToRandomLocation()}
          onSaveCurrentAsDefault={() => session.saveCurrentLocationAsDefault()}
          onCopyLocation={() => session.copyLocationLink()}
          onExportTelemetry={() => session.exportTelemetry()}
          onChangeLocation={() => session.changeLocationFromPause()}
        />
      )}
    </div>
  );
}
