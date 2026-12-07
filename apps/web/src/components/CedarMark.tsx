import type { ReactNode } from 'react';

export interface CedarMarkProps {
  readonly size?: number;
  readonly className?: string;
}

/**
 * Minimalist geometric Cedar monogram used across navigation rail and auth surfaces.
 */
export function CedarMark({ size = 22, className }: CedarMarkProps): ReactNode {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M12 3.25L6.5 10.25H10.25L5.75 16H18.25L13.75 10.25H17.5L12 3.25Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M12 16V20.75" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export default CedarMark;
