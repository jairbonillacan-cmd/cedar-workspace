import {
  type CalendarConnectionSummary,
  type PushSubscriptionSummary,
  isCedarApiError,
} from '@cedar/api-client/lite';
import type {
  CreditActionType,
  CreditLedgerEntry,
  CreditLedgerStatus,
  NotificationPreferences,
  ThemeMode,
} from '@cedar/domain';
import {
  type SupportedLocale,
  type TranslateFn,
  type TranslationKey,
  formatRelativeDate,
  formatShortDateTime,
} from '@cedar/i18n';
import {
  Badge,
  type BadgeTone,
  Button,
  Checkbox,
  CreditMeter,
  type CreditMeterLabels,
  ModalDialog,
  type SegmentedTabOption,
  SegmentedTabs,
  Skeleton,
  Toggle,
} from '@cedar/ui';
import {
  AlertCircle,
  Bell,
  BellOff,
  Calendar,
  CheckCircle2,
  Download,
  Gauge,
  Link2,
  LogOut,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Trash2,
  Unlink,
  User,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppearancePopover } from '../../components/AppearancePopover';
import { useAuthState, useCredits } from '../../lib/auth-context';
import { LIVE_HINT_EVENT_NAME, useApiClient } from '../../lib/clients';
import { readDefaultAiPreference, writeDefaultAiPreference } from '../../lib/default-ai';
import { useI18n } from '../../lib/i18n';
import {
  type NotificationPermissionState,
  getBrowserPushSubscription,
  getNotificationPermissionState,
  isWebPushSupported,
  subscribeBrowserWebPush,
  unsubscribeBrowserWebPush,
} from '../../lib/push-notifications';
import { Link, useRouter } from '../../lib/router';
import { useThemeActions, useThemeMode } from '../../lib/theme';
import { TimePickerPopover } from '../notes/DateTimePickers';
import {
  AI_SYNC_MODE_STORAGE_KEY,
  type AiSyncMode,
  readAiSyncMode,
  writeAiSyncMode,
} from '../notes/aiNoteScheduler';
import './SettingsView.css';

const DEFAULT_LEDGER_LIMIT = 20;
const COMPACT_VIEWPORT_QUERY = '(max-width: 767px)';

export const DEFAULT_AI_STORAGE_KEY = 'cedar-default-ai';

export type SettingsTab = 'account' | 'credits' | 'preferences';

export function resolveSettingsTab(raw: string | null | undefined): SettingsTab {
  switch (raw) {
    case 'credits':
    case 'usage':
      return 'credits';
    case 'preferences':
    case 'appearance':
    case 'theme':
    case 'ai':
      return 'preferences';
    default:
      return 'account';
  }
}

