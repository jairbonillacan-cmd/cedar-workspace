import { describe, expect, it } from 'vitest';
import { cn } from '../src/lib/cn';

describe('cn', () => {
  it('merges truthy class names and ignores falsy values', () => {
    expect(cn('cedar-surface', false && 'hidden', undefined, null, 'cedar-pressable')).toBe(
      'cedar-surface cedar-pressable',
    );
  });

  it('supports conditional object and array syntax', () => {
    expect(cn(['cedar-hairline', { 'is-open': true, 'is-closing': false }], 'tabular-nums')).toBe(
      'cedar-hairline is-open tabular-nums',
    );
  });
});
