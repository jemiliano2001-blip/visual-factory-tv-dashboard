/**
 * Barra de control flotante para la TV. Aparece solo cuando el mouse se acerca
 * a su zona (arriba-centro) y se oculta apenas se aleja — en la tele de pared,
 * sin mouse, nunca aparece. Deja a los ingenieros filtrar al instante por
 * cliente / estado / texto y pausar la rotación.
 */
import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Search, Pause, Play, X, SlidersHorizontal, ChevronUp } from 'lucide-react';
import { Input } from './ui/input';
import { Button } from './ui/button';
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from './ui/select';
import { useProximityVisible } from '../hooks/useProximityVisible';
import { getSmartCompanyName } from '../utils/customerNames';

const ALL_CLIENTS = '__all__';

export type StatusFilter = 'all' | 'overdue' | 'pending' | 'delivered' | 'critical';

const STATUS_OPTIONS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: 'Todos los estados' },
  { value: 'overdue', label: 'Vencidas' },
  { value: 'critical', label: 'Críticas' },
  { value: 'pending', label: 'Pendientes' },
  { value: 'delivered', label: 'Entregadas' },
];

interface TVControlBarProps {
  isTVMode: boolean;
  clients: string[];
  clientFilter: string | null;
  onClient: (client: string | null) => void;
  statusFilter: StatusFilter;
  onStatus: (status: StatusFilter) => void;
  textFilter: string;
  onText: (text: string) => void;
  isPaused: boolean;
  onTogglePause: () => void;
  onClear: () => void;
}

const TVControlBar: React.FC<TVControlBarProps> = ({
  isTVMode, clients, clientFilter, onClient, statusFilter, onStatus, textFilter, onText, isPaused, onTogglePause, onClear,
}) => {
  const [anchorRef, near] = useProximityVisible<HTMLDivElement>(100, 250, 4000);
  const [hovering, setHovering] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const [dismissed, setDismissed] = useState(false);

  // La pausa solo existe en modo TV (en escritorio no hay rotación que pausar).
  const hasFilters = Boolean(clientFilter || textFilter || (isTVMode && isPaused) || statusFilter !== 'all');

  // Visible mientras el cursor esté cerca, encima de la barra o con un menú
  // abierto. El foco NO la fija: antes, tras usar el buscador o "Pausar" la barra
  // se quedaba pegada hasta hacer clic en otra parte.
  // "Ocultar barra" la esconde de inmediato y así se queda hasta que el cursor se aleja y vuelve.
  const visible = isTVMode ? (!dismissed && (near || hovering || menuOpen)) : true;
  useEffect(() => {
    if (!near) setDismissed(false);
  }, [near]);

  // Al ocultarse se suelta el foco, para que un campo invisible no capture teclas.
  useEffect(() => {
    if (!isTVMode || visible) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && anchorRef.current?.contains(active)) active.blur();
  }, [isTVMode, visible, anchorRef]);


  // ── Escritorio / TV: barra flotante por proximidad ─────────────────────────────
  const handleDismiss = () => {
    setHovering(false);
    setMenuOpen(false);
    setDismissed(true);
  };

  return (
    <div
      ref={isTVMode ? anchorRef : undefined}
      // En TV el contenedor tiene tamaño FIJO (aunque la barra esté oculta) para que
      // la zona de aproximación no se encoja ni cambie mientras se anima; no captura
      // clics (pointer-events-none), solo la barra en sí.
      className={isTVMode
        ? "pointer-events-none absolute left-1/2 top-1 z-50 flex h-[60px] w-[1100px] max-w-[96vw] -translate-x-1/2 justify-center"
        : "flex w-full justify-center py-2 mb-4 pointer-events-none"
      }
    >
      <AnimatePresence>
        {visible && (
          <motion.div
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: 0.2 }}
            className="pointer-events-auto"
            onPointerEnter={() => setHovering(true)}
            onPointerLeave={() => setHovering(false)}
          >
            <div className="glass-panel flex items-center gap-2 rounded-2xl px-3 py-2 shadow-overlay border border-input bg-popover/90 backdrop-blur-xl">
              <SlidersHorizontal className="ml-1 size-4 shrink-0 text-cyan-400" />

              <Select
                value={clientFilter ?? ALL_CLIENTS}
                onValueChange={(v) => onClient(v === ALL_CLIENTS ? null : v)}
                onOpenChange={setMenuOpen}
              >
                <SelectTrigger aria-label="Filtrar por cliente" className="h-10 w-[210px] text-xs font-semibold border-input bg-black/40">
                  <SelectValue placeholder="Todas las empresas">
                    {clientFilter ? getSmartCompanyName(clientFilter, 'header') : 'Todas las empresas'}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent className="max-h-[50vh] overflow-y-auto">
                  <SelectItem value={ALL_CLIENTS}>Todas las empresas</SelectItem>
                  {clients.map((c) => (
                    <SelectItem key={c} value={c}>
                      {getSmartCompanyName(c, 'header')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select
                value={statusFilter}
                onValueChange={(v) => onStatus(v as StatusFilter)}
                onOpenChange={setMenuOpen}
              >
                <SelectTrigger aria-label="Filtrar por estado" className="h-10 w-[170px] text-xs font-semibold border-input bg-black/40">
                  <SelectValue>
                    {STATUS_OPTIONS.find(o => o.value === statusFilter)?.label}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {STATUS_OPTIONS.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  aria-label="Buscar SO, PO, OT, ingeniero, producto o cliente"
                  value={textFilter}
                  onChange={(e) => onText(e.target.value)}
                  placeholder="SO, PO, OT o ingeniero…"
                  className="h-10 w-[260px] pl-9 text-xs border-input bg-black/40"
                />
              </div>

              {isTVMode && (
                <Button
                  type="button"
                  variant={isPaused ? 'default' : 'secondary'}
                  size="sm"
                  className="h-10 text-xs font-semibold gap-1.5"
                  onClick={onTogglePause}
                  title={isPaused ? 'Reanudar rotación automática' : 'Pausar rotación automática'}
                >
                  {isPaused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
                  {isPaused ? 'Reanudar' : 'Pausar'}
                </Button>
              )}

              {hasFilters && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-10 text-xs text-red-300 hover:bg-red-500/20 hover:text-red-200"
                  onClick={onClear}
                  title="Limpiar filtros"
                >
                  <X className="size-3.5 mr-1" /> Limpiar
                </Button>
              )}

              {isTVMode && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-10 rounded-lg text-muted-foreground hover:text-foreground ml-1"
                  onClick={handleDismiss}
                  title="Ocultar barra"
                >
                  <ChevronUp className="size-4" />
                </Button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default TVControlBar;
