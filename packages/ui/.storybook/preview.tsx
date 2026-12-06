import '@fontsource/dm-sans/400.css';
import '@fontsource/dm-sans/500.css';
import '@fontsource/geist-mono/400.css';
import '@fontsource/geist-mono/500.css';
import '../src/styles/index.css';

import type { Decorator, Preview } from '@storybook/react';
import { type ReactNode, useEffect } from 'react';

type CedarTheme = 'light' | 'dark';

function CedarStoryFrame({ theme, children }: { theme: CedarTheme; children: ReactNode }) {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    document.body.style.backgroundColor = 'var(--bg-canvas)';
    document.body.style.color = 'var(--text-primary)';
  }, [theme]);

  return (
    <div
      data-theme={theme}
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

  return (
    <CedarStoryFrame theme={theme}>
      <Story />
    </CedarStoryFrame>
  );
};

const preview: Preview = {
  decorators: [withCedarTheme],
  initialGlobals: {
    theme: 'light',
  },
  globalTypes: {
    theme: {
      description: 'Tema visual de Cedar',
      toolbar: {
        title: 'Tema',
        icon: 'mirror',
        items: [
          { value: 'light', title: 'Claro — Papel Mate', icon: 'sun' },
          { value: 'dark', title: 'Oscuro — OLED', icon: 'moon' },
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
