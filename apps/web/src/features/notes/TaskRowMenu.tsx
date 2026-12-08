import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  type DropdownMenuItemVariant,
  DropdownMenuTrigger,
} from '@cedar/ui';
import { Check } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

export interface TaskRowMenuItem {
  readonly key: string;
  readonly label: string;
  readonly shortcut?: string;
  readonly selected?: boolean;
  readonly variant?: DropdownMenuItemVariant;
  readonly onSelect: () => void;
}

export interface TaskRowMenuProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly align?: 'start' | 'end' | 'center';
  readonly trigger: ReactElement;
  readonly items: readonly TaskRowMenuItem[];
}

/**
 * Lazy-hydrated Radix DropdownMenu for `/tasks` row actions (Quick-Postpone, Board move,
 * Board group-by). Kept in its own async chunk so `/tasks` boots with zero `vendor-radix`
 * JavaScript and mounts zero O(N) Radix providers until a user activates a menu.
 */
export default function TaskRowMenu({
  open,
  onOpenChange,
  align = 'end',
  trigger,
  items,
}: TaskRowMenuProps): ReactNode {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align={align}>
        {items.map((item) => (
          <DropdownMenuItem
            key={item.key}
            selected={item.selected}
            variant={item.variant}
            shortcut={item.shortcut}
            icon={item.selected ? <Check size={14} strokeWidth={1.75} /> : undefined}
            onSelect={item.onSelect}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
