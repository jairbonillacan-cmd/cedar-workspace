import type { Meta, StoryObj } from '@storybook/react';
import { Calendar, CheckSquare, FileText, Search } from 'lucide-react';
import { type CSSProperties, useRef, useState } from 'react';
import { cn } from '../lib/cn';
import './design-tokens.stories.css';

type CSSVars = CSSProperties & {
  [key: `--${string}`]: string | number;
};

type CedarPaletteId =
  | 'oled'
  | 'cedar'
  | 'graphite'
  | 'crimson'
  | 'emerald'
  | 'cobalt'
  | 'violet'
  | 'rose';

interface PaletteSpec {
  id: CedarPaletteId;
  label: string;
  tone: string;
  lightAccent: string;
  darkAccent: string;
  orbCore: string;
  orbGlow: string;
}

const PALETTES: readonly [PaletteSpec, ...PaletteSpec[]] = [
  {
    id: 'oled',
    label: 'OLED',
    tone: 'Monocromo + terciario violeta',
    lightAccent: '#8b3fc7',
    darkAccent: '#b46df0',
    orbCore: '#222226',
    orbGlow: '#b46df0',
  },
  {
    id: 'cedar',
    label: 'Cedar',
    tone: 'Terracota cálida',
    lightAccent: '#b85324',
    darkAccent: '#e07a47',
    orbCore: '#b85324',
    orbGlow: '#f2a179',
  },
  {
    id: 'graphite',
    label: 'Graphite',
    tone: 'Pizarra fría',
    lightAccent: '#4f5563',
    darkAccent: '#9ba3b4',
    orbCore: '#4f5563',
    orbGlow: '#b9c1d1',
  },
  {
    id: 'crimson',
    label: 'Crimson',
    tone: 'Rojo coral cálido',
    lightAccent: '#d13639',
    darkAccent: '#f26b6e',
    orbCore: '#d13639',
    orbGlow: '#f89295',
  },
  {
    id: 'emerald',
    label: 'Emerald',
    tone: 'Verde botánico',
    lightAccent: '#1b8045',
    darkAccent: '#43c77a',
    orbCore: '#1b8045',
    orbGlow: '#6ee09e',
  },
  {
    id: 'cobalt',
    label: 'Cobalt',
    tone: 'Azul estudio',
    lightAccent: '#2563eb',
    darkAccent: '#609bff',
    orbCore: '#2563eb',
    orbGlow: '#8bb8ff',
  },
  {
    id: 'violet',
    label: 'Violet',
    tone: 'Amatista profunda',
    lightAccent: '#7c3aed',
    darkAccent: '#a77bff',
    orbCore: '#7c3aed',
    orbGlow: '#c5a5ff',
  },
  {
    id: 'rose',
    label: 'Rose',
    tone: 'Rosa estudio suave',
    lightAccent: '#bd3f7e',
    darkAccent: '#ee7db5',
    orbCore: '#bd3f7e',
    orbGlow: '#f6a8cf',
  },
];

interface ColorTokenSpec {
  token: string;
  lightHex: string;
  darkHex: string;
  usage: string;
}

