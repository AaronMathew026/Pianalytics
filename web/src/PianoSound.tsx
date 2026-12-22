// At the top of every screen: whether the piano is there, and the button that mutes it in the app.
import { PlugZap, Volume2, VolumeX } from 'lucide-react';
import { useEffect } from 'react';
import { retrySound, useLive, wakeSound, type Live } from './audio/live';
import { isTyping } from './learn/input';
import { updateSettings, useSettings } from './prefs';

function words(l: Live): { text: string; title?: string; dot?: string } {
  switch (l.piano) {
    case 'connected':
      return { text: l.port ?? 'Your piano', dot: 'live', title: `${l.port ?? 'Your piano'} is connected` };
    case 'busy':
      return { text: 'Piano in use', dot: 'err', title: `Another program is using ${l.port ?? 'the piano'}. Close it and the piano is picked up here.` };
    case 'disconnected':
      return { text: 'Piano unplugged', dot: 'err', title: 'It is picked up again when you plug it in' };
    default:
      return { text: 'No piano', title: 'Plug your piano in by USB and switch it on: you will hear it here' };
  }
}

/** `compact`: only the button, where the screen already says which piano is there. */
export function PianoSound({ compact }: { compact?: boolean }) {
  const live = useLive();
  const muted = useSettings()?.settings.midi.muted ?? false;
  const toggle = () => {
    void wakeSound();
    updateSettings({ midi: { muted: !muted } });
  };
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.code !== 'KeyM' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  });
  if (live.sound === 'error')
    return (
      <button type="button" className="btn small piano-sound-fix" title={live.error} onClick={retrySound}>
        <VolumeX aria-hidden="true" /> No sound. Try again
      </button>
    );
  if (live.blocked && !muted)
    return (
      <button type="button" className="btn small piano-sound-fix" onClick={() => void wakeSound()}>
        <PlugZap aria-hidden="true" /> Turn on the sound
      </button>
    );
  const w = words(live);
  return (
    <div className={`piano-sound${muted ? ' muted-now' : ''}`} role="group" aria-label="Piano sound">
      {!compact && (
        <span className="piano-sound-name" title={w.title} role="status">
          {w.dot && <span className={`dot ${w.dot}`} />}
          <span className="truncate">{w.text}</span>
        </span>
      )}
      <button type="button" aria-pressed={muted} aria-label="Mute my piano" title={muted ? 'Hear my piano again (M)' : 'Mute my piano (M)'} onClick={toggle}>
        {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
        {muted && <span>Muted</span>}
      </button>
    </div>
  );
}
