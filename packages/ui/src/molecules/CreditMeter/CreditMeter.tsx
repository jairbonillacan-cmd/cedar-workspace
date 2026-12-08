import type { PlanCode } from '@cedar/domain';
import { PLAN_DEFAULTS } from '@cedar/domain/constants';
import {
  DEFAULT_LOCALE,
  type SupportedLocale,
  formatCredits,
  formatStorageBytes,
} from '@cedar/i18n';
import { AlertTriangle, ChevronRight, Info } from 'lucide-react';
import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '../../lib/cn';
import { resolveDefaultUiLocale } from '../../utils/default-locale';
import './CreditMeter.css';

export type CreditMeterVariant = 'compact' | 'detailed';
export type CreditMeterTone = 'normal' | 'low' | 'depleted';

export interface CreditMeterLabels {
  title: string;
  creditsProgressLabel: string;
  storageProgressLabel: string;
  planBetaFree: string;
  planPro: string;
  monthlyLabel: string;
  topupLabel: string;
  storageLabel: string;
  lowNotice: string;
  depletedNotice: string;
  actionLabel: string;
}

export interface CreditMeterProps extends Omit<ComponentPropsWithoutRef<'div'>, 'children'> {
  variant?: CreditMeterVariant;
  remaining: number;
  monthlyAllowance?: number;
  topupBalance?: number;
  planCode?: PlanCode;
  storageBytesUsed?: number;
  maxStorageBytes?: number;
  showStorage?: boolean;
  resetDateLabel?: string;
  onViewDetails?: () => void;
  locale?: SupportedLocale;
  labels?: Partial<CreditMeterLabels>;
}

const LOW_CREDIT_RATIO = 0.15;
const BYTES_PER_MIB = 1024 * 1024;

const DEFAULT_LABELS_BY_LOCALE: Record<SupportedLocale, CreditMeterLabels> = {
  es: {
    title: 'Uso y créditos',
    creditsProgressLabel: 'Créditos mensuales disponibles',
    storageProgressLabel: 'Almacenamiento utilizado',
    planBetaFree: 'Beta gratuito',
    planPro: 'Pro',
    monthlyLabel: 'Créditos del mes',
    topupLabel: 'Saldo adicional',
    storageLabel: 'Almacenamiento',
    lowNotice: 'Quedan pocos créditos de IA este mes',
    depletedNotice:
      'No quedan créditos de IA disponibles este mes. Tus notas manuales, tareas y calendario siguen funcionando sin pérdida de datos.',
    actionLabel: 'Ver desglose',
  },
  en: {
    title: 'Usage & credits',
    creditsProgressLabel: 'Available monthly credits',
    storageProgressLabel: 'Storage used',
    planBetaFree: 'Free beta',
    planPro: 'Pro',
    monthlyLabel: 'Monthly credits',
    topupLabel: 'Top-up balance',
    storageLabel: 'Storage',
    lowNotice: 'Running low on AI credits this month',
    depletedNotice:
      'No AI credits left this month. Your manual notes, tasks, and calendar keep working without losing data.',
    actionLabel: 'View breakdown',
  },
};

function toNonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function clampRatio(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(1, value);
}

export function getCreditMeterTone(
  remaining: number,
  monthlyAllowance: number,
  topupBalance = 0,
): CreditMeterTone {
  const safeRemaining = toNonNegative(remaining);
  const safeTopup = toNonNegative(topupBalance);
  const safeAllowance = toNonNegative(monthlyAllowance);

  if (safeRemaining + safeTopup <= 0) {
    return 'depleted';
  }

  if (safeAllowance > 0 && safeRemaining / safeAllowance <= LOW_CREDIT_RATIO) {
    return 'low';
  }

  return 'normal';
}

