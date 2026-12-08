import { useEffect, useState } from 'react';

function readCompactViewportMatch(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia(query).matches;
  } catch {
    return false;
  }
}

/**
 * Safe `matchMedia` hook that reports whether the viewport is at or below `maxWidthRem`
 * (defaults to `60rem` / 960px). Degrades cleanly to `false` in SSR and minimal jsdom mocks.
 */
export function useCompactViewport(maxWidthRem = 60): boolean {
  const query = `(max-width: ${maxWidthRem}rem)`;
  const [isCompact, setIsCompact] = useState<boolean>(() => readCompactViewportMatch(query));

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      setIsCompact(false);
      return undefined;
    }

    let mediaQuery: MediaQueryList;
    try {
      mediaQuery = window.matchMedia(query);
    } catch {
      setIsCompact(false);
      return undefined;
    }

    setIsCompact(mediaQuery.matches);

    const handleChange = (event: MediaQueryListEvent): void => {
      setIsCompact(event.matches);
    };

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => {
        mediaQuery.removeEventListener('change', handleChange);
      };
    }

    if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(handleChange);
      return () => {
        mediaQuery.removeListener(handleChange);
      };
    }

    return undefined;
  }, [query]);

  return isCompact;
}
