import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
} from '@cedar/ui';
import { Copy, Download, MoreHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';

export interface NoteMoreActionsMenuProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly disabled: boolean;
  readonly hasExportableContent: boolean;
  readonly moreActionsLabel: string;
  readonly copyMarkdownLabel: string;
  readonly exportMarkdownLabel: string;
  readonly onCopyMarkdown: () => void;
  readonly onExportMarkdown: () => void;
}

export function NoteMoreActionsMenu({
  open,
  onOpenChange,
  disabled,
  hasExportableContent,
  moreActionsLabel,
  copyMarkdownLabel,
  exportMarkdownLabel,
  onCopyMarkdown,
  onExportMarkdown,
}: NoteMoreActionsMenuProps): ReactNode {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <IconButton
          variant="ghost"
          size="sm"
          shape="squircle"
          disabled={disabled}
          data-testid="note-more-actions-trigger"
          aria-label={moreActionsLabel}
          title={moreActionsLabel}
          icon={<MoreHorizontal size={15} strokeWidth={1.5} />}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          icon={<Copy size={15} strokeWidth={1.5} />}
          disabled={!hasExportableContent}
          data-testid="note-copy-markdown-item"
          onSelect={onCopyMarkdown}
        >
          {copyMarkdownLabel}
        </DropdownMenuItem>
        <DropdownMenuItem
          icon={<Download size={15} strokeWidth={1.5} />}
          disabled={!hasExportableContent}
          data-testid="note-export-markdown-item"
          onSelect={onExportMarkdown}
        >
          {exportMarkdownLabel}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default NoteMoreActionsMenu;