export function CreditMeter({
  variant = 'compact',
  remaining,
  monthlyAllowance,
  topupBalance = 0,
  planCode = 'beta_free',
  storageBytesUsed = 0,
  maxStorageBytes,
  showStorage = true,
  resetDateLabel,
  onViewDetails,
  locale,
  labels: labelOverrides,
  className,
  ...rest
}: CreditMeterProps) {
  const resolvedLocale = locale ?? resolveDefaultUiLocale();
  const defaultLabels =
    DEFAULT_LABELS_BY_LOCALE[resolvedLocale] ?? DEFAULT_LABELS_BY_LOCALE[DEFAULT_LOCALE];
  const labels: CreditMeterLabels = {
    ...defaultLabels,
    ...labelOverrides,
  };

  const planDefaults = PLAN_DEFAULTS[planCode];
  const safeAllowance = toNonNegative(monthlyAllowance ?? planDefaults.monthlyCredits);
  const safeRemaining = toNonNegative(remaining);
  const safeTopup = toNonNegative(topupBalance);
  const safeMaxStorage = toNonNegative(
    maxStorageBytes ?? planDefaults.maxStorageMb * BYTES_PER_MIB,
  );
  const safeStorageUsed = toNonNegative(storageBytesUsed);

  const tone = getCreditMeterTone(safeRemaining, safeAllowance, safeTopup);
  const creditRatio = safeAllowance > 0 ? clampRatio(safeRemaining / safeAllowance) : 0;
  const clampedCreditsNow = Math.min(safeRemaining, safeAllowance);

  const storageRatio = safeMaxStorage > 0 ? clampRatio(safeStorageUsed / safeMaxStorage) : 0;
  const clampedStorageNow = Math.min(safeStorageUsed, safeMaxStorage);
  const storageTone = storageRatio >= 1 ? 'danger' : storageRatio >= 0.85 ? 'warning' : 'normal';

  const formattedRemaining = new Intl.NumberFormat(resolvedLocale, {
    maximumFractionDigits: 1,
  }).format(safeRemaining);
  const formattedAllowanceWithUnit = formatCredits(safeAllowance, resolvedLocale);
  const creditsSummary = `${formattedRemaining} / ${formattedAllowanceWithUnit}`;
  const storageSummary = `${formatStorageBytes(safeStorageUsed, resolvedLocale)} / ${formatStorageBytes(safeMaxStorage, resolvedLocale)}`;
  const planBadgeText = planCode === 'pro' ? labels.planPro : labels.planBetaFree;

  if (variant === 'compact') {
    return (
      <div
        data-variant="compact"
        data-tone={tone}
        className={cn('cedar-credit-meter cedar-credit-meter--compact', className)}
        {...rest}
      >
        <div className="cedar-credit-meter__compact-row">
          <span className="cedar-credit-meter__compact-value">
            <span className="cedar-credit-meter__dot" aria-hidden="true" />
            <span>{creditsSummary}</span>
          </span>

          {onViewDetails ? (
            <button
              type="button"
              className="cedar-credit-meter__compact-action"
              aria-label={labels.actionLabel}
              onClick={onViewDetails}
            >
              <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="cedar-credit-meter__track cedar-credit-meter__track--credits">
          <progress
            className="cedar-credit-meter__native-progress"
            max={Math.max(1, safeAllowance)}
            value={clampedCreditsNow}
            aria-label={labels.creditsProgressLabel}
            aria-valuemin={0}
            aria-valuemax={safeAllowance}
            aria-valuenow={clampedCreditsNow}
            aria-valuetext={creditsSummary}
          />
          <span
            className="cedar-credit-meter__fill cedar-credit-meter__fill--credits"
            aria-hidden="true"
            style={{ transform: `scaleX(${creditRatio})` }}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      data-variant="detailed"
      data-tone={tone}
      className={cn('cedar-credit-meter cedar-credit-meter--detailed', className)}
      {...rest}
    >
      <div className="cedar-credit-meter__header">
        <p className="cedar-credit-meter__title">{labels.title}</p>
        <span className="cedar-credit-meter__plan-badge" data-plan={planCode}>
          {planBadgeText}
        </span>
      </div>

      <div className="cedar-credit-meter__section">
        <div className="cedar-credit-meter__metric-row">
          <span className="cedar-credit-meter__label">{labels.monthlyLabel}</span>
          <span className="cedar-credit-meter__value cedar-credit-meter__value--credits">
            {creditsSummary}
          </span>
        </div>

        <div className="cedar-credit-meter__track cedar-credit-meter__track--credits">
          <progress
            className="cedar-credit-meter__native-progress"
            max={Math.max(1, safeAllowance)}
            value={clampedCreditsNow}
            aria-label={labels.creditsProgressLabel}
            aria-valuemin={0}
            aria-valuemax={safeAllowance}
            aria-valuenow={clampedCreditsNow}
            aria-valuetext={creditsSummary}
          />
          <span
            className="cedar-credit-meter__fill cedar-credit-meter__fill--credits"
            aria-hidden="true"
            style={{ transform: `scaleX(${creditRatio})` }}
          />
        </div>

        {safeTopup > 0 ? (
          <div className="cedar-credit-meter__topup">
            <span className="cedar-credit-meter__topup-label">{labels.topupLabel}</span>
            <span className="cedar-credit-meter__topup-value">
              +{formatCredits(safeTopup, resolvedLocale)}
            </span>
          </div>
        ) : null}
      </div>

      {showStorage ? (
        <div className="cedar-credit-meter__section">
          <div className="cedar-credit-meter__metric-row">
            <span className="cedar-credit-meter__label">{labels.storageLabel}</span>
            <span className="cedar-credit-meter__value">{storageSummary}</span>
          </div>

          <div className="cedar-credit-meter__track">
            <progress
              className="cedar-credit-meter__native-progress"
              max={Math.max(1, safeMaxStorage)}
              value={clampedStorageNow}
              aria-label={labels.storageProgressLabel}
              aria-valuemin={0}
              aria-valuemax={safeMaxStorage}
              aria-valuenow={clampedStorageNow}
              aria-valuetext={storageSummary}
            />
            <span
              className="cedar-credit-meter__fill cedar-credit-meter__fill--storage"
              data-storage-tone={storageTone}
              aria-hidden="true"
              style={{ transform: `scaleX(${storageRatio})` }}
            />
          </div>
        </div>
      ) : null}

      {tone === 'low' ? (
        <output className="cedar-credit-meter__notice" data-tone="low">
          <AlertTriangle
            size={16}
            strokeWidth={1.5}
            className="cedar-credit-meter__notice-icon"
            aria-hidden="true"
          />
          <p className="cedar-credit-meter__notice-text">{labels.lowNotice}</p>
        </output>
      ) : null}

      {tone === 'depleted' ? (
        <output className="cedar-credit-meter__notice" data-tone="depleted">
          <Info
            size={16}
            strokeWidth={1.5}
            className="cedar-credit-meter__notice-icon"
            aria-hidden="true"
          />
          <p className="cedar-credit-meter__notice-text">{labels.depletedNotice}</p>
        </output>
      ) : null}

      {resetDateLabel || onViewDetails ? (
        <div className="cedar-credit-meter__footer">
          <span className="cedar-credit-meter__reset">{resetDateLabel ?? ''}</span>
          {onViewDetails ? (
            <button type="button" className="cedar-credit-meter__action" onClick={onViewDetails}>
              <span>{labels.actionLabel}</span>
              <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
