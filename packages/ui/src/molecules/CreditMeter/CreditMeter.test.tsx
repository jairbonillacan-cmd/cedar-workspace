import { formatCredits, formatStorageBytes } from '@cedar/i18n';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CreditMeter, getCreditMeterTone } from './CreditMeter';

const MB = 1024 * 1024;

describe('CreditMeter', () => {
  it('computes calm tones accurately for normal, low (<= 15%), and depleted (0)', () => {
    expect(getCreditMeterTone(84, 100)).toBe('normal');
    expect(getCreditMeterTone(16, 100)).toBe('normal');
    expect(getCreditMeterTone(15, 100)).toBe('low');
    expect(getCreditMeterTone(1, 100)).toBe('low');
    expect(getCreditMeterTone(0, 100, 25)).toBe('low');
    expect(getCreditMeterTone(0, 100, 0)).toBe('depleted');
  });

  it('renders compact variant with tabular readout, scaleX fill, and accessible progressbar', () => {
    const onViewDetails = vi.fn();
    const { container } = render(
      <CreditMeter
        variant="compact"
        remaining={84}
        monthlyAllowance={100}
        onViewDetails={onViewDetails}
      />,
    );

    expect(screen.getByText(`84 / ${formatCredits(100, 'es')}`)).toBeInTheDocument();

    const progress = screen.getByRole('progressbar', { name: 'Créditos mensuales disponibles' });
    expect(progress).toHaveAttribute('aria-valuemin', '0');
    expect(progress).toHaveAttribute('aria-valuemax', '100');
    expect(progress).toHaveAttribute('aria-valuenow', '84');

    const fill = container.querySelector<HTMLElement>('.cedar-credit-meter__fill--credits');
    expect(fill?.style.transform).toBe('scaleX(0.84)');

    fireEvent.click(screen.getByRole('button', { name: 'Ver desglose' }));
    expect(onViewDetails).toHaveBeenCalledTimes(1);
  });

  it('renders detailed variant with plan badge, topup balance, and R2 storage progress bar', () => {
    const used = 50 * MB;
    const max = 150 * MB;

    render(
      <CreditMeter
        variant="detailed"
        planCode="pro"
        remaining={1500}
        monthlyAllowance={2000}
        topupBalance={75}
        storageBytesUsed={used}
        maxStorageBytes={max}
        resetDateLabel="Se renueva el 1 de enero"
      />,
    );

    expect(screen.getByText('Pro')).toBeInTheDocument();
    expect(screen.getByText(`+${formatCredits(75, 'es')}`)).toBeInTheDocument();
    expect(
      screen.getByText(`${formatStorageBytes(used, 'es')} / ${formatStorageBytes(max, 'es')}`),
    ).toBeInTheDocument();

    const storageBar = screen.getByRole('progressbar', { name: 'Almacenamiento utilizado' });
    expect(storageBar).toHaveAttribute('aria-valuemin', '0');
    expect(storageBar).toHaveAttribute('aria-valuemax', String(max));
    expect(storageBar).toHaveAttribute('aria-valuenow', String(used));
  });

  it('hides topup balance when zero and shows Beta gratuito badge for beta_free plan', () => {
    render(
      <CreditMeter
        variant="detailed"
        planCode="beta_free"
        remaining={84}
        monthlyAllowance={100}
        topupBalance={0}
      />,
    );

    expect(screen.getByText('Beta gratuito')).toBeInTheDocument();
    expect(screen.queryByText('Saldo adicional')).not.toBeInTheDocument();
  });

  it('shows calm low and zero-data-loss depleted notices in detailed mode', () => {
    const { rerender } = render(
      <CreditMeter variant="detailed" remaining={12} monthlyAllowance={100} />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Quedan pocos créditos de IA este mes');

    rerender(<CreditMeter variant="detailed" remaining={0} monthlyAllowance={100} />);

    expect(screen.getByRole('status')).toHaveTextContent(
      'Tus notas manuales, tareas y calendario siguen funcionando sin pérdida de datos.',
    );
  });

  it('supports English default labels, formatting, clamping overflow ratios, and optional hidden storage', () => {
    const onViewDetails = vi.fn();
    const { container, rerender } = render(
      <CreditMeter
        variant="detailed"
        locale="en"
        remaining={150}
        monthlyAllowance={100}
        showStorage={false}
        onViewDetails={onViewDetails}
      />,
    );

    expect(screen.getByText('Usage & credits')).toBeInTheDocument();
    expect(screen.getByText('Free beta')).toBeInTheDocument();
    expect(screen.getByText('Monthly credits')).toBeInTheDocument();
    expect(screen.getByText(`150 / ${formatCredits(100, 'en')}`)).toBeInTheDocument();
    expect(
      screen.getByRole('progressbar', { name: 'Available monthly credits' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('progressbar', { name: 'Storage used' })).not.toBeInTheDocument();

    const fill = container.querySelector<HTMLElement>('.cedar-credit-meter__fill--credits');
    expect(fill?.style.transform).toBe('scaleX(1)');

    fireEvent.click(screen.getByRole('button', { name: 'View breakdown' }));
    expect(onViewDetails).toHaveBeenCalledTimes(1);

    rerender(
      <CreditMeter
        variant="detailed"
        locale="en"
        remaining={10}
        monthlyAllowance={100}
        topupBalance={25}
      />,
    );
    expect(screen.getByText('Top-up balance')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Storage used' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Running low on AI credits this month');

    rerender(<CreditMeter variant="detailed" locale="en" remaining={0} monthlyAllowance={100} />);
    expect(screen.getByRole('status')).toHaveTextContent('No AI credits left this month.');
  });
});
