import { render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import * as CedarUI from '../src/index';

describe('@cedar/ui barrel exports', () => {
  it('exports package utilities and all 10 atoms', () => {
    expect(CedarUI.UI_PACKAGE).toBe('@cedar/ui');
    expect(typeof CedarUI.cn).toBe('function');

    expect(typeof CedarUI.Button).toBe('function');
    expect(typeof CedarUI.IconButton).toBe('function');
    expect(typeof CedarUI.Badge).toBe('function');
    expect(typeof CedarUI.Chip).toBe('function');
    expect(typeof CedarUI.Kbd).toBe('function');
    expect(typeof CedarUI.Skeleton).toBe('function');
    expect(typeof CedarUI.ThinkingStatus).toBe('function');
    expect(typeof CedarUI.Input).toBe('function');
    expect(typeof CedarUI.Textarea).toBe('function');
    expect(typeof CedarUI.Checkbox).toBe('function');
    expect(typeof CedarUI.Toggle).toBe('function');
  });

  it('exports all 9 molecules, compound subcomponents, hooks, and constants', () => {
    expect(typeof CedarUI.SegmentedTabs).toBe('function');

    expect(CedarUI.DropdownMenu).toBeDefined();
    expect(CedarUI.DropdownMenuTrigger).toBeDefined();
    expect(CedarUI.DropdownMenuPortal).toBeDefined();
    expect(CedarUI.DropdownMenuGroup).toBeDefined();
    expect(typeof CedarUI.DropdownMenuContent).toBe('function');
    expect(typeof CedarUI.DropdownMenuItem).toBe('function');
    expect(typeof CedarUI.DropdownMenuCheckboxItem).toBe('function');
    expect(typeof CedarUI.DropdownMenuLabel).toBe('function');
    expect(typeof CedarUI.DropdownMenuSeparator).toBe('function');
    expect(typeof CedarUI.DropdownMenuShortcut).toBe('function');

    expect(CedarUI.Popover).toBeDefined();
    expect(CedarUI.PopoverTrigger).toBeDefined();
    expect(CedarUI.PopoverAnchor).toBeDefined();
    expect(CedarUI.PopoverPortal).toBeDefined();
    expect(CedarUI.PopoverClose).toBeDefined();
    expect(typeof CedarUI.PopoverContent).toBe('function');
    expect(typeof CedarUI.PopoverHeader).toBe('function');
    expect(typeof CedarUI.PopoverTitle).toBe('function');
    expect(typeof CedarUI.PopoverDescription).toBe('function');

    expect(typeof CedarUI.ModalDialog).toBe('function');
    expect(CedarUI.ModalDialogRoot).toBeDefined();
    expect(CedarUI.ModalDialogTrigger).toBeDefined();
    expect(CedarUI.ModalDialogPortal).toBeDefined();
    expect(typeof CedarUI.ModalDialogOverlay).toBe('function');
    expect(typeof CedarUI.ModalDialogContent).toBe('function');
    expect(typeof CedarUI.ModalDialogHeader).toBe('function');
    expect(typeof CedarUI.ModalDialogTitle).toBe('function');
    expect(typeof CedarUI.ModalDialogDescription).toBe('function');
    expect(typeof CedarUI.ModalDialogBody).toBe('function');
    expect(typeof CedarUI.ModalDialogFooter).toBe('function');
    expect(CedarUI.ModalDialogClose).toBeDefined();

    expect(typeof CedarUI.BottomSheet).toBe('function');
    expect(CedarUI.BottomSheetRoot).toBeDefined();
    expect(CedarUI.BottomSheetTrigger).toBeDefined();
    expect(CedarUI.BottomSheetPortal).toBeDefined();
    expect(typeof CedarUI.BottomSheetOverlay).toBe('function');
    expect(typeof CedarUI.BottomSheetContent).toBe('function');
    expect(typeof CedarUI.BottomSheetHeader).toBe('function');
    expect(typeof CedarUI.BottomSheetTitle).toBe('function');
    expect(typeof CedarUI.BottomSheetDescription).toBe('function');
    expect(typeof CedarUI.BottomSheetBody).toBe('function');
    expect(typeof CedarUI.BottomSheetFooter).toBe('function');
    expect(CedarUI.BottomSheetClose).toBeDefined();

    expect(typeof CedarUI.ToastStack).toBe('function');
    expect(typeof CedarUI.useToastQueue).toBe('function');
    expect(CedarUI.DEFAULT_TOAST_DURATION_MS).toBe(5000);

    expect(typeof CedarUI.VoiceCapsule).toBe('function');
    expect(typeof CedarUI.AttachmentCard).toBe('function');
    expect(typeof CedarUI.CreditMeter).toBe('function');
    expect(typeof CedarUI.getCreditMeterTone).toBe('function');
  });

  it('smoke-renders atoms and molecules imported from the public barrel', () => {
    render(
      createElement(
        'div',
        null,
        createElement(CedarUI.Button, null, 'Guardar'),
        createElement(CedarUI.IconButton, { 'aria-label': 'Buscar' }, '+'),
        createElement(CedarUI.Badge, null, 'Hoy'),
        createElement(CedarUI.Chip, null, 'Producto'),
        createElement(CedarUI.Kbd, { keys: ['Cmd', 'K'] }),
        createElement(CedarUI.Skeleton, { variant: 'text', lines: 2 }),
        createElement(CedarUI.ThinkingStatus, { state: 'thinking' }),
        createElement(CedarUI.Input, { label: 'Título', defaultValue: 'Nota semanal' }),
        createElement(CedarUI.Textarea, { label: 'Notas', defaultValue: 'Resumen' }),
        createElement(CedarUI.Checkbox, { label: 'Completar revisión' }),
        createElement(CedarUI.Toggle, { label: 'Planear con IA' }),
        createElement(CedarUI.SegmentedTabs, {
          'aria-label': 'Vista',
          options: [
            { value: 'list', label: 'Lista' },
            { value: 'board', label: 'Tablero' },
          ],
          value: 'list',
          onValueChange: () => undefined,
        }),
        createElement(CedarUI.VoiceCapsule, { state: 'idle' }),
        createElement(CedarUI.AttachmentCard, {
          kind: 'pdf',
          fileName: 'agenda.pdf',
          sizeBytes: 2048,
        }),
        createElement(CedarUI.CreditMeter, { remaining: 84, monthlyAllowance: 100 }),
        createElement(CedarUI.ToastStack, { toasts: [], onDismiss: () => undefined }),
      ),
    );

    expect(screen.getByRole('button', { name: 'Guardar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Buscar' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Título' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Notas' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Completar revisión' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Planear con IA' })).toBeInTheDocument();
    expect(screen.getByRole('tablist', { name: 'Vista' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Cápsula de voz' })).toBeInTheDocument();
    expect(screen.getByText('agenda.pdf')).toBeInTheDocument();
    expect(
      screen.getByRole('progressbar', { name: 'Créditos mensuales disponibles' }),
    ).toBeInTheDocument();
  });
});