export function readStoredDefaultAi(storage?: Pick<Storage, 'getItem'> | null): boolean {
  if (storage === undefined) {
    return readDefaultAiPreference();
  }
  try {
    return storage?.getItem(DEFAULT_AI_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function writeStoredDefaultAi(
  enabled: boolean,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
): void {
  if (storage === undefined) {
    writeDefaultAiPreference(enabled);
    return;
  }
  try {
    if (!storage) {
      return;
    }
    storage.setItem(DEFAULT_AI_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage access errors.
  }
}

function useIsCompactViewport(): boolean {
  const [isCompact, setIsCompact] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia(COMPACT_VIEWPORT_QUERY).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia(COMPACT_VIEWPORT_QUERY);
    const update = (event?: MediaQueryListEvent) => {
      setIsCompact(event ? event.matches : mql.matches);
    };
    update();

    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', update);
      return () => {
        mql.removeEventListener('change', update);
      };
    }
    return undefined;
  }, []);

  return isCompact;
}

interface SettingsLocalCopy {
  readonly navLabel: string;
  readonly preferencesTab: string;
  readonly preferencesTitle: string;
  readonly emailLabel: string;
  readonly verifiedBadge: string;
  readonly unverifiedBadge: string;
  readonly notSignedInTitle: string;
  readonly notSignedIn: string;
  readonly defaultAiTitle: string;
  readonly defaultAiDescription: string;
  readonly aiSyncModeTitle: string;
  readonly aiSyncModeDescription: string;
  readonly aiSyncAuto: string;
  readonly aiSyncReview: string;
  readonly languageDescription: string;
  readonly appearanceDescription: string;
  readonly customizeAppearance: string;
  readonly refresh: string;
  readonly loadMoreLedger: string;
  readonly resetsOn: string;
  readonly monthlyCreditsLabel: string;
  readonly topupLabel: string;
  readonly storageLabel: string;
  readonly creditsProgressLabel: string;
  readonly storageProgressLabel: string;
  readonly lowCreditsNotice: string;
  readonly depletedCreditsNotice: string;
  readonly colAction: string;
  readonly colCost: string;
  readonly colDate: string;
  readonly colStatus: string;
  readonly colCredits: string;
  readonly actionLabels: Readonly<Record<CreditActionType, string>>;
  readonly statusLabels: Readonly<Record<CreditLedgerStatus, string>>;
  readonly dataPrivacyTitle: string;
  readonly dataPrivacyDescription: string;
  readonly exportDataButton: string;
  readonly exportDataSuccess: string;
  readonly deleteAccountButton: string;
  readonly deleteAccountModalTitle: string;
  readonly deleteAccountModalDescription: string;
  readonly deleteAccountCheckboxLabel: string;
  readonly deleteAccountConfirmButton: string;
  readonly calendarsTitle: string;
  readonly calendarsDescription: string;
  readonly calendarsGuestHint: string;
  readonly calendarsConnectButton: string;
  readonly calendarsReconnectButton: string;
  readonly calendarsSyncNowButton: string;
  readonly calendarsDisconnectButton: string;
  readonly calendarsConnectedBanner: string;
  readonly calendarsErrorBanner: string;
  readonly calendarsNotConfigured: string;
  readonly calendarsStatusActive: string;
  readonly calendarsStatusNeedsReauth: string;
  readonly calendarsStatusError: string;
  readonly calendarsReauthHint: string;
  readonly calendarsLastSyncedPrefix: string;
  readonly calendarsNeverSynced: string;
  readonly calendarsSyncedNotice: string;
  readonly calendarsDisconnectedNotice: string;
  readonly notificationsTitle: string;
  readonly notificationsPrivacyNote: string;
  readonly notificationsGuestHint: string;
  readonly pushRowTitle: string;
  readonly pushRowIdleDesc: string;
  readonly pushRowUnsupported: string;
  readonly pushRowDenied: string;
  readonly pushActiveSingle: string;
  readonly pushActivePlural: string;
  readonly pushEnableButton: string;
  readonly pushDisableButton: string;
  readonly pushEnabledNotice: string;
  readonly pushDisabledNotice: string;
  readonly pushUnconfiguredNotice: string;
  readonly pushDismissedNotice: string;
  readonly quietHoursTitle: string;
  readonly quietHoursDescription: string;
  readonly quietHoursStartLabel: string;
  readonly quietHoursEndLabel: string;
  readonly quietHoursUnsetPlaceholder: string;
  readonly quietHoursClearStart: string;
  readonly quietHoursClearEnd: string;
  readonly quietHoursIncompleteError: string;
  readonly morningDigestTitle: string;
  readonly morningDigestDescription: string;
  readonly morningDigestSavedOn: string;
  readonly morningDigestSavedOff: string;
  readonly timezoneLabel: string;
  readonly useLocalTimezone: string;
  readonly saveNotificationPrefsButton: string;
  readonly unsavedNotificationChanges: string;
  readonly notificationPrefsSavedNotice: string;
}

const SETTINGS_COPY: Readonly<Record<SupportedLocale, SettingsLocalCopy>> = {
  es: {
    navLabel: 'Secciones de ajustes',
    preferencesTab: 'Preferencias e IA',
    preferencesTitle: 'Preferencias e IA',
    emailLabel: 'Correo',
    verifiedBadge: 'Verificado',
    unverifiedBadge: 'Pendiente',
    notSignedInTitle: 'Sesión local',
    notSignedIn: 'Inicia sesión para ver los detalles de tu cuenta y sincronizar tus dispositivos',
    defaultAiTitle: 'Planear con IA por defecto',
    defaultAiDescription:
      'Activa automáticamente la extracción de tareas y eventos al crear nuevas notas',
    aiSyncModeTitle: 'Modo de sincronización IA',
    aiSyncModeDescription:
      'Elige si las tareas y eventos extraídos se guardan al instante o esperan tu revisión',
    aiSyncAuto: 'Automático',
    aiSyncReview: 'Revisar',
    languageDescription: 'Idioma de la interfaz y formato de fechas',
    appearanceDescription: 'Tema, tamaño de texto, ancho de notas y densidad de tareas',
    customizeAppearance: 'Personalizar apariencia',
    refresh: 'Actualizar',
    loadMoreLedger: 'Cargar más',
    resetsOn: 'Renueva el',
    monthlyCreditsLabel: 'Créditos del mes',
    topupLabel: 'Saldo adicional',
    storageLabel: 'Almacenamiento',
    creditsProgressLabel: 'Créditos mensuales disponibles',
    storageProgressLabel: 'Almacenamiento utilizado',
    lowCreditsNotice: 'Quedan pocos créditos de IA este mes',
    depletedCreditsNotice:
      'No quedan créditos de IA disponibles este mes. Tus notas manuales, tareas y calendario siguen funcionando sin pérdida de datos.',
    colAction: 'Acción',
    colCost: 'Consumo',
    colDate: 'Fecha',
    colStatus: 'Estado',
    colCredits: 'Créditos',
    actionLabels: {
      text_extract: 'Extracción de texto',
      reconcile: 'Reconciliación de nota',
      voice_stt: 'Transcripción de voz',
      image_vision: 'Análisis de imagen',
      pdf_digital: 'PDF digital',
      pdf_scanned: 'PDF escaneado',
      refund: 'Reembolso de créditos',
      monthly_grant: 'Asignación mensual',
      topup: 'Recarga adicional',
    },
    statusLabels: {
      reserved: 'Reservado',
      settled: 'Completado',
      refunded: 'Reembolsado',
    },
    dataPrivacyTitle: 'Datos y privacidad',
    dataPrivacyDescription:
      'Exporta una copia portátil de tus notas, tareas, eventos e ítems de En mente en JSON o elimina tu cuenta permanentemente.',
    exportDataButton: 'Exportar datos (JSON)',
    exportDataSuccess: 'Copia de tus datos descargada en formato JSON.',
    deleteAccountButton: 'Eliminar cuenta',
    deleteAccountModalTitle: 'Eliminar cuenta',
    deleteAccountModalDescription:
      'Esta acción elimina permanentemente tu cuenta, notas, tareas, eventos, adjuntos y conexiones de calendario. No se puede deshacer.',
    deleteAccountCheckboxLabel:
      'Entiendo que esta acción es permanente y eliminará todos mis datos',
    deleteAccountConfirmButton: 'Eliminar cuenta permanentemente',
    calendarsTitle: 'Calendarios conectados',
    calendarsDescription:
      'Sincroniza tus eventos y bloques de tiempo en dos vías con Google Calendar.',
    calendarsGuestHint: 'Inicia sesión para conectar Google Calendar y sincronizar tus eventos.',
    calendarsConnectButton: 'Conectar Google Calendar',
    calendarsReconnectButton: 'Reconectar',
    calendarsSyncNowButton: 'Sincronizar ahora',
    calendarsDisconnectButton: 'Desconectar',
    calendarsConnectedBanner: 'Google Calendar conectado correctamente.',
    calendarsErrorBanner:
      'No se pudo completar la conexión con Google Calendar. Inténtalo de nuevo.',
    calendarsNotConfigured:
      'La integración con Google Calendar no está configurada en este servidor.',
    calendarsStatusActive: 'Activo',
    calendarsStatusNeedsReauth: 'Requiere reconexión',
    calendarsStatusError: 'Error de sincronización',
    calendarsReauthHint:
      'Tu autorización con Google Calendar venció. Reconecta tu cuenta para reanudar la sincronización.',
    calendarsLastSyncedPrefix: 'Última sincronización',
    calendarsNeverSynced: 'Sin sincronización reciente',
    calendarsSyncedNotice: 'Calendario sincronizado correctamente.',
    calendarsDisconnectedNotice: 'Google Calendar desconectado.',
    notificationsTitle: 'Notificaciones y Web Push',
    notificationsPrivacyNote:
      'Solo usamos las notificaciones para recordatorios de tus tareas, eventos y avisos suaves de «En mente». Nunca enviamos marketing.',
    notificationsGuestHint:
      'Inicia sesión para activar avisos push, configurar «No molestar» y el resumen matutino.',
    pushRowTitle: 'Avisos push en este navegador',
    pushRowIdleDesc: 'Recibe recordatorios puntuales aunque la pestaña esté cerrada.',
    pushRowUnsupported: 'Este navegador no admite avisos Web Push.',
    pushRowDenied:
      'Los permisos de notificación están bloqueados en este navegador. Habilítalos desde la configuración del sitio.',
    pushActiveSingle: '1 suscripción activa',
    pushActivePlural: '{count} suscripciones activas',
    pushEnableButton: 'Activar avisos push',
    pushDisableButton: 'Desactivar avisos push',
    pushEnabledNotice: 'Avisos push activados en este navegador.',
    pushDisabledNotice: 'Avisos push desactivados.',
    pushUnconfiguredNotice: 'Los avisos push aún no están configurados en este servidor.',
    pushDismissedNotice:
      'No se concedió el permiso de notificaciones. Puedes intentarlo cuando quieras.',
    quietHoursTitle: 'No molestar',
    quietHoursDescription:
      'Pausa los avisos durante esta franja horaria. Déjalo vacío para recibir avisos siempre.',
    quietHoursStartLabel: 'Inicio',
    quietHoursEndLabel: 'Fin',
    quietHoursUnsetPlaceholder: 'Sin definir',
    quietHoursClearStart: 'Quitar hora de inicio',
    quietHoursClearEnd: 'Quitar hora de fin',
    quietHoursIncompleteError: 'Define tanto la hora de inicio como la de fin para «No molestar».',
    morningDigestTitle: 'Resumen matutino',
    morningDigestDescription:
      'Recibe un resumen diario por correo con tus tareas y eventos programados.',
    morningDigestSavedOn: 'Resumen matutino activado.',
    morningDigestSavedOff: 'Resumen matutino desactivado.',
    timezoneLabel: 'Zona horaria',
    useLocalTimezone: 'Usar zona local',
    saveNotificationPrefsButton: 'Guardar preferencias',
    unsavedNotificationChanges: 'Cambios sin guardar',
    notificationPrefsSavedNotice: 'Preferencias de notificación guardadas.',
  },
  en: {
    navLabel: 'Settings sections',
    preferencesTab: 'Preferences & AI',
    preferencesTitle: 'Preferences & AI',
    emailLabel: 'Email',
    verifiedBadge: 'Verified',
    unverifiedBadge: 'Pending',
    notSignedInTitle: 'Local workspace',
    notSignedIn: 'Sign in to manage your account and sync across devices',
    defaultAiTitle: 'Plan with AI by default',
    defaultAiDescription: 'Automatically enable task and event extraction when creating new notes',
    aiSyncModeTitle: 'AI sync mode',
    aiSyncModeDescription:
      'Choose whether extracted tasks and events save immediately or wait for your review',
    aiSyncAuto: 'Automatic',
    aiSyncReview: 'Review',
    languageDescription: 'Interface and date formatting language',
    appearanceDescription: 'Theme, text size, notes width, and task density',
    customizeAppearance: 'Customize appearance',
    refresh: 'Refresh',
    loadMoreLedger: 'Load more',
    resetsOn: 'Resets on',
    monthlyCreditsLabel: 'Monthly credits',
    topupLabel: 'Top-up balance',
    storageLabel: 'Storage',
    creditsProgressLabel: 'Monthly credits remaining',
    storageProgressLabel: 'Storage used',
    lowCreditsNotice: 'Running low on AI credits this month',
    depletedCreditsNotice:
      'No AI credits remain for this month. Manual notes, tasks, and calendar continue working with zero data loss.',
    colAction: 'Action',
    colCost: 'Cost',
    colDate: 'Date',
    colStatus: 'Status',
    colCredits: 'Credits',
    actionLabels: {
      text_extract: 'Text extraction',
      reconcile: 'Note reconciliation',
      voice_stt: 'Voice transcription',
      image_vision: 'Image analysis',
      pdf_digital: 'Digital PDF',
      pdf_scanned: 'Scanned PDF',
      refund: 'Credit refund',
      monthly_grant: 'Monthly allowance',
      topup: 'Top-up credits',
    },
    statusLabels: {
      reserved: 'Reserved',
      settled: 'Settled',
      refunded: 'Refunded',
    },
    dataPrivacyTitle: 'Data & privacy',
    dataPrivacyDescription:
      'Export a portable JSON copy of your notes, tasks, events, and In mind items, or permanently delete your account.',
    exportDataButton: 'Export data (JSON)',
    exportDataSuccess: 'Your JSON data backup has been downloaded.',
    deleteAccountButton: 'Delete account',
    deleteAccountModalTitle: 'Delete account',
    deleteAccountModalDescription:
      'This permanently removes your account, notes, tasks, events, attachments, and calendar connections. This cannot be undone.',
    deleteAccountCheckboxLabel: 'I understand this action is permanent and will delete all my data',
    deleteAccountConfirmButton: 'Delete account permanently',
    calendarsTitle: 'Connected calendars',
    calendarsDescription: 'Keep your events and time blocks synced with Google Calendar.',
    calendarsGuestHint: 'Sign in to connect Google Calendar and sync your events.',
    calendarsConnectButton: 'Connect Google Calendar',
    calendarsReconnectButton: 'Reconnect',
    calendarsSyncNowButton: 'Sync now',
    calendarsDisconnectButton: 'Disconnect',
    calendarsConnectedBanner: 'Google Calendar connected.',
    calendarsErrorBanner: 'Could not complete Google Calendar connection. Please try again.',
    calendarsNotConfigured: 'Google Calendar integration is not configured on this server.',
    calendarsStatusActive: 'Active',
    calendarsStatusNeedsReauth: 'Needs reconnection',
    calendarsStatusError: 'Sync error',
    calendarsReauthHint:
      'Your Google Calendar authorization expired. Reconnect your account to resume syncing.',
    calendarsLastSyncedPrefix: 'Last synced',
    calendarsNeverSynced: 'Not synced yet',
    calendarsSyncedNotice: 'Calendar synced.',
    calendarsDisconnectedNotice: 'Google Calendar disconnected.',
    notificationsTitle: 'Notifications & Web Push',
    notificationsPrivacyNote:
      'Notifications are only used for task and event reminders and gentle "In mind" nudges. Never marketing.',
    notificationsGuestHint:
      'Sign in to enable push notifications, quiet hours, and morning digest preferences.',
    pushRowTitle: 'Push notifications in this browser',
    pushRowIdleDesc: 'Receive timely reminders even when the tab is closed.',
    pushRowUnsupported: 'This browser does not support Web Push notifications.',
    pushRowDenied:
      'Notification permissions are blocked in this browser. Enable them from site settings.',
    pushActiveSingle: '1 active subscription',
    pushActivePlural: '{count} active subscriptions',
    pushEnableButton: 'Enable push notifications',
    pushDisableButton: 'Disable push notifications',
    pushEnabledNotice: 'Push notifications enabled for this browser.',
    pushDisabledNotice: 'Push notifications disabled.',
    pushUnconfiguredNotice: 'Push notifications are not configured on this server yet.',
    pushDismissedNotice: 'Notification permission was dismissed. You can enable it anytime.',
    quietHoursTitle: 'Quiet hours',
    quietHoursDescription:
      'Pause alerts during this window. Leave blank to receive alerts anytime.',
    quietHoursStartLabel: 'Start',
    quietHoursEndLabel: 'End',
    quietHoursUnsetPlaceholder: 'Not set',
    quietHoursClearStart: 'Clear start time',
    quietHoursClearEnd: 'Clear end time',
    quietHoursIncompleteError: 'Set both a start and end time for Quiet hours.',
    morningDigestTitle: 'Morning digest',
    morningDigestDescription: 'Receive a daily email digest with your scheduled tasks and events.',
    morningDigestSavedOn: 'Morning digest enabled.',
    morningDigestSavedOff: 'Morning digest disabled.',
    timezoneLabel: 'Timezone',
    useLocalTimezone: 'Use local timezone',
    saveNotificationPrefsButton: 'Save preferences',
    unsavedNotificationChanges: 'Unsaved changes',
    notificationPrefsSavedNotice: 'Notification preferences saved.',
  },
};

const LOCALE_LABELS: Readonly<Record<SupportedLocale, string>> = {
  es: 'Español',
  en: 'English',
};

const WEIGHT_KEYS = [
  'credits.weightText',
  'credits.weightVoice',
  'credits.weightImage',
  'credits.weightPdfDigital',
  'credits.weightPdfScanned',
] as const;

interface ParsedWeightRow {
  readonly key: (typeof WEIGHT_KEYS)[number];
  readonly action: string;
  readonly cost: string;
}

function splitWeightCopy(raw: string): { readonly action: string; readonly cost: string } {
  const separatorIndex = raw.indexOf(':');
  if (separatorIndex === -1) {
    return { action: raw, cost: '' };
  }
  return {
    action: raw.slice(0, separatorIndex).trim(),
    cost: raw.slice(separatorIndex + 1).trim(),
  };
}

function getLedgerStatusTone(status: CreditLedgerStatus): BadgeTone {
  switch (status) {
    case 'settled':
      return 'success';
    case 'reserved':
      return 'warning';
    case 'refunded':
      return 'accent';
  }
}

const RESET_DATE_FORMATTERS: Readonly<Record<SupportedLocale, Intl.DateTimeFormat>> = {
  es: new Intl.DateTimeFormat('es', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }),
  en: new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }),
};

