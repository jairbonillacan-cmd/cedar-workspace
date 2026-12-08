import { BottomSheet } from '@cedar/ui';
import type { ReactNode } from 'react';

export interface NotesMobileBottomSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly closeLabel: string;
  readonly children: ReactNode;
}

export function NotesMobileBottomSheet({
  open,
  onOpenChange,
  title,
  closeLabel,
  children,
}: NotesMobileBottomSheetProps): ReactNode {
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      closeLabel={closeLabel}
      className="cedar-mobile-tasks-sheet"
    >
      {children}
    </BottomSheet>
  );
}

export default NotesMobileBottomSheet;