const COLOR_TOKENS: readonly ColorTokenSpec[] = [
  { token: '--bg-canvas', lightHex: '#fbf9fc', darkHex: '#000000', usage: 'Lienzo base mate' },
  {
    token: '--bg-surface-lowest',
    lightHex: '#ffffff',
    darkHex: '#0a0a0b',
    usage: 'Nivel base del riel y contenedor',
  },
  {
    token: '--bg-surface',
    lightHex: '#ffffff',
    darkHex: '#141416',
    usage: 'Modales y tarjetas elevadas',
  },
  {
    token: '--bg-surface-low',
    lightHex: '#f4f2f6',
    darkHex: '#101012',
    usage: 'Editor, columnas y ajustes',
  },
  {
    token: '--bg-surface-subtle',
    lightHex: '#efedf0',
    darkHex: '#17171a',
    usage: 'Paneles secundarios',
  },
  {
    token: '--bg-surface-high',
    lightHex: '#e8e6ea',
    darkHex: '#202022',
    usage: 'Chips, píldoras y superficies elevadas',
  },
  {
    token: '--bg-surface-hover',
    lightHex: '#e4e2e6',
    darkHex: '#252528',
    usage: 'Estado hover de filas y botones',
  },
  {
    token: '--bg-surface-highest',
    lightHex: '#dfdde1',
    darkHex: '#28282b',
    usage: 'Controles activos suaves',
  },
  {
    token: '--bg-glass-inverted',
    lightHex: 'rgba(24,24,28,.72)',
    darkHex: 'rgba(228,226,229,.86)',
    usage: 'Menú flotante escarchado',
  },
  { token: '--text-primary', lightHex: '#1b1b1e', darkHex: '#e4e2e5', usage: 'Texto principal' },
  { token: '--text-secondary', lightHex: '#4a4c54', darkHex: '#a8aab2', usage: 'Fechas y notas' },
  {
    token: '--text-muted',
    lightHex: '#656770',
    darkHex: '#7e8088',
    usage: 'Metadatos WCAG AA',
  },
  {
    token: '--border-control',
    lightHex: '#7d7f88',
    darkHex: '#6e7078',
    usage: 'Borde de controles 3:1+',
  },
  { token: '--action-primary', lightHex: '#141416', darkHex: '#ffffff', usage: 'Acción primaria' },
  {
    token: '--accent',
    lightHex: 'Paleta activa',
    darkHex: 'Paleta activa',
    usage: 'Acento curado',
  },
  { token: '--accent-soft', lightHex: '10% accent', darkHex: '14% accent', usage: 'source_quote' },
  { token: '--status-success', lightHex: '#1b7844', darkHex: '#4ade80', usage: 'Sincronizado' },
  { token: '--status-warning', lightHex: '#9a5b06', darkHex: '#facc15', usage: 'Cuota cercana' },
  { token: '--status-danger', lightHex: '#b91c1c', darkHex: '#f87171', usage: 'Error / borrado' },
];

interface TypeTokenSpec {
  token: string;
  leadingToken: string;
  remSize: string;
  weight: string;
  sample: string;
  tight?: boolean;
}

const TYPE_TOKENS: readonly TypeTokenSpec[] = [
  {
    token: '--text-display',
    leadingToken: '--leading-display',
    remSize: '2.25rem / 2.5rem',
    weight: '500',
    sample: 'Notas que ordenan tu semana',
    tight: true,
  },
  {
    token: '--text-xl',
    leadingToken: '--leading-xl',
    remSize: '1.375rem / 1.75rem',
    weight: '500',
    sample: 'Tareas de hoy',
  },
  {
    token: '--text-lg',
    leadingToken: '--leading-lg',
    remSize: '1.125rem / 1.5rem',
    weight: '500',
    sample: 'Propuestas detectadas en la nota',
  },
  {
    token: '--text-base',
    leadingToken: '--leading-base',
    remSize: '0.9375rem / 1.5rem',
    weight: '400',
    sample: 'Reunión con diseño el jueves a las 10:30 para revisar los estados vacíos.',
  },
  {
    token: '--text-sm',
    leadingToken: '--leading-sm',
    remSize: '0.8125rem / 1.25rem',
    weight: '400 / 500',
    sample: 'Planear con IA activo en esta nota',
  },
  {
    token: '--text-xs',
    leadingToken: '--leading-xs',
    remSize: '0.75rem / 1.125rem',
    weight: '400 / 500',
    sample: 'Actualizado hace 2 min · 100 créditos disponibles',
  },
];

const SPACING_TOKENS = [
  { token: '--space-1', rem: '0.25rem', px: '4px' },
  { token: '--space-2', rem: '0.5rem', px: '8px' },
  { token: '--space-3', rem: '0.75rem', px: '12px' },
  { token: '--space-4', rem: '1rem', px: '16px' },
  { token: '--space-5', rem: '1.25rem', px: '20px' },
  { token: '--space-6', rem: '1.5rem', px: '24px' },
  { token: '--space-8', rem: '2rem', px: '32px' },
  { token: '--space-12', rem: '3rem', px: '48px' },
] as const;

const SQUIRCLE_RADIUS_TOKENS = [
  { token: '--radius-modal', value: '2rem (32px)', usage: 'Modales, paneles y hojas flotantes' },
  {
    token: '--radius-surface',
    value: '1.75rem (28px)',
    usage: 'Lienzo de nota, popovers y malla ambiental',
  },
  { token: '--radius-card', value: '1.5rem (24px)', usage: 'Tarjetas, menús y columnas' },
  { token: '--radius-input', value: '1rem (16px)', usage: 'Inputs, subtarjetas y orbes activos' },
  { token: '--radius-control', value: '0.75rem (12px)', usage: 'Botones e iconos activos' },
  { token: '--radius-pill', value: '9999px', usage: 'Chips, toggles y dock móvil' },
] as const;

