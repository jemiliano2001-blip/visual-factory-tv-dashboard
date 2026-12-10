import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { auth, isVerifiedRealUser } from '../firebase';
import {
  INTERVALO_LATIDO_HUB_MS,
  THROTTLE_RUTA_HUB_MS,
  escribirPresenciaDashboard,
  type EstadoPresenciaHub,
} from '../services/presenciaHub';

export default function PresenciaHubTracker() {
  const { pathname } = useLocation();
  const [usuario, setUsuario] = useState<User | null>(auth.currentUser);
  const rutaRef = useRef(pathname || '/');
  const ultimoEnvioRef = useRef<{ ruta: string; ms: number }>({ ruta: '', ms: 0 });

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUsuario(u);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    rutaRef.current = pathname || '/';
  }, [pathname]);

  const verificado = isVerifiedRealUser(usuario);
  const uid = verificado && usuario ? usuario.uid : null;
  const email = verificado && usuario ? (usuario.email ?? null) : null;

  useEffect(() => {
    if (!uid || !email) return;

    const enviar = (estado: EstadoPresenciaHub, forzar = false) => {
      const rutaActual = rutaRef.current || '/';
      const ahora = Date.now();
      if (
        !forzar &&
        estado === 'en_linea' &&
        ultimoEnvioRef.current.ruta === rutaActual &&
        ahora - ultimoEnvioRef.current.ms < THROTTLE_RUTA_HUB_MS
      ) {
        return;
      }
      ultimoEnvioRef.current = { ruta: rutaActual, ms: ahora };
      void escribirPresenciaDashboard(uid, email, rutaActual, estado);
    };

    const enviarSiVisible = (forzar = false) => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      enviar('en_linea', forzar);
    };

    enviarSiVisible(true);

    const intervalo = window.setInterval(() => {
      enviarSiVisible(true);
    }, INTERVALO_LATIDO_HUB_MS);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        enviar('ausente', true);
      } else {
        enviar('en_linea', true);
      }
    };

    const onPageHide = () => {
      enviar('ausente', true);
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      window.clearInterval(intervalo);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [uid, email]);

  useEffect(() => {
    if (!uid || !email) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

    const rutaActual = pathname || '/';
    const ahora = Date.now();
    if (
      ultimoEnvioRef.current.ruta === rutaActual &&
      ahora - ultimoEnvioRef.current.ms < THROTTLE_RUTA_HUB_MS
    ) {
      return;
    }
    if (
      ultimoEnvioRef.current.ms > 0 &&
      ahora - ultimoEnvioRef.current.ms < THROTTLE_RUTA_HUB_MS &&
      ultimoEnvioRef.current.ruta !== rutaActual
    ) {
      const timer = window.setTimeout(() => {
        if (document.visibilityState !== 'hidden') {
          ultimoEnvioRef.current = { ruta: rutaActual, ms: Date.now() };
          void escribirPresenciaDashboard(uid, email, rutaActual, 'en_linea');
        }
      }, THROTTLE_RUTA_HUB_MS - (ahora - ultimoEnvioRef.current.ms));
      return () => window.clearTimeout(timer);
    }

    ultimoEnvioRef.current = { ruta: rutaActual, ms: ahora };
    void escribirPresenciaDashboard(uid, email, rutaActual, 'en_linea');
  }, [pathname, uid, email]);

  return null;
}
