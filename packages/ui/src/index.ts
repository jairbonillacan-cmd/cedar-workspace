export const UI_PACKAGE = '@cedar/ui';
export { cn } from './lib/cn';

// ── Atoms ───────────────────────────────────────────────────────────────────
export { Badge, Chip } from './atoms/Badge';
export type {
  BadgeProps,
  BadgeSize,
  BadgeTone,
  ChipProps,
  ChipSize,
  ChipTone,
} from './atoms/Badge';

export { Button } from './atoms/Button';
export type { ButtonProps, ButtonSize, ButtonVariant } from './atoms/Button';

export { Checkbox } from './atoms/Checkbox';
export type { CheckboxProps } from './atoms/Checkbox';

export { IconButton } from './atoms/IconButton';
export type {
  IconButtonProps,
  IconButtonShape,
  IconButtonSize,
  IconButtonVariant,
} from './atoms/IconButton';

export { Input } from './atoms/Input';
export type { InputProps, InputSize, InputVariant } from './atoms/Input';

export { Kbd } from './atoms/Kbd';
export type { KbdProps, KbdSize } from './atoms/Kbd';

export { Skeleton } from './atoms/Skeleton';
export type { SkeletonProps, SkeletonVariant } from './atoms/Skeleton';

export { Textarea } from './atoms/Textarea';
export type { TextareaProps, TextareaVariant } from './atoms/Textarea';

export { ThinkingStatus } from './atoms/ThinkingStatus';
export type { ThinkingState, ThinkingStatusProps } from './atoms/ThinkingStatus';

export { Toggle } from './atoms/Toggle';
export type { ToggleAccent, ToggleLabelPosition, ToggleProps } from './atoms/Toggle';

// ── Molecules ───────────────────────────────────────────────────────────────
export { AttachmentCard } from './molecules/AttachmentCard';
export type {
  AttachmentCardLabels,
  AttachmentCardProps,
  AttachmentCardStatus,
} from './molecules/AttachmentCard';

export {
  BottomSheet,
  BottomSheetBody,
  BottomSheetClose,
  BottomSheetContent,
  BottomSheetDescription,
  BottomSheetFooter,
  BottomSheetHeader,
  BottomSheetOverlay,
  BottomSheetPortal,
  BottomSheetRoot,
  BottomSheetTitle,
  BottomSheetTrigger,
} from './molecules/BottomSheet';
export type {
  BottomSheetBodyProps,
  BottomSheetContentProps,
  BottomSheetDescriptionProps,
  BottomSheetFooterProps,
  BottomSheetHeaderProps,
  BottomSheetOverlayProps,
  BottomSheetProps,
  BottomSheetTitleProps,
} from './molecules/BottomSheet';

export { CreditMeter, getCreditMeterTone } from './molecules/CreditMeter';
export type {
  CreditMeterLabels,
  CreditMeterProps,
  CreditMeterTone,
  CreditMeterVariant,
} from './molecules/CreditMeter';

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from './molecules/DropdownMenu';
export type {
  DropdownMenuCheckboxItemProps,
  DropdownMenuContentProps,
  DropdownMenuContentVariant,
  DropdownMenuItemProps,
  DropdownMenuItemVariant,
  DropdownMenuLabelProps,
  DropdownMenuProps,
  DropdownMenuSeparatorProps,
  DropdownMenuShortcutProps,
} from './molecules/DropdownMenu';

export {
  ModalDialog,
  ModalDialogBody,
  ModalDialogClose,
  ModalDialogContent,
  ModalDialogDescription,
  ModalDialogFooter,
  ModalDialogHeader,
  ModalDialogOverlay,
  ModalDialogPortal,
  ModalDialogRoot,
  ModalDialogTitle,
  ModalDialogTrigger,
} from './molecules/ModalDialog';
export type {
  ModalDialogBodyProps,
  ModalDialogContentProps,
  ModalDialogDescriptionProps,
  ModalDialogFooterProps,
  ModalDialogHeaderProps,
  ModalDialogOverlayProps,
  ModalDialogProps,
  ModalDialogSize,
  ModalDialogTitleProps,
} from './molecules/ModalDialog';

export {
  Popover,
  PopoverAnchor,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverPortal,
  PopoverTitle,
  PopoverTrigger,
} from './molecules/Popover';
export type {
  PopoverContentProps,
  PopoverContentVariant,
  PopoverContentWidth,
  PopoverDescriptionProps,
  PopoverHeaderProps,
  PopoverProps,
  PopoverTitleProps,
} from './molecules/Popover';

export { SegmentedTabs } from './molecules/SegmentedTabs';
export type {
  SegmentedTabOption,
  SegmentedTabsOrientation,
  SegmentedTabsProps,
  SegmentedTabsSize,
} from './molecules/SegmentedTabs';

export { DEFAULT_TOAST_DURATION_MS, ToastStack, useToastQueue } from './molecules/ToastStack';
export type {
  ToastAction,
  ToastInput,
  ToastItem,
  ToastPosition,
  ToastStackProps,
  ToastTone,
  UseToastQueueOptions,
  UseToastQueueResult,
} from './molecules/ToastStack';

export { VoiceCapsule } from './molecules/VoiceCapsule';
export type {
  VoiceCapsuleLabels,
  VoiceCapsuleProps,
  VoiceCapsuleState,
  VoicePlaybackRate,
} from './molecules/VoiceCapsule';