const MOTION_CURVES = [
  {
    token: '--ease-nav-morph',
    value: 'cubic-bezier(0.38, 0.49, 0, 2)',
    usage: 'Morph círculo a squircle en navegación (.cedar-morph-pill)',
  },
  {
    token: '--ease-button-rebound',
    value: 'cubic-bezier(0.37, 1.42, 0.37, 1)',
    usage: 'Retorno elástico al soltar (.cedar-pressable)',
  },
  {
    token: '--ease-spring',
    value: 'cubic-bezier(0.38, 0.49, 0, 1.38)',
    usage: 'Rebote táctil de controles y chips',
  },
  {
    token: '--ease-spring-soft',
    value: 'cubic-bezier(0.34, 1.28, 0.64, 1)',
    usage: 'Pop suave de tarjetas, toasts y fallback de resorte',
  },
  {
    token: '--ease-smooth-out',
    value: 'cubic-bezier(0.22, 1, 0.36, 1)',
    usage: 'Cambio de rutas (.cedar-route-stage) y trazado de checkbox',
  },
  {
    token: '--ease-out',
    value: 'cubic-bezier(0.23, 1, 0.32, 1)',
    usage: 'Entradas blur-reveal (.cedar-flow-in), salidas y feedback',
  },
  { token: '--ease-drawer', value: 'cubic-bezier(0.32, 0.72, 0, 1)', usage: 'Sheets móviles' },
  { token: '--dur-none', value: '0ms', usage: 'Atajos frecuentes (Cmd/Ctrl+K)' },
  { token: '--dur-micro', value: '120ms', usage: 'Hover y degradación reduced-motion' },
  { token: '--dur-fast', value: '160ms', usage: 'Salidas rápidas' },
  { token: '--dur-spring', value: '300ms', usage: 'Spring pop fallback y morph de radio' },
  { token: '--dur-flow', value: '380ms', usage: 'Blur-reveal escalonado (50ms stagger)' },
] as const;

const NAV_MORPH_ITEMS = [
  { id: 'notes', label: 'Notas', icon: FileText },
  { id: 'tasks', label: 'Tareas', icon: CheckSquare },
  { id: 'calendar', label: 'Calendario', icon: Calendar },
  { id: 'search', label: 'Buscar', icon: Search },
] as const;

