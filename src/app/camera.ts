/** Accès à la caméra arrière principale. */

export interface CameraInfo {
  stream: MediaStream;
  label: string;
}

const BACK = /back|rear|arri[èe]re|dorsale|environment/i;
const FRONT = /front|avant|face ?time|selfie|user/i;
/** Objectifs à éviter : ultra grand-angle, téléobjectif, et caméras « fusionnées » qui en changent seules. */
const SPECIAL = /ultra|t[ée]l[ée]|double|dual|triple|grand[- ]angle|wide|macro|depth|profondeur|lidar|truedepth/i;

/**
 * Choisit la caméra arrière principale d'après les noms (disponibles après l'autorisation).
 * iPhone 16 : « Back Camera » / « Caméra arrière », et non « Back Ultra Wide Camera » ni
 * « Back Dual Wide Camera », qui bascule seule sur l'ultra grand-angle de près.
 * Android : « camera2 0, facing back » — la principale porte le plus petit numéro.
 */
export function pickMainBackCamera<T extends { deviceId: string; label: string; kind: string }>(
  devices: readonly T[],
): T | null {
  const back = devices.filter(
    (d) => d.kind === 'videoinput' && BACK.test(d.label) && !FRONT.test(d.label),
  );
  if (back.length === 0) return null;
  const score = (d: T): number => {
    const n = /camera2? (\d+)/i.exec(d.label);
    return (SPECIAL.test(d.label) ? 100 : 0) + (n ? Number(n[1]) : 0) + d.label.length / 1000;
  };
  return [...back].sort((a, b) => score(a) - score(b))[0]!;
}

const quality: MediaTrackConstraints = {
  width: { ideal: 1920 },
  height: { ideal: 1080 },
  frameRate: { ideal: 30 },
};

export async function openCamera(): Promise<CameraInfo> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new DOMException('getUserMedia indisponible', 'NotSupportedError');
  }
  let stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, ...quality },
  });
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const wanted = pickMainBackCamera(devices);
  const current = stream.getVideoTracks()[0];
  if (wanted?.deviceId && current && current.getSettings().deviceId !== wanted.deviceId) {
    const fallbackId = current.getSettings().deviceId;
    // iOS n'autorise qu'une capture à la fois : on libère avant de rouvrir.
    closeStream(stream);
    const open = (constraints: MediaTrackConstraints): Promise<MediaStream> =>
      navigator.mediaDevices.getUserMedia({ audio: false, video: { ...constraints, ...quality } });
    stream = await open({ deviceId: { exact: wanted.deviceId } }).catch(() =>
      open(fallbackId ? { deviceId: { ideal: fallbackId } } : { facingMode: { ideal: 'environment' } }),
    );
  }
  return { stream, label: stream.getVideoTracks()[0]?.label ?? '' };
}

export function closeStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => t.stop());
}

/** Message clair en français pour chaque refus possible. */
export function cameraErrorMessage(e: unknown): { title: string; text: string } {
  const name = e instanceof DOMException || e instanceof Error ? e.name : '';
  if (!globalThis.isSecureContext) {
    return {
      title: 'Adresse non sécurisée',
      text: 'La caméra ne marche qu’en HTTPS. Ouvre l’adresse qui commence par « https:// ».',
    };
  }
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return {
        title: 'Caméra refusée',
        text:
          'Sur iPhone : Réglages › Apps › Safari › Appareil photo › Autoriser, puis recharge la page. ' +
          'Dans Safari, tu peux aussi toucher le bouton à gauche de l’adresse, puis « Réglages du site web ».',
      };
    case 'NotFoundError':
    case 'OverconstrainedError':
      return { title: 'Aucune caméra trouvée', text: 'Cet appareil ne semble pas avoir de caméra utilisable.' };
    case 'NotReadableError':
    case 'AbortError':
      return {
        title: 'Caméra occupée',
        text: 'Une autre application utilise la caméra. Ferme-la, puis réessaie.',
      };
    default:
      return { title: 'Caméra indisponible', text: 'La caméra n’a pas démarré. Recharge la page et réessaie.' };
  }
}
