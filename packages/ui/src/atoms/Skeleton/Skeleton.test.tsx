import { render } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it } from 'vitest';
import { Skeleton } from './Skeleton';

describe('Skeleton', () => {
  it('renders a single text shimmer bar hidden from assistive technology by default', () => {
    const { container } = render(<Skeleton />);
    const el = container.firstElementChild;

    expect(el).toHaveAttribute('aria-hidden', 'true');
    expect(el).toHaveAttribute('data-variant', 'text');
    expect(el).toHaveClass('cedar-skeleton', 'cedar-skeleton--text', 'cedar-shimmer');
  });

  it('renders multiple text lines when lines > 1', () => {
    const { container } = render(<Skeleton variant="text" lines={3} width="20rem" />);
    const stack = container.firstElementChild as HTMLElement;

    expect(stack).toHaveAttribute('aria-hidden', 'true');
    expect(stack).toHaveAttribute('data-lines', '3');
    expect(stack).toHaveClass('cedar-skeleton-stack');
    expect(stack.style.inlineSize).toBe('20rem');
    expect(stack.querySelectorAll('.cedar-skeleton--text.cedar-shimmer')).toHaveLength(3);
  });

  it('supports circle symmetry, rect cards, and static non-animated mode', () => {
    const { container, rerender } = render(<Skeleton variant="circle" width={40} />);
    let el = container.firstElementChild as HTMLElement;

    expect(el).toHaveClass('cedar-skeleton--circle', 'cedar-shimmer');
    expect(el.style.inlineSize).toBe('40px');
    expect(el.style.blockSize).toBe('40px');

    rerender(<Skeleton variant="rect" height="6rem" animated={false} />);
    el = container.firstElementChild as HTMLElement;
    expect(el).toHaveClass('cedar-skeleton--rect');
    expect(el).not.toHaveClass('cedar-shimmer');
    expect(el.style.blockSize).toBe('6rem');
  });

  it('forwards ref to the root skeleton element', () => {
    const ref = createRef<HTMLDivElement>();
    render(<Skeleton ref={ref} variant="rect" />);
    expect(ref.current).toBeInstanceOf(HTMLDivElement);
  });

  it('clamps non-positive lines prop safely to a single skeleton bar', () => {
    const { container } = render(<Skeleton variant="text" lines={0} />);
    expect(container.firstElementChild).toHaveClass('cedar-skeleton', 'cedar-skeleton--text');
  });
});
