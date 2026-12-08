import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@cedar/ui';
import { ChevronDown, Heading1, Heading2, Heading3, Quote, Type } from 'lucide-react';
import type { ReactNode } from 'react';
import type { BlockFormatKind } from './NoteFormattingToolbar';

export interface NoteBlockFormatMenuProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly triggerRef: (node: HTMLButtonElement | null) => void;
  readonly tabIndex: number | undefined;
  readonly activeBlock: BlockFormatKind;
  readonly blockMenuLabel: string;
  readonly blockLabels: Readonly<Record<BlockFormatKind, string>>;
  readonly onApplyBlockFormat: (kind: BlockFormatKind) => void;
}

export function NoteBlockFormatMenu({
  open,
  onOpenChange,
  triggerRef,
  tabIndex,
  activeBlock,
  blockMenuLabel,
  blockLabels,
  onApplyBlockFormat,
}: NoteBlockFormatMenuProps): ReactNode {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          tabIndex={tabIndex}
          data-toolbar-item="block-format"
          aria-label={blockMenuLabel}
          title={blockMenuLabel}
          className="cedar-note-toolbar__format-trigger cedar-pressable"
        >
          <span>{blockLabels[activeBlock]}</span>
          <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start">
        <DropdownMenuItem
          icon={<Type size={16} strokeWidth={1.5} />}
          onSelect={() => onApplyBlockFormat('paragraph')}
        >
          {blockLabels.paragraph}
        </DropdownMenuItem>
        <DropdownMenuItem
          icon={<Heading1 size={16} strokeWidth={1.5} />}
          shortcut="#"
          onSelect={() => onApplyBlockFormat('h1')}
        >
          {blockLabels.h1}
        </DropdownMenuItem>
        <DropdownMenuItem
          icon={<Heading2 size={16} strokeWidth={1.5} />}
          shortcut="##"
          onSelect={() => onApplyBlockFormat('h2')}
        >
          {blockLabels.h2}
        </DropdownMenuItem>
        <DropdownMenuItem
          icon={<Heading3 size={16} strokeWidth={1.5} />}
          shortcut="###"
          onSelect={() => onApplyBlockFormat('h3')}
        >
          {blockLabels.h3}
        </DropdownMenuItem>
        <DropdownMenuItem
          icon={<Quote size={16} strokeWidth={1.5} />}
          shortcut=">"
          onSelect={() => onApplyBlockFormat('quote')}
        >
          {blockLabels.quote}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default NoteBlockFormatMenu;
