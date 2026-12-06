import { render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it } from 'vitest';
import { Kbd } from './Kbd';

describe('Kbd', () => {
  it('renders a single keycap from children with translate="no"', () => {
    render(<Kbd>N</Kbd>);
    const kbd = screen.getByText('N');

    expect(kbd.tagName).toBe('KBD');
    expect(kbd).toHaveAttribute('translate', 'no');
    expect(kbd).toHaveClass('cedar-kbd', 'cedar-kbd--md');
  });

  it('renders a chord from keys prop with nested kbd elements and optional separator', () => {
    const { container } = render(<Kbd keys={['Cmd', 'K']} separator="+" size="sm" />);

    const outer = container.firstElementChild;
    expect(outer?.tagName).toBe('KBD');
    expect(outer).toHaveClass('cedar-kbd-chord');
    expect(screen.getByText('Cmd')).toHaveClass('cedar-kbd', 'cedar-kbd--sm');
    expect(screen.getByText('K')).toHaveClass('cedar-kbd', 'cedar-kbd--sm');
    expect(container.querySelector('.cedar-kbd-separator')).toHaveAttribute('aria-hidden', 'true');
  });

  it('renders a single keycap when keys has one entry and null when empty', () => {
    const { container, rerender } = render(<Kbd keys={['Esc']} />);
    expect(container.firstElementChild?.tagName).toBe('KBD');
    expect(container.firstElementChild).toHaveClass('cedar-kbd');

    rerender(<Kbd keys={[]} />);
    expect(container.firstElementChild).toBeNull();
  });

  it('forwards ref to the root kbd element', () => {
    const ref = createRef<HTMLElement>();
    render(<Kbd ref={ref}>Tab</Kbd>);
    expect(ref.current?.tagName).toBe('KBD');
  });
});
