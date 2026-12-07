import '@fontsource/dm-sans/400.css';
import '@fontsource/dm-sans/500.css';
import '@fontsource/geist-mono/400.css';
import '@fontsource/geist-mono/500.css';
import '../src/styles/index.css';

import type { Decorator, Preview } from '@storybook/react';
import { type ReactNode, useEffect } from 'react';

type CedarTheme = 'light' | 'dark';
type CedarPalette =
  | 'oled'
  | 'cedar'
  | 'graphite'
  | 'crimson'
  | 'emerald'
  | 'cobalt'
  | 'violet'
  | 'rose';

const VALID_PALETTES: ReadonlySet<string> = new Set<CedarPalette>([
  'oled',
  'cedar',
  'graphite',
  'crimson',
  'emerald',
  'cobalt',
  'violet',
  'rose',
]);

function resolvePalette(value: unknown): CedarPalette {
  if (typeof value === 'string' && VALID_PALETTES.has(value)) {
    return value as CedarPalette;
  }
  return 'oled';
}

function CedarStoryFrame({
  theme,
  palette,
  children,
}: {
  theme: CedarTheme;
  palette: CedarPalette;
  children: ReactNode;
}) {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.palette = palette;
    root.style.colorScheme = theme;
    document.body.style.backgroundColor = 'var(--bg-canvas)';
    document.body.style.color = 'var(--text-primary)';
  }, [theme, palette]);

  return (
    <div
      data-theme={theme}
      data-palette={palette}
      style={{
        backgroundColor: 'var(--bg-canvas)',
        color: 'var(--text-primary)',
        minHeight: '100%',
      }}
    >
      {children}
    </div>
  );
}

const withCedarTheme: Decorator = (Story, context) => {
  const theme: CedarTheme = context.globals.theme === 'dark' ? 'dark' : 'light';
  const palette: CedarPalette = resolvePalette(context.globals.palette);

  return (
    <CedarStoryFrame theme={theme} palette={palette}>
      <Story />
    </CedarStoryFrame>
  );
};

const preview: Preview = {
  decorators: [withCedarTheme],
  initialGlobals: {
    theme: 'light',
    palette: 'oled',
  },
  globalTypes: {
    theme: {
      description: 'Tema visual de Cedar',
      toolbar: {
        title: 'Tema',
        icon: 'mirror',
        items: [
          { value: 'light', title: 'Claro — Mate suave', icon: 'sun' },
          { value: 'dark', title: 'Oscuro — OLED puro', icon: 'moon' },
        ],
        dynamicTitle: true,
      },
    },
    palette: {
      description: 'Paleta curada de acento y ambiente de Cedar',
      toolbar: {
        title: 'Paleta',
        icon: 'paintbrush',
        items: [
          { value: 'oled', title: 'OLED — Monocromo' },
          { value: 'cedar', title: 'Cedar — Terracota' },
          { value: 'graphite', title: 'Graphite — Pizarra' },
          { value: 'crimson', title: 'Crimson — Coral' },
          { value: 'emerald', title: 'Emerald — Botánico' },
          { value: 'cobalt', title: 'Cobalt — Azul estudio' },
          { value: 'violet', title: 'Violet — Amatista' },
          { value: 'rose', title: 'Rose — Rosa estudio' },
        ],
        dynamicTitle: true,
      },
    },
  },
  parameters: {
    layout: 'padded',
    backgrounds: {
      disable: true,
    },
    controls: {
      expanded: true,
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/i,
      },
    },
    viewport: {
      viewports: {
        mobile390: {
          name: 'Mobile 390px',
          styles: {
            width: '390px',
            height: '844px',
          },
          type: 'mobile',
        },
        tablet768: {
          name: 'Tablet 768px',
          styles: {
            width: '768px',
            height: '1024px',
          },
          type: 'tablet',
        },
        desktop1280: {
          name: 'Desktop 1280px',
          styles: {
            width: '1280px',
            height: '800px',
          },
          type: 'desktop',
        },
      },
    },
  },
};

export default preview;