const SIGNED_DELTA_FORMATTERS: Readonly<Record<SupportedLocale, Intl.NumberFormat>> = {
  es: new Intl.NumberFormat('es', {
    signDisplay: 'exceptZero',
    maximumFractionDigits: 1,
  }),
  en: new Intl.NumberFormat('en', {
    signDisplay: 'exceptZero',
    maximumFractionDigits: 1,
  }),
};

function formatResetDate(isoDate: string, locale: SupportedLocale, prefix: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }
  const formatted = RESET_DATE_FORMATTERS[locale].format(parsed);
  return `${prefix} ${formatted}`;
}

function formatSignedDelta(delta: number, locale: SupportedLocale): string {
  const safeValue = Number.isFinite(delta) ? delta : 0;
  return SIGNED_DELTA_FORMATTERS[locale].format(safeValue);
}

function mapApiErrorMessage(error: unknown, t: TranslateFn): string {
  if (isCedarApiError(error)) {
    const key: TranslationKey = `errors.${error.code}`;
    return t(key);
  }
  return t('errors.INTERNAL_ERROR');
}

const spotlightRectCache = new WeakMap<HTMLDivElement, DOMRect>();

/** Account card light drifts toward the pointer using compositor-only transform/opacity. */
function trackSpotlight(event: ReactPointerEvent<HTMLDivElement>): void {
  if (event.pointerType !== 'mouse') {
    return;
  }
  if (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'true') {
    return;
  }
  const card = event.currentTarget;
  let box = spotlightRectCache.get(card);
  if (!box || box.width <= 0 || box.height <= 0) {
    box = card.getBoundingClientRect();
    spotlightRectCache.set(card, box);
  }
  const normX = (event.clientX - box.left) / Math.max(1, box.width) - 0.5;
  const normY = Math.min((event.clientY - box.top) / Math.max(1, box.height), 0.65) - 0.5;
  card.style.setProperty('--cedar-spot-tx', `${(normX * 44).toFixed(1)}%`);
  card.style.setProperty('--cedar-spot-ty', `${(normY * 36).toFixed(1)}%`);
  card.style.setProperty('--cedar-spot-opacity', '1');
}

function resetSpotlight(event: ReactPointerEvent<HTMLDivElement>): void {
  spotlightRectCache.delete(event.currentTarget);
  event.currentTarget.style.removeProperty('--cedar-spot-tx');
  event.currentTarget.style.removeProperty('--cedar-spot-ty');
  event.currentTarget.style.removeProperty('--cedar-spot-opacity');
}

function getAccountInitial(name: string | undefined, email: string | undefined): string {
  const initial = (name?.trim() || email?.trim() || '').charAt(0);
  return initial ? initial.toUpperCase() : '?';
}

/**
 * Preserves table ARIA semantics in Safari/VoiceOver when CSS switches table
 * elements to `display: block`/`grid` under narrow container queries.
 */
function applyStackedTableAriaRoles(table: HTMLTableElement | null): void {
  if (!table) {
    return;
  }
  table.setAttribute('role', 'table');
  for (const section of table.querySelectorAll('thead, tbody')) {
    section.setAttribute('role', 'rowgroup');
  }
  for (const row of table.querySelectorAll('tr')) {
    row.setAttribute('role', 'row');
  }
  for (const colHeader of table.querySelectorAll('thead th')) {
    colHeader.setAttribute('role', 'columnheader');
  }
  for (const rowHeader of table.querySelectorAll('tbody th')) {
    rowHeader.setAttribute('role', 'rowheader');
  }
  for (const cell of table.querySelectorAll('tbody td')) {
    cell.setAttribute('role', 'cell');
  }
}

function resolveBrowserTimezone(): string {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (typeof tz === 'string' && tz.trim().length > 0) {
        return tz.trim().slice(0, 64);
      }
    }
  } catch {
    // Fall back to UTC if browser Intl lacks timezone support.
  }
  return 'UTC';
}

function formatExportDateStamp(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizeTimeOfDayInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const hhmm = trimmed.length >= 5 ? trimmed.slice(0, 5) : trimmed;
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm) ? hhmm : null;
}

function getConnectionStatusTone(status: CalendarConnectionSummary['status']): BadgeTone {
  switch (status) {
    case 'active':
      return 'success';
    case 'needs_reauth':
      return 'warning';
    case 'error':
      return 'danger';
    default:
      return 'neutral';
  }
}

export interface SettingsViewProps {
  readonly initialTab?: SettingsTab;
  readonly onSignOut?: () => void;
  /** Optional external redirect handler for OAuth flows (defaults to `window.location.assign`). */
  readonly navigateToExternalUrl?: (url: string) => void;
}

