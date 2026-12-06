import type { Meta, StoryObj } from '@storybook/react';
import { useRef, useState } from 'react';
import { cn } from '../lib/cn';
import './design-tokens.stories.css';

interface ColorTokenSpec {
  token: string;
  lightHex: string;
  darkHex: string;
  usage: string;
}

const COLOR_TOKENS: readonly ColorTokenSpec[] = [
  { token: '--bg-canvas', lightHex: '#faf9f7', darkHex: '#000000', usage: 'Fondo del viewport' },
  { token: '--bg-surface', lightHex: '#ffffff', darkHex: '#0e0e10', usage: 'Editor y tarjetas' },
  {
    token: '--bg-surface-subtle',
    lightHex: '#f3f1ee',
    darkHex: '#161619',
    usage: 'Inputs y paneles',
  },
  { token: '--bg-surface-hover', lightHex: '#ebe8e3', darkHex: '#1f1f24', usage: 'Hover neutro' },
  { token: '--text-primary', lightHex: '#171615', darkHex: '#f2f1ef', usage: 'Texto principal' },
  { token: '--text-secondary', lightHex: '#5c5853', darkHex: '#a19e99', usage: 'Fechas y notas' },
  { token: '--text-muted', lightHex: '#68645e', darkHex: '#8c8881', usage: 'Placeholders y meta' },
  {
    token: '--border-control',
    lightHex: '#8a857e',
    darkHex: '#6e6c67',
    usage: 'Borde de controles',
  },
  { token: '--action-primary', lightHex: '#171615', darkHex: '#f2f1ef', usage: 'Acción primaria' },
  { token: '--accent', lightHex: '#b85324', darkHex: '#e07a47', usage: 'Tinta cedro firma' },
  { token: '--accent-soft', lightHex: '12% accent', darkHex: '16% accent', usage: 'source_quote' },
  { token: '--status-success', lightHex: '#237a4b', darkHex: '#4ade80', usage: 'Sincronizado' },
  { token: '--status-warning', lightHex: '#a16207', darkHex: '#facc15', usage: 'Cuota cercana' },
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

const RADIUS_TOKENS = [
  { token: '--radius-sm', value: '8px', usage: 'Checkboxes y keycaps' },
  { token: '--radius-md', value: '10px', usage: 'Botones e inputs' },
  { token: '--radius-lg', value: '16px', usage: 'Tarjetas y popovers' },
  { token: '--radius-xl', value: '20px', usage: 'Modales y sheets' },
  { token: '--radius-pill', value: '9999px', usage: 'Chips y dock móvil' },
] as const;

const MOTION_CURVES = [
  { token: '--ease-out', value: 'cubic-bezier(0.23, 1, 0.32, 1)', usage: 'Entradas y feedback' },
  { token: '--ease-in-out', value: 'cubic-bezier(0.77, 0, 0.175, 1)', usage: 'Tabs deslizantes' },
  { token: '--ease-drawer', value: 'cubic-bezier(0.32, 0.72, 0, 1)', usage: 'Sheets móviles' },
  { token: '--dur-none', value: '0ms', usage: 'Atajos frecuentes (Cmd/Ctrl+K)' },
  { token: '--dur-micro', value: '120ms', usage: 'Presión táctil y hover' },
  { token: '--dur-fast', value: '160ms', usage: 'Salidas rápidas y tooltips' },
  { token: '--dur-base', value: '220ms', usage: 'Popovers, modales y checkboxes' },
  { token: '--dur-slow', value: '300ms', usage: 'Sheets, drawers y toasts' },
] as const;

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
      aria-label={isDark ? 'Paleta Oscuro OLED' : 'Paleta Claro Papel Mate'}
    >
      <div className="cedar-doc-panel-head">
        <Heading className="cedar-doc-panel-title">
          {isDark ? 'Oscuro — OLED puro' : 'Claro — Papel mate'}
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
          <span className="cedar-doc-pill tabular-nums">Hilo cedro · source_quote</span>
          <button type="button" className="cedar-doc-primary-btn cedar-pressable">
            Aceptar propuesta
          </button>
        </div>
      </div>
    </section>
  );
}

function MotionPlaygroundSection() {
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
        Lenguaje de movimiento
      </h2>
      <p className="cedar-doc-section-desc">
        Curvas calibradas por frecuencia de uso. Todas las primitivas animan únicamente propiedades
        compuestas por GPU y respetan prefers-reduced-motion.
      </p>

      <div className="cedar-doc-motion-grid">
        <div className="cedar-doc-motion-card">
          <div>
            <h3 className="cedar-doc-panel-title">Presión táctil</h3>
            <p className="cedar-doc-section-desc">.cedar-pressable escala a 0.97 en :active</p>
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
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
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
            <h3 className="cedar-doc-panel-title">Popover origin-aware</h3>
            <p className="cedar-doc-section-desc">.cedar-popover-pop escala desde 0.95 a 1</p>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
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
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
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
          Superficies monocromas en papel mate y OLED puro con un único acento cálido en tinta
          cedro, escala tipográfica en rem y movimiento calibrado por frecuencia.
        </p>
      </header>

      <section className="cedar-doc-section" aria-labelledby="cedar-palette-heading">
        <h2 id="cedar-palette-heading" className="cedar-doc-section-title">
          Paleta semántica
        </h2>
        <p className="cedar-doc-section-desc">
          El chrome permanece silencioso en ambos temas. La tinta cedro ilumina la frase origen
          vinculada, la hora actual y la grabación activa.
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
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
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
          Espaciado y radios anidados
        </h2>
        <p className="cedar-doc-section-desc">
          Grilla estricta de 4px (0.25rem) y radios anidados calculados con inner = max(4px, outer -
          padding).
        </p>

        <div className="cedar-doc-nested-outer">
          <div className="cedar-doc-nested-inner">
            <span className="cedar-doc-swatch-name">
              --radius-outer (16px) - --space-2 (8px) = --radius-inner (8px)
            </span>
            <span className="cedar-doc-section-desc">
              Contenedor interior concéntrico sin esquinas discordantes
            </span>
          </div>
        </div>

        <div className="cedar-doc-radius-grid">
          {RADIUS_TOKENS.map((rad) => (
            <div key={rad.token} className="cedar-doc-radius-card">
              <div
                className="cedar-doc-radius-preview"
                aria-hidden="true"
                style={{ borderRadius: `var(${rad.token})` }}
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-0-5)' }}>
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
      <h1 className="cedar-doc-section-title">Comparativa Claro y Oscuro OLED</h1>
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
