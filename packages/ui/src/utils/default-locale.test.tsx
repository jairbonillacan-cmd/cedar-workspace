import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Chip } from '../atoms/Badge';
import { Input } from '../atoms/Input';
import { AttachmentCard } from '../molecules/AttachmentCard';
import { BottomSheet } from '../molecules/BottomSheet';
import { CreditMeter } from '../molecules/CreditMeter';
import { ModalDialog } from '../molecules/ModalDialog';
import { ToastStack } from '../molecules/ToastStack';
import { VoiceCapsule } from '../molecules/VoiceCapsule';
import { resolveDefaultUiLocale } from './default-locale';

describe('resolveDefaultUiLocale and localized default ARIA labels', () => {
  const originalLang = document.documentElement.lang;

  afterEach(() => {
    cleanup();
    document.documentElement.lang = originalLang;
  });

  it('resolves en when documentElement.lang starts with en and falls back to es otherwise', () => {
    document.documentElement.lang = '';
    expect(resolveDefaultUiLocale()).toBe('es');

    document.documentElement.lang = 'es-MX';
    expect(resolveDefaultUiLocale()).toBe('es');

    document.documentElement.lang = 'en';
    expect(resolveDefaultUiLocale()).toBe('en');

    document.documentElement.lang = 'en-US';
    expect(resolveDefaultUiLocale()).toBe('en');

    document.documentElement.lang = ' EN ';
    expect(resolveDefaultUiLocale()).toBe('en');
  });

  it('uses native English accessibility defaults across @cedar/ui when documentElement.lang is en', () => {
    document.documentElement.lang = 'en';

    render(
      <div>
        <Chip onRemove={vi.fn()}>Design</Chip>
        <Chip onRemove={vi.fn()}>
          <span>Nested</span>
        </Chip>
        <Input clearable defaultValue="Cedar" />
        <AttachmentCard
          kind="pdf"
          fileName="spec.pdf"
          sizeBytes={2_097_152}
          pageCount={3}
          onOpen={vi.fn()}
          onRemove={vi.fn()}
        />
        <ToastStack toasts={[{ id: 't1', title: 'Saved', duration: null }]} onDismiss={vi.fn()} />
        <CreditMeter remaining={84} monthlyAllowance={100} onViewDetails={vi.fn()} />
        <VoiceCapsule state="idle" onStart={vi.fn()} />
      </div>,
    );

    expect(screen.getByRole('button', { name: 'Remove Design' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove tag' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear field' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open spec.pdf' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove spec.pdf' })).toBeInTheDocument();
    expect(screen.getByText('3 pages')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Notifications' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dismiss notification' })).toBeInTheDocument();
    expect(
      screen.getByRole('progressbar', { name: 'Available monthly credits' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Voice capsule' })).toBeInTheDocument();

    cleanup();

    render(
      <ModalDialog open title="Preferences" onOpenChange={vi.fn()}>
        <p>Body</p>
      </ModalDialog>,
    );
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();

    cleanup();

    render(
      <BottomSheet open title="Quick actions" onOpenChange={vi.fn()}>
        <p>Body</p>
      </BottomSheet>,
    );
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });
});
