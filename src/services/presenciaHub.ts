import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { dbHub } from '../firebase';

export type EstadoPresenciaHub = 'en_linea' | 'ausente' | 'desconectado';

export const INTERVALO_LATIDO_HUB_MS = 90_000;
export const THROTTLE_RUTA_HUB_MS = 15_000;

/**
 * Reporta presencia del usuario autenticado hacia `presencia/{uid}` en la base
 * `compras-americanas` compartida con SMV Hub. Nunca lanza errores hacia la UI.
 */
export async function escribirPresenciaDashboard(
  uid: string,
  email: string,
  ruta: string,
  estado: EstadoPresenciaHub,
): Promise<void> {
  if (!uid || !email) return;
  try {
    await setDoc(doc(dbHub, 'presencia', uid), {
      email: email.trim().toLowerCase(),
      ruta: (ruta || '/').slice(0, 120),
      estado,
      app: 'dashboard',
      ultimoLatido: serverTimestamp(),
    });
  } catch {
    // Silencioso: nunca interrumpir la vista TV ni el panel Admin.
  }
}