export function SettingsView({
  initialTab,
  onSignOut,
  navigateToExternalUrl,
}: SettingsViewProps): ReactNode {
  const mode = useThemeMode();
  const { setMode } = useThemeActions();
  const { locale, setLocale, supportedLocales, t } = useI18n();
  const { user, status, isLoading: isAuthLoading, refreshCredits, signOut } = useAuthState();
  const credits = useCredits();
  const apiClient = useApiClient();
  const { query, replace } = useRouter();
  const isCompactViewport = useIsCompactViewport();

  const copy = SETTINGS_COPY[locale];
  const queryTabParam = query.get('tab');
  const queryCalendarParam = query.get('calendar');
  const browserTimezone = useMemo(() => resolveBrowserTimezone(), []);

  const [activeTab, setActiveTab] = useState<SettingsTab>(() => {
    if (queryTabParam !== null) {
      return resolveSettingsTab(queryTabParam);
    }
    if (queryCalendarParam === 'connected' || queryCalendarParam === 'error') {
      return 'preferences';
    }
    return initialTab ?? 'account';
  });
  const [defaultAiEnabled, setDefaultAiEnabled] = useState<boolean>(() =>
    readDefaultAiPreference(),
  );
  const [aiSyncMode, setAiSyncMode] = useState<AiSyncMode>(() => readAiSyncMode());
  const [appearancePopoverOpen, setAppearancePopoverOpen] = useState(false);

  const [ledgerItems, setLedgerItems] = useState<readonly CreditLedgerEntry[]>([]);
  const [ledgerNextCursor, setLedgerNextCursor] = useState<string | null>(null);
  const [ledgerHasMore, setLedgerHasMore] = useState(false);
  const [isLoadingMoreLedger, setIsLoadingMoreLedger] = useState(false);
  const [isLoadingSummary, setIsLoadingSummary] = useState(false);
  const [isLoadingLedger, setIsLoadingLedger] = useState(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  const [isSigningOut, setIsSigningOut] = useState(false);

  // Connected calendars state
  const [calendarConnections, setCalendarConnections] = useState<
    readonly CalendarConnectionSummary[]
  >([]);
  const [googleCalendarConfigured, setGoogleCalendarConfigured] = useState<boolean | undefined>(
    undefined,
  );
  const [isLoadingConnections, setIsLoadingConnections] = useState(false);
  const [hasLoadedConnections, setHasLoadedConnections] = useState(false);
  const [isConnectingGoogle, setIsConnectingGoogle] = useState(false);
  const [syncingConnectionId, setSyncingConnectionId] = useState<string | null>(null);
  const [disconnectingConnectionId, setDisconnectingConnectionId] = useState<string | null>(null);
  const [calendarOAuthBanner, setCalendarOAuthBanner] = useState<'connected' | 'error' | null>(
    () =>
      queryCalendarParam === 'connected' || queryCalendarParam === 'error'
        ? queryCalendarParam
        : null,
  );
  const [calendarNotice, setCalendarNotice] = useState<string | null>(null);
  const [calendarError, setCalendarError] = useState<string | null>(null);

  // Notifications & Web Push state
  const [webPushSupported, setWebPushSupported] = useState<boolean>(() => isWebPushSupported());
  const [pushPermission, setPushPermission] = useState<NotificationPermissionState>(() =>
    getNotificationPermissionState(),
  );
  const [pushSubscriptions, setPushSubscriptions] = useState<readonly PushSubscriptionSummary[]>(
    [],
  );
  const [browserPushEndpoint, setBrowserPushEndpoint] = useState<string | null>(null);
  const [serverNotifPrefs, setServerNotifPrefs] = useState<NotificationPreferences | null>(null);
  const [quietHoursStart, setQuietHoursStart] = useState('');
  const [quietHoursEnd, setQuietHoursEnd] = useState('');
  const [morningDigestEmailEnabled, setMorningDigestEmailEnabled] = useState(false);
  const [notifTimezone, setNotifTimezone] = useState<string>(() => resolveBrowserTimezone());
  const [isUpdatingPush, setIsUpdatingPush] = useState(false);
  const [pushNotice, setPushNotice] = useState<string | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);
  const [isSavingNotifPrefs, setIsSavingNotifPrefs] = useState(false);
  const [notifPrefsNotice, setNotifPrefsNotice] = useState<string | null>(null);
  const [notifPrefsError, setNotifPrefsError] = useState<string | null>(null);
  const [morningDigestNotice, setMorningDigestNotice] = useState<string | null>(null);
  const [morningDigestError, setMorningDigestError] = useState<string | null>(null);

  // Account export & cascade deletion state
  const [isExportingData, setIsExportingData] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const morningDigestSeqRef = useRef(0);
  const ensuredSummaryRef = useRef(false);
  const ledgerTableRef = useRef<HTMLTableElement | null>(null);
  const tRef = useRef(t);
  tRef.current = t;
  const tabIdPrefix = useId();
  const weightsHeadingId = useId();
  const ledgerHeadingId = useId();
  const notifFormHeadingId = useId();
  const quietStartId = useId();
  const quietStartLabelId = useId();
  const quietEndId = useId();
  const quietEndLabelId = useId();

  useEffect(() => {
    if (queryTabParam !== null) {
      setActiveTab(resolveSettingsTab(queryTabParam));
    } else if (queryCalendarParam === 'connected' || queryCalendarParam === 'error') {
      setActiveTab('preferences');
    }
  }, [queryCalendarParam, queryTabParam]);

  useEffect(() => {
    if (queryCalendarParam === 'connected' || queryCalendarParam === 'error') {
      setCalendarOAuthBanner(queryCalendarParam);
    }
  }, [queryCalendarParam]);

  useEffect(() => {
    if (activeTab === 'credits' && ledgerItems.length > 0) {
      applyStackedTableAriaRoles(ledgerTableRef.current);
    }
  }, [activeTab, ledgerItems]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleStorage = (event: StorageEvent) => {
      if (event.key === DEFAULT_AI_STORAGE_KEY) {
        setDefaultAiEnabled(event.newValue !== 'false');
      } else if (event.key === AI_SYNC_MODE_STORAGE_KEY) {
        setAiSyncMode(event.newValue === 'review' ? 'review' : 'auto');
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const handleDefaultAiChange = useCallback((checked: boolean) => {
    setDefaultAiEnabled(checked);
    writeDefaultAiPreference(checked);
  }, []);

  const handleAiSyncModeChange = useCallback((nextMode: AiSyncMode) => {
    setAiSyncMode(nextMode);
    writeAiSyncMode(nextMode);
  }, []);

  const fetchLedger = useCallback(async (): Promise<void> => {
    setIsLoadingLedger(true);
    setLedgerError(null);
    try {
      const response = await apiClient.credits.getLedger({ limit: DEFAULT_LEDGER_LIMIT });
      if (!mountedRef.current) {
        return;
      }
      setLedgerItems(response.items);
      const nextCursor = response.nextCursor ?? null;
      setLedgerNextCursor(nextCursor);
      setLedgerHasMore(Boolean(response.hasMore && nextCursor));
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setLedgerError(mapApiErrorMessage(error, tRef.current));
    } finally {
      if (mountedRef.current) {
        setIsLoadingLedger(false);
      }
    }
  }, [apiClient]);

  const handleLoadMoreLedger = useCallback(async (): Promise<void> => {
    if (isLoadingMoreLedger || isLoadingLedger || !ledgerHasMore || !ledgerNextCursor) {
      return;
    }
    setIsLoadingMoreLedger(true);
    setLedgerError(null);
    try {
      const response = await apiClient.credits.getLedger({
        limit: DEFAULT_LEDGER_LIMIT,
        cursor: ledgerNextCursor,
      });
      if (!mountedRef.current) {
        return;
      }
      setLedgerItems((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const appended = response.items.filter((item) => !seen.has(item.id));
        return appended.length > 0 ? [...prev, ...appended] : prev;
      });
      const nextCursor = response.nextCursor ?? null;
      setLedgerNextCursor(nextCursor);
      setLedgerHasMore(Boolean(response.hasMore && nextCursor));
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setLedgerError(mapApiErrorMessage(error, tRef.current));
    } finally {
      if (mountedRef.current) {
        setIsLoadingMoreLedger(false);
      }
    }
  }, [apiClient, isLoadingLedger, isLoadingMoreLedger, ledgerHasMore, ledgerNextCursor]);

  const fetchSummary = useCallback(async (): Promise<void> => {
    setIsLoadingSummary(true);
    setSummaryError(null);
    try {
      await refreshCredits();
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setSummaryError(mapApiErrorMessage(error, tRef.current));
    } finally {
      if (mountedRef.current) {
        setIsLoadingSummary(false);
      }
    }
  }, [refreshCredits]);

  const fetchCalendarConnections = useCallback(async (): Promise<void> => {
    setIsLoadingConnections(true);
    try {
      const response = await apiClient.calendar.listConnections();
      if (!mountedRef.current) {
        return;
      }
      setCalendarConnections(response.connections);
      setGoogleCalendarConfigured(response.googleConfigured);
    } catch {
      // Keep calm empty state when endpoint is unreachable or unavailable.
    } finally {
      if (mountedRef.current) {
        setIsLoadingConnections(false);
        setHasLoadedConnections(true);
      }
    }
  }, [apiClient]);

  const fetchNotificationSettings = useCallback(async (): Promise<void> => {
    setWebPushSupported(isWebPushSupported());
    setPushPermission(getNotificationPermissionState());

    const [prefsResult, subsResult, browserSubResult] = await Promise.allSettled([
      apiClient.notifications.getPreferences(),
      apiClient.notifications.listPushSubscriptions(),
      getBrowserPushSubscription(),
    ]);

    if (!mountedRef.current) {
      return;
    }

    if (prefsResult.status === 'fulfilled') {
      const prefs = prefsResult.value;
      setServerNotifPrefs(prefs);
      setQuietHoursStart(prefs.quietHoursStart ?? '');
      setQuietHoursEnd(prefs.quietHoursEnd ?? '');
      setMorningDigestEmailEnabled(prefs.morningDigestEmailEnabled);
      setNotifTimezone(prefs.timezone || browserTimezone);
    }

    if (subsResult.status === 'fulfilled') {
      setPushSubscriptions(subsResult.value.subscriptions);
    }

    if (browserSubResult.status === 'fulfilled') {
      setBrowserPushEndpoint(browserSubResult.value?.endpoint ?? null);
    }
  }, [apiClient, browserTimezone]);

  useEffect(() => {
    if (status === 'unauthenticated') {
      ensuredSummaryRef.current = false;
      setIsLoadingLedger(false);
      setIsLoadingMoreLedger(false);
      setLedgerItems([]);
      setLedgerNextCursor(null);
      setLedgerHasMore(false);
      setSummaryError(null);
      setLedgerError(null);
      setCalendarConnections([]);
      setGoogleCalendarConfigured(undefined);
      setHasLoadedConnections(false);
      setPushSubscriptions([]);
      setServerNotifPrefs(null);
      setBrowserPushEndpoint(null);
      setMorningDigestNotice(null);
      setMorningDigestError(null);
      return;
    }
    if (status === 'authenticated') {
      void fetchLedger();
    }
  }, [status, fetchLedger]);

  useEffect(() => {
    if (status !== 'authenticated' || activeTab !== 'preferences') {
      return;
    }
    void fetchCalendarConnections();
    void fetchNotificationSettings();
  }, [activeTab, fetchCalendarConnections, fetchNotificationSettings, status]);

  const navigateExternal = useCallback(
    (url: string) => {
      if (navigateToExternalUrl !== undefined) {
        navigateToExternalUrl(url);
      } else if (typeof window !== 'undefined') {
        window.location.assign(url);
      }
    },
    [navigateToExternalUrl],
  );

  const handleConnectGoogleCalendar = useCallback(async () => {
    if (isConnectingGoogle) {
      return;
    }
    setIsConnectingGoogle(true);
    setCalendarError(null);
    setCalendarNotice(null);
    try {
      const res = await apiClient.calendar.startGoogleConnect({
        returnUrl: '/settings?tab=preferences',
      });
      if (!mountedRef.current) {
        return;
      }
      navigateExternal(res.url);
    } catch (error) {
      if (mountedRef.current) {
        setCalendarError(mapApiErrorMessage(error, tRef.current));
      }
    } finally {
      if (mountedRef.current) {
        setIsConnectingGoogle(false);
      }
    }
  }, [apiClient, isConnectingGoogle, navigateExternal]);

  const handleSyncConnection = useCallback(
    async (connectionId: string) => {
      if (syncingConnectionId !== null || disconnectingConnectionId !== null) {
        return;
      }
      setSyncingConnectionId(connectionId);
      setCalendarError(null);
      setCalendarNotice(null);
      try {
        const result = await apiClient.calendar.syncConnection(connectionId);
        if (!mountedRef.current) {
          return;
        }
        setCalendarConnections((prev) =>
          prev.map((conn) =>
            conn.id === connectionId
              ? {
                  ...conn,
                  status: result.status,
                  lastSyncedAt: result.lastSyncedAt ?? conn.lastSyncedAt,
                }
              : conn,
          ),
        );
        setCalendarNotice(copy.calendarsSyncedNotice);
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
          window.dispatchEvent(
            new CustomEvent(LIVE_HINT_EVENT_NAME, {
              detail: { type: 'SYNC_HINT', entityType: 'calendar_event' },
            }),
          );
        }
      } catch (error) {
        if (mountedRef.current) {
          setCalendarError(mapApiErrorMessage(error, tRef.current));
        }
      } finally {
        if (mountedRef.current) {
          setSyncingConnectionId(null);
        }
      }
    },
    [apiClient, copy.calendarsSyncedNotice, disconnectingConnectionId, syncingConnectionId],
  );

  const handleDisconnectConnection = useCallback(
    async (connectionId: string) => {
      if (disconnectingConnectionId !== null || syncingConnectionId !== null) {
        return;
      }
      setDisconnectingConnectionId(connectionId);
      setCalendarError(null);
      setCalendarNotice(null);
      try {
        await apiClient.calendar.disconnectConnection(connectionId);
        if (!mountedRef.current) {
          return;
        }
        setCalendarConnections((prev) => prev.filter((conn) => conn.id !== connectionId));
        setCalendarNotice(copy.calendarsDisconnectedNotice);
      } catch (error) {
        if (mountedRef.current) {
          setCalendarError(mapApiErrorMessage(error, tRef.current));
        }
      } finally {
        if (mountedRef.current) {
          setDisconnectingConnectionId(null);
        }
      }
    },
    [apiClient, copy.calendarsDisconnectedNotice, disconnectingConnectionId, syncingConnectionId],
  );

  const handleEnableWebPush = useCallback(async () => {
    if (isUpdatingPush) {
      return;
    }
    setIsUpdatingPush(true);
    setPushError(null);
    setPushNotice(null);
    try {
      const result = await subscribeBrowserWebPush(apiClient);
      if (!mountedRef.current) {
        return;
      }
      setWebPushSupported(isWebPushSupported());
      setPushPermission(getNotificationPermissionState());

      if (result.status === 'subscribed') {
        const alreadyExists = pushSubscriptions.some((item) => item.id === result.subscription.id);
        setBrowserPushEndpoint(result.subscription.endpoint);
        setPushSubscriptions((prev) => {
          const filtered = prev.filter((item) => item.id !== result.subscription.id);
          return [...filtered, result.subscription];
        });
        setServerNotifPrefs((prev) =>
          prev
            ? {
                ...prev,
                activePushSubscriptions: alreadyExists
                  ? Math.max(1, prev.activePushSubscriptions)
                  : prev.activePushSubscriptions + 1,
              }
            : prev,
        );
        setPushNotice(copy.pushEnabledNotice);
      } else if (result.status === 'unconfigured') {
        setPushNotice(copy.pushUnconfiguredNotice);
      } else if (result.status === 'permission_denied') {
        setPushPermission('denied');
        setPushError(copy.pushRowDenied);
      } else if (result.status === 'permission_dismissed') {
        setPushNotice(copy.pushDismissedNotice);
      } else {
        setWebPushSupported(false);
        setPushNotice(copy.pushRowUnsupported);
      }
    } catch (error) {
      if (mountedRef.current) {
        setPushError(mapApiErrorMessage(error, tRef.current));
      }
    } finally {
      if (mountedRef.current) {
        setIsUpdatingPush(false);
      }
    }
  }, [
    apiClient,
    copy.pushDismissedNotice,
    copy.pushEnabledNotice,
    copy.pushRowDenied,
    copy.pushRowUnsupported,
    copy.pushUnconfiguredNotice,
    isUpdatingPush,
    pushSubscriptions,
  ]);

  const handleDisableWebPush = useCallback(async () => {
    if (isUpdatingPush) {
      return;
    }
    setIsUpdatingPush(true);
    setPushError(null);
    setPushNotice(null);
    try {
      const matched =
        browserPushEndpoint !== null
          ? pushSubscriptions.find((item) => item.endpoint === browserPushEndpoint)
          : pushSubscriptions[0];
      const result = await unsubscribeBrowserWebPush(apiClient, matched?.id);
      if (!mountedRef.current) {
        return;
      }
      const deletedSet = new Set(result.deletedSubscriptionIds);
      setBrowserPushEndpoint(null);
      setPushSubscriptions((prev) => prev.filter((item) => !deletedSet.has(item.id)));
      setServerNotifPrefs((prev) =>
        prev
          ? {
              ...prev,
              activePushSubscriptions: Math.max(
                0,
                prev.activePushSubscriptions - result.deletedSubscriptionIds.length,
              ),
            }
          : prev,
      );
      setPushNotice(copy.pushDisabledNotice);
    } catch (error) {
      if (mountedRef.current) {
        setPushError(mapApiErrorMessage(error, tRef.current));
      }
    } finally {
      if (mountedRef.current) {
        setIsUpdatingPush(false);
      }
    }
  }, [apiClient, browserPushEndpoint, copy.pushDisabledNotice, isUpdatingPush, pushSubscriptions]);

  const handleToggleMorningDigest = useCallback(
    async (checked: boolean) => {
      const rollbackValue =
        serverNotifPrefs?.morningDigestEmailEnabled ?? morningDigestEmailEnabled;
      const requestSeq = morningDigestSeqRef.current + 1;
      morningDigestSeqRef.current = requestSeq;

      setMorningDigestEmailEnabled(checked);
      setMorningDigestError(null);
      setMorningDigestNotice(null);

      try {
        const updated = await apiClient.notifications.updatePreferences({
          morningDigestEmailEnabled: checked,
        });
        if (!mountedRef.current || morningDigestSeqRef.current !== requestSeq) {
          return;
        }
        setServerNotifPrefs(updated);
        setMorningDigestEmailEnabled(updated.morningDigestEmailEnabled);
        setMorningDigestNotice(
          updated.morningDigestEmailEnabled
            ? copy.morningDigestSavedOn
            : copy.morningDigestSavedOff,
        );
      } catch (error) {
        if (!mountedRef.current || morningDigestSeqRef.current !== requestSeq) {
          return;
        }
        setMorningDigestEmailEnabled(rollbackValue);
        setMorningDigestError(mapApiErrorMessage(error, tRef.current));
      }
    },
    [
      apiClient,
      copy.morningDigestSavedOff,
      copy.morningDigestSavedOn,
      morningDigestEmailEnabled,
      serverNotifPrefs,
    ],
  );

  const handleSaveNotificationPreferences = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (isSavingNotifPrefs) {
        return;
      }
      setNotifPrefsError(null);
      setNotifPrefsNotice(null);

      const startTrimmed = quietHoursStart.trim();
      const endTrimmed = quietHoursEnd.trim();
      if (startTrimmed.length > 0 !== endTrimmed.length > 0) {
        setNotifPrefsError(copy.quietHoursIncompleteError);
        return;
      }

      const normalizedStart = normalizeTimeOfDayInput(startTrimmed);
      const normalizedEnd = normalizeTimeOfDayInput(endTrimmed);
      if (
        (startTrimmed.length > 0 && normalizedStart === null) ||
        (endTrimmed.length > 0 && normalizedEnd === null)
      ) {
        setNotifPrefsError(copy.quietHoursIncompleteError);
        return;
      }

      setIsSavingNotifPrefs(true);
      try {
        const updated = await apiClient.notifications.updatePreferences({
          quietHoursStart: normalizedStart,
          quietHoursEnd: normalizedEnd,
          morningDigestEmailEnabled,
          timezone: notifTimezone || browserTimezone,
        });
        if (!mountedRef.current) {
          return;
        }
        setServerNotifPrefs(updated);
        setQuietHoursStart(updated.quietHoursStart ?? '');
        setQuietHoursEnd(updated.quietHoursEnd ?? '');
        setMorningDigestEmailEnabled(updated.morningDigestEmailEnabled);
        setNotifTimezone(updated.timezone || browserTimezone);
        setNotifPrefsNotice(copy.notificationPrefsSavedNotice);
      } catch (error) {
        if (mountedRef.current) {
          setNotifPrefsError(mapApiErrorMessage(error, tRef.current));
        }
      } finally {
        if (mountedRef.current) {
          setIsSavingNotifPrefs(false);
        }
      }
    },
    [
      apiClient,
      browserTimezone,
      copy.notificationPrefsSavedNotice,
      copy.quietHoursIncompleteError,
      isSavingNotifPrefs,
      morningDigestEmailEnabled,
      notifTimezone,
      quietHoursEnd,
      quietHoursStart,
    ],
  );

  const handleExportAccountData = useCallback(async () => {
    if (isExportingData) {
      return;
    }
    setIsExportingData(true);
    setExportError(null);
    setExportNotice(null);
    try {
      const bundle = await apiClient.account.exportData();
      if (!mountedRef.current) {
        return;
      }
      const serialized = JSON.stringify(bundle, null, 2);
      const blob = new Blob([serialized], { type: 'application/json' });
      const objectUrl = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = `cedar-export-${formatExportDateStamp(new Date())}.json`;
        anchor.rel = 'noopener';
        anchor.style.display = 'none';
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
      } finally {
        window.setTimeout(() => {
          URL.revokeObjectURL(objectUrl);
        }, 5_000);
      }
      setExportNotice(copy.exportDataSuccess);
    } catch (error) {
      if (mountedRef.current) {
        setExportError(mapApiErrorMessage(error, tRef.current));
      }
    } finally {
      if (mountedRef.current) {
        setIsExportingData(false);
      }
    }
  }, [apiClient, copy.exportDataSuccess, isExportingData]);

  const handleDeleteModalOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (isDeletingAccount) {
        return;
      }
      setDeleteModalOpen(nextOpen);
      if (!nextOpen) {
        setDeleteConfirmed(false);
        setDeleteError(null);
      }
    },
    [isDeletingAccount],
  );

  const handleConfirmDeleteAccount = useCallback(async () => {
    if (!deleteConfirmed || isDeletingAccount) {
      return;
    }
    setIsDeletingAccount(true);
    setDeleteError(null);
    try {
      await apiClient.account.deleteAccount({ confirm: true });
      await signOut();
      if (mountedRef.current) {
        setDeleteModalOpen(false);
        setDeleteConfirmed(false);
      }
      replace('/login');
      onSignOut?.();
    } catch (error) {
      if (mountedRef.current) {
        setDeleteError(mapApiErrorMessage(error, tRef.current));
      }
    } finally {
      if (mountedRef.current) {
        setIsDeletingAccount(false);
      }
    }
  }, [apiClient, deleteConfirmed, isDeletingAccount, onSignOut, replace, signOut]);

  useEffect(() => {
    if (status !== 'authenticated') {
      return;
    }
    if (credits !== null) {
      ensuredSummaryRef.current = true;
      setSummaryError(null);
      return;
    }
    if (!ensuredSummaryRef.current) {
      ensuredSummaryRef.current = true;
      void fetchSummary();
    }
  }, [status, credits, fetchSummary]);

  const handleRefreshUsage = useCallback(() => {
    if (isLoadingSummary || isLoadingLedger || isLoadingMoreLedger) {
      return;
    }
    void Promise.all([fetchSummary(), fetchLedger()]);
  }, [fetchLedger, fetchSummary, isLoadingLedger, isLoadingMoreLedger, isLoadingSummary]);

  const handleSignOut = useCallback(async () => {
    if (isSigningOut) {
      return;
    }
    setIsSigningOut(true);
    try {
      await signOut();
      if (onSignOut) {
        onSignOut();
      } else {
        replace('/login');
      }
    } finally {
      if (mountedRef.current) {
        setIsSigningOut(false);
      }
    }
  }, [isSigningOut, onSignOut, replace, signOut]);

  const sectionTabs = useMemo<readonly SegmentedTabOption<SettingsTab>[]>(
    () => [
      {
        value: 'account',
        label: t('settings.account'),
        icon: <User size={16} strokeWidth={1.5} />,
        panelId: activeTab === 'account' ? `${tabIdPrefix}-panel-account` : undefined,
      },
      {
        value: 'credits',
        label: t('settings.usageAndCredits'),
        icon: <Gauge size={16} strokeWidth={1.5} />,
        panelId: activeTab === 'credits' ? `${tabIdPrefix}-panel-credits` : undefined,
      },
      {
        value: 'preferences',
        label: copy.preferencesTab,
        icon: <SlidersHorizontal size={16} strokeWidth={1.5} />,
        panelId: activeTab === 'preferences' ? `${tabIdPrefix}-panel-preferences` : undefined,
      },
    ],
    [activeTab, t, copy.preferencesTab, tabIdPrefix],
  );

  const themeOptions = useMemo<readonly SegmentedTabOption<ThemeMode>[]>(
    () => [
      {
        value: 'light',
        label: t('settings.themeLight'),
        icon: <Sun size={16} strokeWidth={1.5} />,
      },
      {
        value: 'dark',
        label: t('settings.themeDarkOled'),
        icon: <Moon size={16} strokeWidth={1.5} />,
      },
      {
        value: 'system',
        label: t('settings.themeSystem'),
        icon: <Monitor size={16} strokeWidth={1.5} />,
      },
    ],
    [t],
  );

  const localeOptions = useMemo<readonly SegmentedTabOption<SupportedLocale>[]>(
    () =>
      supportedLocales.map((code) => ({
        value: code,
        label: LOCALE_LABELS[code],
      })),
    [supportedLocales],
  );

  const aiSyncModeOptions = useMemo<readonly SegmentedTabOption<AiSyncMode>[]>(
    () => [
      { value: 'auto', label: copy.aiSyncAuto },
      { value: 'review', label: copy.aiSyncReview },
    ],
    [copy.aiSyncAuto, copy.aiSyncReview],
  );

  const creditMeterLabels = useMemo<Partial<CreditMeterLabels>>(
    () => ({
      title: t('credits.sectionTitle'),
      creditsProgressLabel: copy.creditsProgressLabel,
      storageProgressLabel: copy.storageProgressLabel,
      planBetaFree: t('credits.planBetaFree'),
      planPro: t('credits.planPro'),
      monthlyLabel: copy.monthlyCreditsLabel,
      topupLabel: copy.topupLabel,
      storageLabel: copy.storageLabel,
      lowNotice: copy.lowCreditsNotice,
      depletedNotice: copy.depletedCreditsNotice,
    }),
    [t, copy],
  );

  const weightRows = useMemo<readonly ParsedWeightRow[]>(
    () =>
      WEIGHT_KEYS.map((key) => {
        const parsed = splitWeightCopy(t(key));
        return { key, action: parsed.action, cost: parsed.cost };
      }),
    [t],
  );

  const isRefreshing = isLoadingSummary || isLoadingLedger;
  const showMeterSkeleton = (isAuthLoading || isLoadingSummary) && credits === null;
  const resetDateLabel = credits
    ? formatResetDate(credits.resetAt, locale, copy.resetsOn)
    : undefined;

  const hasUnsavedNotifChanges = useMemo(() => {
    const normalizedCurrentStart = quietHoursStart.trim() || null;
    const normalizedCurrentEnd = quietHoursEnd.trim() || null;
    const effectiveTimezone = notifTimezone || browserTimezone;
    if (serverNotifPrefs === null) {
      return normalizedCurrentStart !== null || normalizedCurrentEnd !== null;
    }
    return (
      normalizedCurrentStart !== (serverNotifPrefs.quietHoursStart ?? null) ||
      normalizedCurrentEnd !== (serverNotifPrefs.quietHoursEnd ?? null) ||
      effectiveTimezone !== (serverNotifPrefs.timezone || browserTimezone)
    );
  }, [browserTimezone, notifTimezone, quietHoursEnd, quietHoursStart, serverNotifPrefs]);

  const visibleCalendarConnections = useMemo(
    () => calendarConnections.filter((conn) => conn.status !== 'disconnected'),
    [calendarConnections],
  );
  const activePushCount = Math.max(
    pushSubscriptions.length,
    serverNotifPrefs?.activePushSubscriptions ?? 0,
  );
  const hasActivePush = browserPushEndpoint !== null || activePushCount > 0;
  const activePushCountLabel =
    activePushCount === 1
      ? copy.pushActiveSingle
      : copy.pushActivePlural.replace('{count}', String(activePushCount));
  const isAuthenticated = status === 'authenticated';

  return (
    <div className="cedar-settings cedar-flow-in">
      <div className="cedar-settings__shell">
        {/* ── Left column: Heading + Vertical SegmentedTabs ─────── */}
        <aside className="cedar-settings__sidebar" aria-label={copy.navLabel}>
          <header className="cedar-settings__header">
            <h1 className="cedar-settings__title">{t('settings.title')}</h1>
          </header>

          <SegmentedTabs
            aria-label={copy.navLabel}
            orientation={isCompactViewport ? 'horizontal' : 'vertical'}
            options={sectionTabs}
            value={activeTab}
            onValueChange={setActiveTab}
            idPrefix={tabIdPrefix}
            layoutId="cedar-settings-nav-pill"
            className="cedar-settings__tabs"
          />
        </aside>

        {/* ── Right column: Active settings panel ──────────────── */}
        <div className="cedar-settings__content">
          {activeTab === 'account' ? (
            <section
              role="tabpanel"
              id={`${tabIdPrefix}-panel-account`}
              aria-labelledby={`${tabIdPrefix}-tab-account`}
              className="cedar-settings__panel cedar-flow-in"
            >
              <div className="cedar-settings__panel-header">
                <h2 className="cedar-settings__panel-title">{t('settings.account')}</h2>
              </div>

              {user !== null ? (
                <div
                  className="cedar-settings__account-hero cedar-settings__account-hero--spotlight cedar-ambient-card"
                  onPointerMove={trackSpotlight}
                  onPointerLeave={resetSpotlight}
                >
                  <div className="cedar-settings__account-top">
                    <span className="cedar-settings__account-avatar" aria-hidden="true">
                      {getAccountInitial(user.name, user.email)}
                    </span>

                    <Badge
                      size="sm"
                      tone={user.emailVerified ? 'success' : 'neutral'}
                      icon={
                        user.emailVerified ? (
                          <CheckCircle2 size={14} strokeWidth={1.5} />
                        ) : undefined
                      }
                    >
                      {user.emailVerified ? copy.verifiedBadge : copy.unverifiedBadge}
                    </Badge>
                  </div>

                  <div className="cedar-settings__account-body">
                    <p
                      className="cedar-settings__account-eyebrow cedar-flow-in"
                      style={{ '--stagger-index': 2 } as CSSProperties}
                    >
                      {copy.emailLabel}
                    </p>
                    <p
                      className="cedar-settings__account-email cedar-flow-in"
                      style={{ '--stagger-index': 3 } as CSSProperties}
                    >
                      {user.email}
                    </p>
                    <p
                      className="cedar-settings__account-name cedar-flow-in"
                      style={{ '--stagger-index': 5 } as CSSProperties}
                    >
                      {user.name || user.email}
                    </p>
                  </div>

                  <div className="cedar-settings__account-actions">
                    <Button
                      type="button"
                      variant="secondary"
                      size="md"
                      pill
                      leftIcon={<LogOut size={16} strokeWidth={1.5} />}
                      loading={isSigningOut}
                      loadingLabel={t('common.loading')}
                      onClick={() => void handleSignOut()}
                    >
                      {t('auth.signOut')}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="cedar-settings__account-hero cedar-ambient-card">
                  <div className="cedar-settings__account-body">
                    <p className="cedar-settings__account-name">{copy.notSignedInTitle}</p>
                    <p className="cedar-settings__control-desc">{copy.notSignedIn}</p>
                  </div>

                  <div className="cedar-settings__account-actions">
                    <Link to="/login" className="cedar-settings__signin-link cedar-pressable">
                      {t('auth.signIn')}
                    </Link>
                  </div>
                </div>
              )}

              {user !== null ? (
                <div
                  className="cedar-settings__surface-card cedar-settings__privacy-card"
                  data-testid="settings-account-privacy-card"
                >
                  <div className="cedar-settings__control-copy">
                    <h3 className="cedar-settings__card-title">{copy.dataPrivacyTitle}</h3>
                    <p className="cedar-settings__control-desc">{copy.dataPrivacyDescription}</p>
                  </div>

                  {exportNotice !== null ? (
                    <output className="cedar-settings__status-banner cedar-settings__status-banner--success">
                      <CheckCircle2 size={15} strokeWidth={1.5} aria-hidden="true" />
                      <span>{exportNotice}</span>
                    </output>
                  ) : null}

                  {exportError !== null ? (
                    <div role="alert" className="cedar-settings__error-box">
                      <span className="cedar-settings__error-copy">
                        <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                        <span>{exportError}</span>
                      </span>
                    </div>
                  ) : null}

                  <div className="cedar-settings__privacy-actions">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      pill
                      leftIcon={<Download size={15} strokeWidth={1.5} />}
                      loading={isExportingData}
                      loadingLabel={t('common.loading')}
                      onClick={() => void handleExportAccountData()}
                    >
                      {copy.exportDataButton}
                    </Button>

                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      pill
                      leftIcon={<Trash2 size={15} strokeWidth={1.5} />}
                      onClick={() => handleDeleteModalOpenChange(true)}
                    >
                      {copy.deleteAccountButton}
                    </Button>
                  </div>

                  <ModalDialog
                    open={deleteModalOpen}
                    onOpenChange={handleDeleteModalOpenChange}
                    title={copy.deleteAccountModalTitle}
                    description={copy.deleteAccountModalDescription}
                    size="sm"
                    closeLabel={t('common.close')}
                    dismissible={!isDeletingAccount}
                    footer={
                      <>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          pill
                          autoFocus
                          disabled={isDeletingAccount}
                          onClick={() => handleDeleteModalOpenChange(false)}
                        >
                          {t('common.cancel')}
                        </Button>
                        <Button
                          type="button"
                          variant="danger"
                          size="sm"
                          pill
                          disabled={!deleteConfirmed || isDeletingAccount}
                          loading={isDeletingAccount}
                          loadingLabel={t('common.loading')}
                          onClick={() => void handleConfirmDeleteAccount()}
                        >
                          {copy.deleteAccountConfirmButton}
                        </Button>
                      </>
                    }
                  >
                    <div className="cedar-settings__delete-modal-body">
                      <Checkbox
                        checked={deleteConfirmed}
                        onCheckedChange={setDeleteConfirmed}
                        disabled={isDeletingAccount}
                        label={copy.deleteAccountCheckboxLabel}
                      />

                      {deleteError !== null ? (
                        <div role="alert" className="cedar-settings__error-box">
                          <span className="cedar-settings__error-copy">
                            <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                            <span>{deleteError}</span>
                          </span>
                        </div>
                      ) : null}
                    </div>
                  </ModalDialog>
                </div>
              ) : null}
            </section>
          ) : null}

          {activeTab === 'credits' ? (
            <section
              role="tabpanel"
              id={`${tabIdPrefix}-panel-credits`}
              aria-labelledby={`${tabIdPrefix}-tab-credits`}
              className="cedar-settings__panel cedar-flow-in"
            >
              <div className="cedar-settings__panel-header">
                <h2 className="cedar-settings__panel-title">{t('settings.usageAndCredits')}</h2>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  pill
                  leftIcon={<RefreshCw size={14} strokeWidth={1.5} />}
                  loading={isRefreshing}
                  loadingLabel={t('common.loading')}
                  disabled={status === 'unauthenticated'}
                  onClick={handleRefreshUsage}
                >
                  {copy.refresh}
                </Button>
              </div>

              <div className="cedar-settings__surface-card">
                {showMeterSkeleton ? (
                  <div className="cedar-settings__credits-skeleton" aria-busy="true">
                    <div className="cedar-settings__skeleton-row">
                      <Skeleton variant="text" width="9rem" height="1rem" />
                      <Skeleton variant="rect" width="5rem" height="1.5rem" />
                    </div>
                    <Skeleton variant="rect" height="0.375rem" />
                    <div className="cedar-settings__skeleton-row">
                      <Skeleton variant="text" width="7rem" height="0.875rem" />
                      <Skeleton variant="text" width="6rem" height="0.875rem" />
                    </div>
                    <Skeleton variant="rect" height="0.375rem" />
                  </div>
                ) : summaryError !== null && credits === null ? (
                  <div role="alert" className="cedar-settings__error-box">
                    <span className="cedar-settings__error-copy">
                      <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                      <span>{summaryError}</span>
                    </span>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      pill
                      onClick={() => void fetchSummary()}
                    >
                      {t('common.retry')}
                    </Button>
                  </div>
                ) : credits !== null ? (
                  <CreditMeter
                    variant="detailed"
                    remaining={credits.totalRemaining}
                    monthlyAllowance={credits.monthlyAllowance}
                    topupBalance={credits.topupBalance}
                    planCode={credits.planCode}
                    storageBytesUsed={credits.storageBytesUsed}
                    maxStorageBytes={credits.storageLimitBytes}
                    showStorage
                    resetDateLabel={resetDateLabel}
                    locale={locale}
                    labels={creditMeterLabels}
                  />
                ) : (
                  <div className="cedar-settings__empty">
                    <p>{copy.notSignedIn}</p>
                  </div>
                )}
              </div>

              {/* Credit weights card */}
              <div className="cedar-settings__surface-card">
                <h3 id={weightsHeadingId} className="cedar-settings__card-title">
                  {t('credits.weightsTitle')}
                </h3>

                <section
                  aria-labelledby={weightsHeadingId}
                  className="cedar-settings__table-region"
                >
                  <table className="cedar-settings__table">
                    <caption>{t('credits.weightsTitle')}</caption>
                    <thead>
                      <tr>
                        <th scope="col">{copy.colAction}</th>
                        <th scope="col" className="cedar-settings__cell-end">
                          {copy.colCost}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {weightRows.map((row) => (
                        <tr key={row.key}>
                          <th scope="row">{row.action}</th>
                          <td className="cedar-settings__cell-end">
                            <span className="cedar-settings__mono-value cedar-tabular">
                              {row.cost}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              </div>

              {/* Credit ledger card */}
              <div className="cedar-settings__surface-card">
                <h3 id={ledgerHeadingId} className="cedar-settings__card-title">
                  {t('credits.ledgerTitle')}
                </h3>

                {isLoadingLedger && ledgerItems.length === 0 ? (
                  <div className="cedar-settings__ledger-skeleton" aria-busy="true">
                    <Skeleton variant="text" lines={3} />
                  </div>
                ) : ledgerError !== null && ledgerItems.length === 0 ? (
                  <div role="alert" className="cedar-settings__error-box">
                    <span className="cedar-settings__error-copy">
                      <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                      <span>{ledgerError}</span>
                    </span>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      pill
                      onClick={() => void fetchLedger()}
                    >
                      {t('common.retry')}
                    </Button>
                  </div>
                ) : ledgerItems.length === 0 ? (
                  <div className="cedar-settings__empty">
                    <p>{t('credits.ledgerEmpty')}</p>
                  </div>
                ) : (
                  <>
                    <section
                      aria-labelledby={ledgerHeadingId}
                      className="cedar-settings__table-region"
                    >
                      <table
                        ref={ledgerTableRef}
                        className="cedar-settings__table cedar-settings__table--ledger"
                      >
                        <caption>{t('credits.ledgerTitle')}</caption>
                        <thead>
                          <tr>
                            <th scope="col">{copy.colAction}</th>
                            <th scope="col">{copy.colDate}</th>
                            <th scope="col">{copy.colStatus}</th>
                            <th scope="col" className="cedar-settings__cell-end">
                              {copy.colCredits}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {ledgerItems.map((entry) => {
                            const sign =
                              entry.creditsDelta > 0
                                ? 'positive'
                                : entry.creditsDelta < 0
                                  ? 'negative'
                                  : 'zero';
                            const actionLabel = copy.actionLabels[entry.actionType];
                            const statusLabel = copy.statusLabels[entry.status];
                            const relativeDate = formatRelativeDate(entry.createdAt, locale);
                            const fullDate = formatShortDateTime(entry.createdAt, locale);

                            return (
                              <tr key={entry.id}>
                                <th scope="row">{actionLabel}</th>
                                <td className="cedar-settings__ledger-date-cell">
                                  <time
                                    dateTime={entry.createdAt}
                                    title={fullDate}
                                    className="cedar-settings__date"
                                  >
                                    {relativeDate || fullDate}
                                  </time>
                                </td>
                                <td className="cedar-settings__ledger-status-cell">
                                  <Badge size="sm" tone={getLedgerStatusTone(entry.status)}>
                                    {statusLabel}
                                  </Badge>
                                </td>
                                <td className="cedar-settings__cell-end cedar-settings__ledger-delta-cell">
                                  <span
                                    className="cedar-settings__delta cedar-tabular"
                                    data-sign={sign}
                                  >
                                    {formatSignedDelta(entry.creditsDelta, locale)}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </section>

                    {ledgerError !== null ? (
                      <div role="alert" className="cedar-settings__error-box">
                        <span className="cedar-settings__error-copy">
                          <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                          <span>{ledgerError}</span>
                        </span>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          pill
                          onClick={() => void handleLoadMoreLedger()}
                        >
                          {t('common.retry')}
                        </Button>
                      </div>
                    ) : null}

                    {ledgerHasMore ? (
                      <div className="cedar-settings__ledger-footer">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          pill
                          loading={isLoadingMoreLedger}
                          loadingLabel={t('common.loading')}
                          onClick={() => void handleLoadMoreLedger()}
                        >
                          {copy.loadMoreLedger}
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            </section>
          ) : null}

          {activeTab === 'preferences' ? (
            <section
              role="tabpanel"
              id={`${tabIdPrefix}-panel-preferences`}
              aria-labelledby={`${tabIdPrefix}-tab-preferences`}
              className="cedar-settings__panel cedar-flow-in"
            >
              <div className="cedar-settings__panel-header">
                <h2 className="cedar-settings__panel-title">{copy.preferencesTitle}</h2>
              </div>

              {/* Card 1: Plan with AI by default & AI Sync Mode */}
              <div className="cedar-settings__surface-card cedar-settings__pref-card">
                <Toggle
                  accent="cedar"
                  labelPosition="start"
                  className="cedar-settings__pref-toggle"
                  label={copy.defaultAiTitle}
                  description={copy.defaultAiDescription}
                  checked={defaultAiEnabled}
                  onCheckedChange={handleDefaultAiChange}
                />

                <div className="cedar-settings__notif-divider" />

                <div className="cedar-settings__control-row">
                  <div className="cedar-settings__control-copy">
                    <h3 className="cedar-settings__card-title">{copy.aiSyncModeTitle}</h3>
                    <p className="cedar-settings__control-desc">{copy.aiSyncModeDescription}</p>
                  </div>
                  <SegmentedTabs
                    aria-label={copy.aiSyncModeTitle}
                    mode="radiogroup"
                    options={aiSyncModeOptions}
                    value={aiSyncMode}
                    onValueChange={handleAiSyncModeChange}
                    size="sm"
                  />
                </div>
              </div>

              {/* Card 2: Language */}
              <div className="cedar-settings__surface-card cedar-settings__pref-card">
                <div className="cedar-settings__control-row">
                  <div className="cedar-settings__control-copy">
                    <h3 className="cedar-settings__card-title">{t('settings.language')}</h3>
                    <p className="cedar-settings__control-desc">{copy.languageDescription}</p>
                  </div>
                  <SegmentedTabs
                    aria-label={t('settings.language')}
                    mode="radiogroup"
                    options={localeOptions}
                    value={locale}
                    onValueChange={setLocale}
                    size="sm"
                  />
                </div>
              </div>

              {/* Card 3: Appearance & quick popover shortcut */}
              <div className="cedar-settings__surface-card cedar-settings__pref-card">
                <div className="cedar-settings__control-row">
                  <div className="cedar-settings__control-copy">
                    <h3 className="cedar-settings__card-title">{t('settings.appearance')}</h3>
                    <p className="cedar-settings__control-desc">{copy.appearanceDescription}</p>
                  </div>

                  <AppearancePopover
                    open={appearancePopoverOpen}
                    onOpenChange={setAppearancePopoverOpen}
                    side="bottom"
                    align="end"
                    trigger={
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        pill
                        leftIcon={<Palette size={15} strokeWidth={1.5} />}
                      >
                        <span>{copy.customizeAppearance}</span>
                      </Button>
                    }
                  />
                </div>

                <div className="cedar-settings__theme-bar">
                  <SegmentedTabs
                    aria-label={t('settings.appearance')}
                    mode="radiogroup"
                    options={themeOptions}
                    value={mode}
                    onValueChange={setMode}
                    size="sm"
                    fullWidth
                  />
                </div>
              </div>

              {/* Card 4: Connected calendars */}
              <div
                className="cedar-settings__surface-card cedar-settings__pref-card"
                data-testid="settings-calendar-card"
              >
                <div className="cedar-settings__card-head">
                  <div className="cedar-settings__control-copy">
                    <h3 className="cedar-settings__card-title">{copy.calendarsTitle}</h3>
                    <p className="cedar-settings__control-desc">{copy.calendarsDescription}</p>
                  </div>
                </div>

                {calendarOAuthBanner !== null ? (
                  <div
                    role={calendarOAuthBanner === 'error' ? 'alert' : 'status'}
                    data-testid="calendar-oauth-banner"
                    className={
                      calendarOAuthBanner === 'connected'
                        ? 'cedar-settings__status-banner cedar-settings__status-banner--success'
                        : 'cedar-settings__status-banner cedar-settings__status-banner--danger'
                    }
                  >
                    <span className="cedar-settings__status-banner-copy">
                      {calendarOAuthBanner === 'connected' ? (
                        <CheckCircle2 size={15} strokeWidth={1.5} aria-hidden="true" />
                      ) : (
                        <AlertCircle size={15} strokeWidth={1.5} aria-hidden="true" />
                      )}
                      <span>
                        {calendarOAuthBanner === 'connected'
                          ? copy.calendarsConnectedBanner
                          : copy.calendarsErrorBanner}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="cedar-settings__banner-dismiss cedar-pressable"
                      aria-label={t('common.close')}
                      onClick={() => setCalendarOAuthBanner(null)}
                    >
                      <X size={14} strokeWidth={1.5} aria-hidden="true" />
                    </button>
                  </div>
                ) : null}

                {calendarNotice !== null ? (
                  <output className="cedar-settings__status-banner cedar-settings__status-banner--success">
                    <CheckCircle2 size={15} strokeWidth={1.5} aria-hidden="true" />
                    <span>{calendarNotice}</span>
                  </output>
                ) : null}

                {calendarError !== null ? (
                  <div role="alert" className="cedar-settings__error-box">
                    <span className="cedar-settings__error-copy">
                      <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                      <span>{calendarError}</span>
                    </span>
                  </div>
                ) : null}

                {status === 'loading' ? (
                  <div className="cedar-settings__ledger-skeleton" aria-busy="true">
                    <Skeleton variant="rect" height="3.25rem" />
                  </div>
                ) : !isAuthenticated ? (
                  <div className="cedar-settings__guest-row">
                    <p className="cedar-settings__guest-note">{copy.calendarsGuestHint}</p>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      pill
                      leftIcon={<Calendar size={15} strokeWidth={1.5} />}
                      disabled
                    >
                      {copy.calendarsConnectButton}
                    </Button>
                  </div>
                ) : isLoadingConnections && !hasLoadedConnections ? (
                  <div className="cedar-settings__ledger-skeleton" aria-busy="true">
                    <Skeleton variant="rect" height="3.25rem" />
                  </div>
                ) : visibleCalendarConnections.length > 0 ? (
                  <div className="cedar-settings__integration-list">
                    {visibleCalendarConnections.map((connection) => {
                      const statusLabel =
                        connection.status === 'active'
                          ? copy.calendarsStatusActive
                          : connection.status === 'needs_reauth'
                            ? copy.calendarsStatusNeedsReauth
                            : copy.calendarsStatusError;
                      const relativeSynced = connection.lastSyncedAt
                        ? formatRelativeDate(connection.lastSyncedAt, locale)
                        : '';
                      const fullSynced = connection.lastSyncedAt
                        ? formatShortDateTime(connection.lastSyncedAt, locale)
                        : '';
                      const isSyncingThis = syncingConnectionId === connection.id;
                      const isDisconnectingThis = disconnectingConnectionId === connection.id;

                      return (
                        <div
                          key={connection.id}
                          className="cedar-settings__integration-item"
                          data-status={connection.status}
                        >
                          <div className="cedar-settings__integration-info">
                            <div className="cedar-settings__integration-head">
                              <span className="cedar-settings__integration-name">
                                {connection.calendarName || 'Google Calendar'}
                              </span>
                              <Badge size="sm" tone={getConnectionStatusTone(connection.status)}>
                                {statusLabel}
                              </Badge>
                            </div>

                            {connection.externalAccountEmail ? (
                              <p className="cedar-settings__account-email">
                                {connection.externalAccountEmail}
                              </p>
                            ) : null}

                            <p className="cedar-settings__integration-meta">
                              {connection.lastSyncedAt ? (
                                <>
                                  <span>{copy.calendarsLastSyncedPrefix}:</span>{' '}
                                  <time
                                    dateTime={connection.lastSyncedAt}
                                    title={fullSynced}
                                    className="cedar-settings__mono-value"
                                  >
                                    {relativeSynced || fullSynced}
                                  </time>
                                </>
                              ) : (
                                <span>{copy.calendarsNeverSynced}</span>
                              )}
                            </p>

                            {connection.status === 'needs_reauth' ? (
                              <p className="cedar-settings__reauth-hint">
                                {copy.calendarsReauthHint}
                              </p>
                            ) : null}
                          </div>

                          <div className="cedar-settings__integration-actions">
                            {connection.status === 'needs_reauth' ? (
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                pill
                                leftIcon={<Link2 size={14} strokeWidth={1.5} />}
                                loading={isConnectingGoogle}
                                loadingLabel={t('common.loading')}
                                onClick={() => void handleConnectGoogleCalendar()}
                              >
                                {copy.calendarsReconnectButton}
                              </Button>
                            ) : null}

                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              pill
                              leftIcon={<RefreshCw size={14} strokeWidth={1.5} />}
                              loading={isSyncingThis}
                              loadingLabel={t('common.loading')}
                              disabled={isDisconnectingThis}
                              onClick={() => void handleSyncConnection(connection.id)}
                            >
                              {copy.calendarsSyncNowButton}
                            </Button>

                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              pill
                              leftIcon={<Unlink size={14} strokeWidth={1.5} />}
                              loading={isDisconnectingThis}
                              loadingLabel={t('common.loading')}
                              disabled={isSyncingThis}
                              onClick={() => void handleDisconnectConnection(connection.id)}
                            >
                              {copy.calendarsDisconnectButton}
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="cedar-settings__integration-empty">
                    {googleCalendarConfigured === false ? (
                      <p className="cedar-settings__guest-note">{copy.calendarsNotConfigured}</p>
                    ) : null}
                    <div>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        pill
                        leftIcon={<Calendar size={15} strokeWidth={1.5} />}
                        loading={isConnectingGoogle}
                        loadingLabel={t('common.loading')}
                        disabled={googleCalendarConfigured === false}
                        onClick={() => void handleConnectGoogleCalendar()}
                      >
                        {copy.calendarsConnectButton}
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              {/* Card 5: Notifications & Web Push */}
              <div
                className="cedar-settings__surface-card cedar-settings__pref-card"
                data-testid="settings-notifications-card"
              >
                <div className="cedar-settings__card-head">
                  <div className="cedar-settings__control-copy">
                    <h3 id={notifFormHeadingId} className="cedar-settings__card-title">
                      {copy.notificationsTitle}
                    </h3>
                  </div>
                  {isAuthenticated && activePushCount > 0 ? (
                    <Badge size="sm" tone="success">
                      {activePushCountLabel}
                    </Badge>
                  ) : null}
                </div>

                {/* Clear inline privacy explanation shown before requesting browser Push permission */}
                <p className="cedar-settings__privacy-note">
                  <ShieldCheck
                    size={15}
                    strokeWidth={1.5}
                    className="cedar-settings__privacy-icon"
                    aria-hidden="true"
                  />
                  <span>{copy.notificationsPrivacyNote}</span>
                </p>

                {status === 'loading' ? (
                  <div className="cedar-settings__ledger-skeleton" aria-busy="true">
                    <Skeleton variant="rect" height="3.25rem" />
                  </div>
                ) : !isAuthenticated ? (
                  <div className="cedar-settings__guest-row">
                    <p className="cedar-settings__guest-note">{copy.notificationsGuestHint}</p>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      pill
                      leftIcon={<Bell size={15} strokeWidth={1.5} />}
                      disabled
                    >
                      {copy.pushEnableButton}
                    </Button>
                  </div>
                ) : (
                  <>
                    <div className="cedar-settings__integration-item">
                      <div className="cedar-settings__integration-info">
                        <span className="cedar-settings__integration-name">
                          {copy.pushRowTitle}
                        </span>
                        <p className="cedar-settings__control-desc">
                          {!webPushSupported
                            ? copy.pushRowUnsupported
                            : pushPermission === 'denied'
                              ? copy.pushRowDenied
                              : activePushCount > 0
                                ? activePushCountLabel
                                : copy.pushRowIdleDesc}
                        </p>
                      </div>

                      <div className="cedar-settings__integration-actions">
                        {hasActivePush ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            pill
                            leftIcon={<BellOff size={15} strokeWidth={1.5} />}
                            loading={isUpdatingPush}
                            loadingLabel={t('common.loading')}
                            onClick={() => void handleDisableWebPush()}
                          >
                            {copy.pushDisableButton}
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            pill
                            leftIcon={<Bell size={15} strokeWidth={1.5} />}
                            disabled={!webPushSupported || pushPermission === 'denied'}
                            loading={isUpdatingPush}
                            loadingLabel={t('common.loading')}
                            onClick={() => void handleEnableWebPush()}
                          >
                            {copy.pushEnableButton}
                          </Button>
                        )}
                      </div>
                    </div>

                    {pushNotice !== null ? (
                      <output className="cedar-settings__status-banner cedar-settings__status-banner--neutral">
                        <CheckCircle2 size={15} strokeWidth={1.5} aria-hidden="true" />
                        <span>{pushNotice}</span>
                      </output>
                    ) : null}

                    {pushError !== null ? (
                      <div role="alert" className="cedar-settings__error-box">
                        <span className="cedar-settings__error-copy">
                          <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                          <span>{pushError}</span>
                        </span>
                      </div>
                    ) : null}

                    <div className="cedar-settings__notif-divider" />

                    <Toggle
                      accent="cedar"
                      labelPosition="start"
                      className="cedar-settings__pref-toggle"
                      label={copy.morningDigestTitle}
                      description={copy.morningDigestDescription}
                      checked={morningDigestEmailEnabled}
                      onCheckedChange={(checked) => {
                        void handleToggleMorningDigest(checked);
                      }}
                    />

                    {morningDigestNotice !== null ? (
                      <output
                        className="cedar-settings__status-banner cedar-settings__status-banner--success"
                        data-testid="morning-digest-notice"
                      >
                        <CheckCircle2 size={15} strokeWidth={1.5} aria-hidden="true" />
                        <span>{morningDigestNotice}</span>
                      </output>
                    ) : null}

                    {morningDigestError !== null ? (
                      <div
                        role="alert"
                        className="cedar-settings__error-box"
                        data-testid="morning-digest-error"
                      >
                        <span className="cedar-settings__error-copy">
                          <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                          <span>{morningDigestError}</span>
                        </span>
                      </div>
                    ) : null}

                    <div className="cedar-settings__notif-divider" />

                    <form
                      aria-labelledby={notifFormHeadingId}
                      className="cedar-settings__notif-form"
                      onSubmit={(event) => void handleSaveNotificationPreferences(event)}
                    >
                      <fieldset className="cedar-settings__quiet-fieldset">
                        <legend className="cedar-settings__field-legend">
                          {copy.quietHoursTitle}
                        </legend>
                        <p className="cedar-settings__control-desc">{copy.quietHoursDescription}</p>

                        <div className="cedar-settings__time-grid">
                          <div className="cedar-settings__time-field">
                            <label
                              id={quietStartLabelId}
                              htmlFor={quietStartId}
                              className="cedar-settings__time-label"
                            >
                              {copy.quietHoursStartLabel}
                            </label>
                            <div className="cedar-settings__time-control">
                              <TimePickerPopover
                                id={quietStartId}
                                ariaLabelledBy={quietStartLabelId}
                                value={quietHoursStart}
                                onChange={(nextValue) => {
                                  setQuietHoursStart(nextValue);
                                  setNotifPrefsError(null);
                                  setNotifPrefsNotice(null);
                                }}
                                locale={locale}
                                placeholder={copy.quietHoursUnsetPlaceholder}
                                align="start"
                                className="cedar-settings__time-picker-trigger"
                              />
                              {quietHoursStart ? (
                                <button
                                  type="button"
                                  className="cedar-settings__time-clear cedar-pressable"
                                  aria-label={copy.quietHoursClearStart}
                                  onClick={() => {
                                    setQuietHoursStart('');
                                    setNotifPrefsError(null);
                                    setNotifPrefsNotice(null);
                                  }}
                                >
                                  <X size={14} strokeWidth={1.5} aria-hidden="true" />
                                </button>
                              ) : null}
                            </div>
                          </div>

                          <div className="cedar-settings__time-field">
                            <label
                              id={quietEndLabelId}
                              htmlFor={quietEndId}
                              className="cedar-settings__time-label"
                            >
                              {copy.quietHoursEndLabel}
                            </label>
                            <div className="cedar-settings__time-control">
                              <TimePickerPopover
                                id={quietEndId}
                                ariaLabelledBy={quietEndLabelId}
                                value={quietHoursEnd}
                                onChange={(nextValue) => {
                                  setQuietHoursEnd(nextValue);
                                  setNotifPrefsError(null);
                                  setNotifPrefsNotice(null);
                                }}
                                locale={locale}
                                placeholder={copy.quietHoursUnsetPlaceholder}
                                align="start"
                                className="cedar-settings__time-picker-trigger"
                              />
                              {quietHoursEnd ? (
                                <button
                                  type="button"
                                  className="cedar-settings__time-clear cedar-pressable"
                                  aria-label={copy.quietHoursClearEnd}
                                  onClick={() => {
                                    setQuietHoursEnd('');
                                    setNotifPrefsError(null);
                                    setNotifPrefsNotice(null);
                                  }}
                                >
                                  <X size={14} strokeWidth={1.5} aria-hidden="true" />
                                </button>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      </fieldset>

                      <div className="cedar-settings__notif-divider" />

                      <div className="cedar-settings__timezone-row">
                        <div className="cedar-settings__timezone-meta">
                          <span className="cedar-settings__time-label">{copy.timezoneLabel}</span>
                          <span className="cedar-settings__mono-value">{notifTimezone}</span>
                        </div>

                        {browserTimezone !== notifTimezone ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            pill
                            onClick={() => {
                              setNotifTimezone(browserTimezone);
                              setNotifPrefsNotice(null);
                            }}
                          >
                            {copy.useLocalTimezone} ({browserTimezone})
                          </Button>
                        ) : null}
                      </div>

                      {notifPrefsError !== null ? (
                        <div role="alert" className="cedar-settings__error-box">
                          <span className="cedar-settings__error-copy">
                            <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
                            <span>{notifPrefsError}</span>
                          </span>
                        </div>
                      ) : null}

                      {notifPrefsNotice !== null ? (
                        <output className="cedar-settings__status-banner cedar-settings__status-banner--success">
                          <CheckCircle2 size={15} strokeWidth={1.5} aria-hidden="true" />
                          <span>{notifPrefsNotice}</span>
                        </output>
                      ) : null}

                      <div className="cedar-settings__notif-footer">
                        <Button
                          type="submit"
                          variant="primary"
                          size="sm"
                          pill
                          loading={isSavingNotifPrefs}
                          loadingLabel={t('common.loading')}
                        >
                          {copy.saveNotificationPrefsButton}
                        </Button>
                        {hasUnsavedNotifChanges ? (
                          <output className="cedar-settings__unsaved-hint">
                            <span className="cedar-settings__unsaved-dot" aria-hidden="true" />
                            <span>{copy.unsavedNotificationChanges}</span>
                          </output>
                        ) : null}
                      </div>
                    </form>
                  </>
                )}
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default SettingsView;
