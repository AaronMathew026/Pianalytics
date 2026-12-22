// The piece's cover behind its falling notes, if the person wants that (Settings > Falling notes).
import { useEffect } from 'react';
import type { Piece } from './api';
import { CENTRED } from './crop';
import { bitmap, loadBlob } from './pictures';
import { useSettings } from './prefs';
import { setBackdrop } from './viz/visualiser';

export function useBackdrop(piece: Piece | null | undefined) {
  const look = useSettings()?.settings.look;
  const cover = piece?.cover, id = piece?.id;
  const wanted = look?.backdrop === 'cover' && cover?.kind === 'picture' && !!cover.v;
  const dim = look?.backdrop_dim ?? 0.75;
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    // the original: the stage is taller than a cover. The crop says which part matters.
    void loadBlob(`/api/pictures/${id}?part=source`)
      .then((b) => b && bitmap(b))
      .then((picture) => live && picture && setBackdrop({ picture, crop: { ...(cover?.crop ?? CENTRED), zoom: 1 }, dim }), () => undefined);
    return () => {
      live = false;
      setBackdrop(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, id, cover?.v, dim]);
}
