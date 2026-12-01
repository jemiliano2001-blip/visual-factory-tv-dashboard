import type { Shortcut } from '../../services/mobileLookup';

const SHORTCUTS: ReadonlyArray<{ id: Shortcut; label: string }> = [
  { id: 'overdue', label: 'Vencidas' },
  { id: 'soon', label: 'Por vencer' },
  { id: 'mine', label: 'Mis órdenes' },
];

interface MobileShortcutsProps {
  counts: Record<Shortcut, number>;
  active: Record<Shortcut, boolean>;
  onToggle: (id: Shortcut) => void;
}

export default function MobileShortcuts({ counts, active, onToggle }: MobileShortcutsProps) {
  return (
    <div className="grid grid-cols-3 gap-2" role="group" aria-label="Atajos">
      {SHORTCUTS.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          aria-pressed={active[id]}
          onClick={() => onToggle(id)}
          className={`flex min-h-11 flex-col items-center justify-center rounded-lg border px-1 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            active[id] ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-muted-foreground'
          }`}
        >
          <span className="font-mono-data text-base font-bold tabular-nums">{counts[id]}</span>
          {label}
        </button>
      ))}
    </div>
  );
}