function PaletteOrbsShowcase() {
  const [selectedPalette, setSelectedPalette] = useState<CedarPaletteId>('oled');
  const activeSpec = PALETTES.find((item) => item.id === selectedPalette) ?? PALETTES[0];

  return (
    <section className="cedar-doc-section" aria-labelledby="cedar-orbs-heading">
      <h2 id="cedar-orbs-heading" className="cedar-doc-section-title">
        Paletas curadas y orbes táctiles
      </h2>
      <p className="cedar-doc-section-desc">
        Ocho paletas sobre superficies monocromas limpias. Al seleccionar un orbe, su geometría pasa
        de círculo a squircle de 16px con resorte y tiñe suavemente el acento y la malla ambiental.
      </p>

      <div className="cedar-doc-orbs-panel">
        <fieldset className="cedar-doc-fieldset">
          <legend className="sr-only">Selector de paleta curada</legend>
          <div className="cedar-doc-orb-grid">
            {PALETTES.map((palette) => {
              const isSelected = palette.id === selectedPalette;
              const orbVars: CSSVars = {
                '--orb-core': palette.orbCore,
                '--orb-glow': palette.orbGlow,
              };

              return (
                <button
                  key={palette.id}
                  type="button"
                  aria-pressed={isSelected}
                  className={cn(
                    'cedar-doc-orb-item cedar-pressable',
                    isSelected && 'cedar-doc-orb-item--active',
                  )}
                  onClick={() => setSelectedPalette(palette.id)}
                >
                  <span
                    className={cn(
                      'cedar-doc-orb cedar-morph-pill',
                      isSelected && 'cedar-doc-orb--selected',
                    )}
                    style={orbVars}
                    aria-hidden="true"
                  />
                  <span className="cedar-doc-orb-label">{palette.label}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <div className="cedar-doc-preview-grid" data-palette={selectedPalette}>
          <div className="cedar-ambient-card cedar-doc-ambient-preview">
            <div className="cedar-doc-ambient-head">
              <div>
                <h3 className="cedar-doc-panel-title">
                  {activeSpec.label} — {activeSpec.tone}
                </h3>
                <span className="cedar-doc-mono-meta">
                  {`data-palette="${activeSpec.id}"`} · Claro {activeSpec.lightAccent} · OLED{' '}
                  {activeSpec.darkAccent}
                </span>
              </div>
              <span className="cedar-doc-accent-chip">Malla ambiental</span>
            </div>

            <p className="cedar-doc-signature-note">
              Preparar entrega de arquitectura antes del{' '}
              <mark className="cedar-source-highlight">viernes 09:30 con resumen de avances</mark>{' '}
              para la revisión semanal.
            </p>

            <div className="cedar-doc-signature-meta">
              <button type="button" className="cedar-doc-primary-btn cedar-pressable">
                Acción primaria
              </button>
              <button type="button" className="cedar-doc-accent-btn cedar-pressable">
                Acento de paleta
              </button>
            </div>
          </div>

          <div className="cedar-ambient-card cedar-doc-glass-stage">
            <span className="cedar-doc-mono-meta">Superficie flotante invertida</span>
            <div className="cedar-glass-inverted cedar-doc-glass-menu">
              <div className="cedar-doc-glass-header">
                <span className="cedar-doc-glass-title">Opciones de nota</span>
                <span className="cedar-doc-glass-badge">.cedar-glass-inverted</span>
              </div>
              <div className="cedar-doc-glass-items">
                <span className="cedar-doc-glass-row">Extraer tareas con IA</span>
                <span className="cedar-doc-glass-row">Fijar en la parte superior</span>
                <span className="cedar-doc-glass-row">Archivar nota</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function ThemePalettePanel({
  mode,
  headingLevel = 'h3',
}: {
  mode: 'light' | 'dark';
  headingLevel?: 'h2' | 'h3';
}) {
  const isDark = mode === 'dark';
  const Heading = headingLevel;

  return (
    <section
      className="cedar-doc-theme-panel"
      data-theme={mode}
      aria-label={isDark ? 'Paleta Oscuro OLED' : 'Paleta Claro Mate Suave'}
    >
      <div className="cedar-doc-panel-head">
        <Heading className="cedar-doc-panel-title">
          {isDark ? 'Oscuro — OLED puro' : 'Claro — Mate suave'}
        </Heading>
        <span className="cedar-doc-mono-meta">{`data-theme="${mode}"`}</span>
      </div>

      <div className="cedar-doc-swatch-grid">
        {COLOR_TOKENS.map((item) => (
          <div key={item.token} className="cedar-doc-swatch">
            <div
              className="cedar-doc-swatch-chip"
              aria-hidden="true"
              style={{ backgroundColor: `var(${item.token})` }}
            />
            <span className="cedar-doc-swatch-name">{item.token}</span>
            <span className="cedar-doc-swatch-value">
              {isDark ? item.darkHex : item.lightHex} · {item.usage}
            </span>
          </div>
        ))}
      </div>

      <div className="cedar-doc-signature-card">
        <p className="cedar-doc-signature-note">
          Enviar propuesta final antes del{' '}
          <mark className="cedar-source-highlight">jueves 10:30 con presupuesto revisado</mark> al
          equipo de producto.
        </p>
        <div className="cedar-doc-signature-meta">
          <span className="cedar-doc-pill tabular-nums">Cita origen · source_quote</span>
          <button type="button" className="cedar-doc-primary-btn cedar-pressable">
            Aceptar propuesta
          </button>
        </div>
      </div>
    </section>
  );
}

function MotionPlaygroundSection() {
  const [flowKey, setFlowKey] = useState(0);
  const [popKey, setPopKey] = useState(0);
  const [activeNav, setActiveNav] = useState<(typeof NAV_MORPH_ITEMS)[number]['id']>('notes');
  const [checked, setChecked] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [isShaking, setIsShaking] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const triggerShake = () => {
    setHasError(true);
    setIsShaking(false);
    // Force reflow so rapid clicks replay the shake animation cleanly.
    void inputRef.current?.offsetWidth;
    setIsShaking(true);
  };

  return (
    <section className="cedar-doc-section" aria-labelledby="cedar-motion-heading">
      <h2 id="cedar-motion-heading" className="cedar-doc-section-title">
        Motor de movimiento blur-reveal y spring-morph
      </h2>
      <p className="cedar-doc-section-desc">
        Curvas táctiles calibradas por frecuencia de uso. Todas las primitivas animan propiedades
        compuestas por GPU, nunca escalan desde 0 y degradan limpiamente con prefers-reduced-motion.
      </p>

      <div className="cedar-doc-motion-grid">
        <div className="cedar-doc-motion-card">
          <div>
            <h3 className="cedar-doc-panel-title">Blur-reveal escalonado</h3>
            <p className="cedar-doc-section-desc">
              .cedar-flow-in con --stagger-index (50ms por elemento)
            </p>
          </div>
          <div key={flowKey} className="cedar-doc-flow-list">
            {['Revisar agenda de hoy', 'Transcribir nota de voz', 'Confirmar bloque 10:30'].map(
              (item, index) => {
                const staggerStyle: CSSVars = { '--stagger-index': index };
                return (
                  <div
                    key={item}
                    className="cedar-doc-flow-item cedar-flow-in"
                    style={staggerStyle}
                  >
                    {item}
                  </div>
                );
              },
            )}
          </div>
          <button
            type="button"
            className="cedar-doc-secondary-btn cedar-pressable"
            onClick={() => setFlowKey((prev) => prev + 1)}
          >
            Reproducir entrada
          </button>
        </div>

        <div className="cedar-doc-motion-card">
          <div>
            <h3 className="cedar-doc-panel-title">Spring morph de navegación</h3>
            <p className="cedar-doc-section-desc">
              .cedar-morph-pill transforma círculo en squircle de 12px
            </p>
          </div>
          <nav className="cedar-doc-morph-bar" aria-label="Navegación demostrativa">
            {NAV_MORPH_ITEMS.map(({ id, label, icon: Icon }) => {
              const isActive = activeNav === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-label={label}
                  aria-pressed={isActive}
                  className={cn(
                    'cedar-doc-nav-pill cedar-morph-pill cedar-pressable',
                    isActive && 'cedar-doc-nav-pill--active',
                  )}
                  onClick={() => setActiveNav(id)}
                >
                  <Icon size={18} strokeWidth={1.5} aria-hidden="true" />
                </button>
              );
            })}
          </nav>
          <span className="cedar-doc-mono-meta">
            Activo: {NAV_MORPH_ITEMS.find((item) => item.id === activeNav)?.label}
          </span>
        </div>

        <div className="cedar-doc-motion-card">
          <div>
            <h3 className="cedar-doc-panel-title">Spring pop con desenfoque</h3>
            <p className="cedar-doc-section-desc">
              .cedar-spring-pop entra desde scale(0.94) y blur(12px) con resorte físico linear()
            </p>
          </div>
          <div key={popKey} className="cedar-doc-spring-box cedar-spring-pop">
            Propuesta detectada para el jueves 10:30
          </div>
          <button
            type="button"
            className="cedar-doc-secondary-btn cedar-pressable"
            onClick={() => setPopKey((prev) => prev + 1)}
          >
            Reproducir spring pop
          </button>
        </div>

        <div className="cedar-doc-motion-card">
          <div>
            <h3 className="cedar-doc-panel-title">Presión táctil con resorte</h3>
            <p className="cedar-doc-section-desc">
              .cedar-pressable aplica scaleX(0.95) scaleY(0.9) y retorno elástico
            </p>
          </div>
          <button type="button" className="cedar-doc-primary-btn cedar-pressable">
            Mantener presionado
          </button>
        </div>

        <div className="cedar-doc-motion-card">
          <div>
            <h3 className="cedar-doc-panel-title">Error state shake</h3>
            <p className="cedar-doc-section-desc">.cedar-shake en validación fallida</p>
          </div>
          <div className="cedar-doc-stack-sm">
            <input
              ref={inputRef}
              type="text"
              aria-label="Campo de ejemplo para validación"
              aria-invalid={hasError}
              defaultValue="correo-invalido"
              className={cn('cedar-doc-demo-input', isShaking && 'cedar-shake')}
              onAnimationEnd={() => setIsShaking(false)}
              onChange={() => setHasError(false)}
            />
            <button
              type="button"
              className="cedar-doc-secondary-btn cedar-pressable"
              onClick={triggerShake}
            >
              Probar validación
            </button>
          </div>
        </div>

        <div className="cedar-doc-motion-card">
          <div>
            <h3 className="cedar-doc-panel-title">Checkbox stroke draw</h3>
            <p className="cedar-doc-section-desc">.cedar-check-draw al completar una tarea</p>
          </div>
          <label className="cedar-doc-check-label">
            <input
              type="checkbox"
              className="sr-only"
              checked={checked}
              onChange={(event) => setChecked(event.target.checked)}
            />
            <span
              className="cedar-doc-check-btn cedar-pressable"
              data-state={checked ? 'checked' : 'unchecked'}
              aria-hidden="true"
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 12 12"
                fill="none"
                aria-hidden="true"
                focusable="false"
              >
                <path
                  d="M2 6.4L4.8 9.2L10 3"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="cedar-check-draw"
                />
              </svg>
            </span>
            <span className="cedar-doc-section-desc">
              {checked ? 'Completada' : 'Pendiente de revisión'}
            </span>
          </label>
        </div>

        <div className="cedar-doc-motion-card">
          <div>
            <h3 className="cedar-doc-panel-title">Popover blur+spring</h3>
            <p className="cedar-doc-section-desc">
              .cedar-popover-pop anclado desde scale(0.96) y blur(16px)
            </p>
          </div>
          <div className="cedar-doc-stack-sm">
            <button
              type="button"
              aria-expanded={popoverOpen}
              className="cedar-doc-secondary-btn cedar-pressable"
              onClick={() => setPopoverOpen((prev) => !prev)}
            >
              {popoverOpen ? 'Ocultar popover' : 'Mostrar popover'}
            </button>
            {popoverOpen ? (
              <div
                className="cedar-doc-popover-box cedar-popover-pop is-open"
                data-origin="top-left"
              >
                Origen anclado al disparador
              </div>
            ) : null}
          </div>
        </div>

        <div className="cedar-doc-motion-card">
          <div>
            <h3 className="cedar-doc-panel-title">Shimmer silencioso</h3>
            <p className="cedar-doc-section-desc">.cedar-shimmer y .cedar-shimmer-text</p>
          </div>
          <div className="cedar-doc-stack-sm">
            <div className="cedar-doc-skeleton-bar cedar-shimmer" aria-hidden="true" />
            <span
              className="cedar-shimmer-text"
              data-text="Analizando nota y fechas"
              style={{ fontSize: 'var(--text-sm)' }}
            >
              Analizando nota y fechas
            </span>
          </div>
        </div>
      </div>

      <table className="cedar-doc-table">
        <thead>
          <tr>
            <th scope="col">Token</th>
            <th scope="col">Valor</th>
            <th scope="col">Uso recomendado</th>
          </tr>
        </thead>
        <tbody>
          {MOTION_CURVES.map((curve) => (
            <tr key={curve.token}>
              <td className="cedar-doc-mono-meta">{curve.token}</td>
              <td className="cedar-doc-mono-meta">{curve.value}</td>
              <td>{curve.usage}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function DesignTokensOverview() {
  return (
    <main className="cedar-doc">
      <header className="cedar-doc-header">
        <h1 className="cedar-doc-title">Cedar Design System</h1>
        <p className="cedar-doc-subtitle">
          Sistema minimalista táctil con superficies monocromas en mate suave y OLED puro, ocho
          paletas curadas, geometría squircle generosa y movimiento blur-reveal con resortes.
        </p>
      </header>

      <PaletteOrbsShowcase />

      <section className="cedar-doc-section" aria-labelledby="cedar-palette-heading">
        <h2 id="cedar-palette-heading" className="cedar-doc-section-title">
          Superficies y tokens semánticos
        </h2>
        <p className="cedar-doc-section-desc">
          El chrome permanece limpio y sin bordes duros en ambos temas. La profundidad surge de
          escalones sutiles de superficie y sombras ambientales suaves en tema claro.
        </p>
        <div className="cedar-doc-theme-grid">
          <ThemePalettePanel mode="light" />
          <ThemePalettePanel mode="dark" />
        </div>
      </section>

      <section className="cedar-doc-section" aria-labelledby="cedar-type-heading">
        <h2 id="cedar-type-heading" className="cedar-doc-section-title">
          Tipografía en rem
        </h2>
        <p className="cedar-doc-section-desc">
          DM Sans en pesos 400 y 500 para interfaz y notas. Geist Mono con tabular-nums para horas,
          temporizadores de voz y contadores de créditos.
        </p>

        <div className="cedar-doc-type-list">
          {TYPE_TOKENS.map((spec) => (
            <div key={spec.token} className="cedar-doc-type-row">
              <div className="cedar-doc-stack-xs">
                <span className="cedar-doc-swatch-name">{spec.token}</span>
                <span className="cedar-doc-mono-meta">
                  {spec.remSize} · {spec.weight}
                </span>
              </div>
              <div
                style={{
                  fontSize: `var(${spec.token})`,
                  lineHeight: `var(${spec.leadingToken})`,
                  fontWeight: spec.weight === '500' ? 500 : 400,
                  letterSpacing: spec.tight ? 'var(--tracking-tight)' : 'var(--tracking-normal)',
                }}
              >
                {spec.sample}
              </div>
            </div>
          ))}
        </div>

        <div className="cedar-doc-tabular-grid">
          <div className="cedar-doc-metric-card">
            <span className="cedar-doc-mono-meta">Grabación de voz</span>
            <span className="cedar-doc-metric-value tabular-nums">04:59 / 05:00</span>
          </div>
          <div className="cedar-doc-metric-card">
            <span className="cedar-doc-mono-meta">Créditos del mes</span>
            <span className="cedar-doc-metric-value tabular-nums">84 / 100</span>
          </div>
          <div className="cedar-doc-metric-card">
            <span className="cedar-doc-mono-meta">Próximo bloque</span>
            <span className="cedar-doc-metric-value tabular-nums">10:30 — 11:15</span>
          </div>
        </div>
      </section>

      <section className="cedar-doc-section" aria-labelledby="cedar-geometry-heading">
        <h2 id="cedar-geometry-heading" className="cedar-doc-section-title">
          Geometría squircle y espaciado
        </h2>
        <p className="cedar-doc-section-desc">
          Radios amplios y orgánicos desde 32px en modales hasta 12px en controles, sobre una grilla
          estricta de 4px (0.25rem) y radios concéntricos.
        </p>

        <div className="cedar-doc-nested-outer">
          <div className="cedar-doc-nested-inner">
            <span className="cedar-doc-swatch-name">
              --radius-surface (28px) - --space-3 (12px) = --radius-input (16px)
            </span>
            <span className="cedar-doc-section-desc">
              Contenedor interior concéntrico con curvas suaves y coherentes
            </span>
          </div>
        </div>

        <div className="cedar-doc-radius-grid">
          {SQUIRCLE_RADIUS_TOKENS.map((rad) => (
            <div key={rad.token} className="cedar-doc-radius-card">
              <div
                className="cedar-doc-radius-preview"
                aria-hidden="true"
                style={{ borderRadius: `var(${rad.token})` }}
              />
              <div className="cedar-doc-stack-xxs">
                <span className="cedar-doc-swatch-name">{rad.token}</span>
                <span className="cedar-doc-mono-meta">
                  {rad.value} · {rad.usage}
                </span>
              </div>
            </div>
          ))}
        </div>

        <div className="cedar-doc-spacing-list">
          {SPACING_TOKENS.map((space) => (
            <div key={space.token} className="cedar-doc-spacing-row">
              <span className="cedar-doc-swatch-name">{space.token}</span>
              <span className="cedar-doc-mono-meta tabular-nums">{space.px}</span>
              <div
                className="cedar-doc-spacing-bar"
                aria-hidden="true"
                style={{ width: `var(${space.token})` }}
              />
            </div>
          ))}
        </div>
      </section>

      <MotionPlaygroundSection />
    </main>
  );
}

const meta = {
  title: 'Foundation/Design Tokens',
  component: DesignTokensOverview,
  parameters: {
    layout: 'fullscreen',
  },
} satisfies Meta<typeof DesignTokensOverview>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Overview: Story = {};

export const PaletteComparison: Story = {
  render: () => (
    <main className="cedar-doc">
      <h1 className="cedar-doc-title">Paletas y comparativa Claro / OLED</h1>
      <PaletteOrbsShowcase />
      <div className="cedar-doc-theme-grid">
        <ThemePalettePanel mode="light" headingLevel="h2" />
        <ThemePalettePanel mode="dark" headingLevel="h2" />
      </div>
    </main>
  ),
};

export const MotionPlayground: Story = {
  render: () => (
    <main className="cedar-doc">
      <h1 className="cedar-doc-title">Primitivas de movimiento</h1>
      <MotionPlaygroundSection />
    </main>
  ),
};
