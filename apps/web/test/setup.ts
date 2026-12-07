import '@testing-library/jest-dom/vitest';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

if (typeof window !== 'undefined' && typeof window.localStorage?.getItem !== 'function') {
  const storage = createMemoryStorage();
  Object.defineProperty(window, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
}

// ProseMirror / TipTap geometry shims for jsdom
if (typeof window !== 'undefined') {
  const emptyRect = () =>
    ({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      toJSON: () => ({}),
    }) as DOMRect;

  const emptyRectList = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* () {},
    }) as unknown as DOMRectList;

  if (typeof Range !== 'undefined') {
    if (typeof Range.prototype.getClientRects !== 'function') {
      Range.prototype.getClientRects = emptyRectList;
    }
    if (typeof Range.prototype.getBoundingClientRect !== 'function') {
      Range.prototype.getBoundingClientRect = emptyRect;
    }
  }

  if (typeof Element !== 'undefined' && typeof Element.prototype.getClientRects !== 'function') {
    Element.prototype.getClientRects = emptyRectList;
  }

  if (typeof Text !== 'undefined') {
    const textProto = Text.prototype as unknown as {
      getClientRects?: () => DOMRectList;
      getBoundingClientRect?: () => DOMRect;
    };
    if (typeof textProto.getClientRects !== 'function') {
      textProto.getClientRects = emptyRectList;
    }
    if (typeof textProto.getBoundingClientRect !== 'function') {
      textProto.getBoundingClientRect = emptyRect;
    }
  }

  if (typeof document !== 'undefined' && typeof document.elementFromPoint !== 'function') {
    document.elementFromPoint = () => null;
  }
}
