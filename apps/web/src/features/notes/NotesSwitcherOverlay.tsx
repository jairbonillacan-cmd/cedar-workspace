import { BottomSheet, Popover, PopoverContent, PopoverTrigger } from '@cedar/ui';
import type { ReactNode } from 'react';
import { NoteList, type NoteListProps } from './NoteList';

export interface NotesSwitcherOverlayProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly isCompactWorkspace: boolean;
  readonly triggerButton: ReactNode;
  readonly title: string;
  readonly closeLabel: string;
  readonly noteListProps: NoteListProps;
}

export function NotesSwitcherOverlay({
  open,
  onOpenChange,
  isCompactWorkspace,
  triggerButton,
  title,
  closeLabel,
  noteListProps,
}: NotesSwitcherOverlayProps): ReactNode {
  const noteListNode = open ? <NoteList {...noteListProps} /> : null;

  if (isCompactWorkspace) {
    return (
      <>
        {triggerButton}
        <BottomSheet
          open={open}
          onOpenChange={onOpenChange}
          title={title}
          closeLabel={closeLabel}
          className="cedar-notes-switcher-sheet"
        >
          {noteListNode}
        </BottomSheet>
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
      <PopoverContent align="end" width="lg" compact className="cedar-notes-switcher-popover">
        {noteListNode}
      </PopoverContent>
    </Popover>
  );
}

export default NotesSwitcherOverlay;
