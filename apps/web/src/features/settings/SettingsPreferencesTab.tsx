import type {
  CalendarConnectionSummary,
  ExternalCalendarListItem,
  PushSubscriptionSummary,
} from '@cedar/api-client/lite';
import type {
  NotificationPreferences,
  ThemeMode,
  UpdateNotificationPreferencesInput,
} from '@cedar/domain';
import {
  type SupportedLocale,
  formatRelativeDate,
  formatShortDateTime,
  isSupportedLocale,
} from '@cedar/i18n';
import {
  Badge,
  type BadgeTone,
  Button,
  type SegmentedTabOption,
  SegmentedTabs,
  Skeleton,
  Toggle,
  cn,
} from '@cedar/ui';
import {
  AlertCircle,
  Bell,
  BellOff,
  Calendar,
  CheckCircle2,
  ChevronDown,
  Clock,
  Download,
  Link2,
  Monitor,
  Moon,
  Palette,
  PlusSquare,
  RefreshCw,
  Share,
  ShieldCheck,
  Sun,
  Unlink,
  X,
} from 'lucide-react';
import {
  type FormEvent,
  type ReactNode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAuthState } from '../../lib/auth-context';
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
import { usePwaInstallPrompt } from '../../lib/pwa-install';
import { isThemeMode, useThemeActions, useThemeMode } from '../../lib/theme';
import type { TimePickerPopoverProps } from '../notes/TimePickerPopover';
import {
  AI_SYNC_MODE_STORAGE_KEY,
  type AiSyncMode,
  readAiSyncMode,
  writeAiSyncMode,
} from '../notes/aiNoteScheduler';
import {
  DEFAULT_AI_STORAGE_KEY,
  isIosSafariNonStandalone,
  mapApiErrorMessage,
  normalizeTimeOfDayInput,
  resolveBrowserTimezone,
} from './settings-shared';

const loadAppearancePopover = () =>
  import('../../components/AppearancePopover').then((module) => ({
    default: module.AppearancePopover,
  }));
const LazyAppearancePopover = lazy(loadAppearancePopover);

function prewarmAppearancePopover(): void {
  void loadAppearancePopover();
}

const loadTimePickerPopover = () =>
  import('../notes/TimePickerPopover').then((module) => ({
    default: module.TimePickerPopover,
  }));
const LazyTimePickerPopover = lazy(loadTimePickerPopover);

function prewarmTimePickerPopover(): void {
  void loadTimePickerPopover();
}

function DeferredTimePickerPopover({
  id,
  value,
  onChange,
  locale,
  placeholder,
  ariaLabel,
  ariaLabelledBy,
  className,
  align = 'end',
  leadingIcon,
}: Omit<TimePickerPopoverProps, 'defaultOpen'>): ReactNode {
  const [hydrated, setHydrated] = useState(false);
  const triggerValueId = `${useId()}-trigger-value`;
  const triggerFallback = placeholder ?? (locale === 'en' ? 'Time' : 'Hora');

  const fallbackTrigger = (
    <button
      id={id}
      type="button"
      data-selected={value ? 'true' : undefined}
      aria-haspopup="dialog"
      aria-expanded={false}
      aria-labelledby={ariaLabelledBy ? `${ariaLabelledBy} ${triggerValueId}` : undefined}
      aria-label={
        ariaLabelledBy
          ? undefined
          : (ariaLabel ?? (value ? `${triggerFallback}: ${value}` : triggerFallback))
      }
      className={cn('cedar-picker-trigger cedar-pressable', className)}
      onPointerEnter={prewarmTimePickerPopover}
      onFocus={prewarmTimePickerPopover}
      onClick={() => {
        prewarmTimePickerPopover();
        setHydrated(true);
      }}
    >
      {leadingIcon !== undefined ? (
        leadingIcon
      ) : (
        <Clock size={14} strokeWidth={1.5} aria-hidden="true" />
      )}
      <span id={triggerValueId} className="cedar-tabular">
        {value || triggerFallback}
      </span>
    </button>
  );

  if (!hydrated) {
    return fallbackTrigger;
  }

  return (
    <Suspense fallback={fallbackTrigger}>
      <LazyTimePickerPopover
        id={id}
        value={value}
        onChange={onChange}
        locale={locale}
        placeholder={placeholder}
        ariaLabel={ariaLabel}
        ariaLabelledBy={ariaLabelledBy}
        className={className}
        align={align}
        leadingIcon={leadingIcon}
        defaultOpen
      />
    </Suspense>
  );
}

const DEFAULT_MORNING_DIGEST_TIME = '08:00';

const LOCALE_LABELS: Readonly<Record<SupportedLocale, string>> = {
  es: 'Español',
  en: 'English',
};

interface PreferencesTabCopy {
  readonly preferencesTitle: string;
  readonly defaultAiTitle: string;
  readonly defaultAiDescription: string;
  readonly aiSyncModeTitle: string;
  readonly aiSyncModeDescription: string;
  readonly aiSyncAuto: string;
  readonly aiSyncReview: string;
  readonly languageDescription: string;
  readonly appearanceDescription: string;
  readonly customizeAppearance: string;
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
  readonly pwaInstallTitle: string;
  readonly pwaInstallDescription: string;
  readonly pwaInstallButton: string;
  readonly pwaInstalledBadge: string;
  readonly pwaInstallAcceptedNotice: string;
  readonly pwaInstallDismissedNotice: string;
}

const PREFERENCES_COPY: Readonly<Record<SupportedLocale, PreferencesTabCopy>> = {
  es: {
    preferencesTitle: 'Preferencias e IA',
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
    pwaInstallTitle: 'Instalar aplicación',
    pwaInstallDescription: 'Acceso rápido offline desde tu pantalla de inicio',
    pwaInstallButton: 'Instalar',
    pwaInstalledBadge: 'App instalada',
    pwaInstallAcceptedNotice: 'Aplicación instalada en este dispositivo.',
    pwaInstallDismissedNotice: 'Instalación cancelada. Puedes intentarlo cuando quieras.',
  },
  en: {
    preferencesTitle: 'Preferences & AI',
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
    pwaInstallTitle: 'Install app',
    pwaInstallDescription: 'Fast offline access from your home screen',
    pwaInstallButton: 'Install',
    pwaInstalledBadge: 'Installed',
    pwaInstallAcceptedNotice: 'App installed on this device.',
    pwaInstallDismissedNotice: 'Installation dismissed. You can install it anytime.',
  },
};

type SyncedPreferenceField =
  | 'defaultAiEnabled'
  | 'autoAcceptAi'
  | 'locale'
  | 'theme'
  | 'morningDigestEmailEnabled'
  | 'morningDigestTime';

interface CalendarListEntry {
  readonly status: 'loading' | 'loaded' | 'error';
  readonly items: readonly ExternalCalendarListItem[];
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

function isWritableCalendarRole(accessRole: string): boolean {
  const normalized = accessRole.trim().toLowerCase();
  return normalized === 'owner' || normalized === 'writer';
}

function mergeNotificationPreferences(
  prev: NotificationPreferences | null,
  incoming: Partial<NotificationPreferences> | null | undefined,
  fallbackTimezone: string,
): NotificationPreferences | null {
  if (!incoming || typeof incoming !== 'object') {
    return prev;
  }

  const hasStructuredPrefField =
    typeof incoming.timezone === 'string' ||
    typeof incoming.morningDigestEmailEnabled === 'boolean' ||
    typeof incoming.defaultAiEnabled === 'boolean' ||
    typeof incoming.autoAcceptAi === 'boolean' ||
    (typeof incoming.locale === 'string' && isSupportedLocale(incoming.locale)) ||
    isThemeMode(incoming.theme) ||
    typeof incoming.morningDigestTime === 'string' ||
    incoming.morningDigestTime === null ||
    typeof incoming.quietHoursStart === 'string' ||
    incoming.quietHoursStart === null ||
    typeof incoming.quietHoursEnd === 'string' ||
    incoming.quietHoursEnd === null;

  if (prev === null && !hasStructuredPrefField) {
    return null;
  }

  const base: NotificationPreferences = prev ?? {
    locale: 'es',
    theme: 'system',
    timezone: fallbackTimezone,
    defaultAiEnabled: readDefaultAiPreference(),
    autoAcceptAi: readAiSyncMode() === 'auto',
    quietHoursStart: null,
    quietHoursEnd: null,
    morningDigestTime: DEFAULT_MORNING_DIGEST_TIME,
    morningDigestEmailEnabled: false,
    activePushSubscriptions: 0,
  };

  return {
    locale:
      typeof incoming.locale === 'string' && isSupportedLocale(incoming.locale)
        ? incoming.locale
        : base.locale,
    theme: isThemeMode(incoming.theme) ? incoming.theme : base.theme,
    timezone:
      typeof incoming.timezone === 'string' && incoming.timezone.trim().length > 0
        ? incoming.timezone
        : base.timezone,
    defaultAiEnabled:
      typeof incoming.defaultAiEnabled === 'boolean'
        ? incoming.defaultAiEnabled
        : base.defaultAiEnabled,
    autoAcceptAi:
      typeof incoming.autoAcceptAi === 'boolean' ? incoming.autoAcceptAi : base.autoAcceptAi,
    quietHoursStart:
      incoming.quietHoursStart === null || typeof incoming.quietHoursStart === 'string'
        ? incoming.quietHoursStart
        : base.quietHoursStart,
    quietHoursEnd:
      incoming.quietHoursEnd === null || typeof incoming.quietHoursEnd === 'string'
        ? incoming.quietHoursEnd
        : base.quietHoursEnd,
    morningDigestTime:
      incoming.morningDigestTime === null || typeof incoming.morningDigestTime === 'string'
        ? incoming.morningDigestTime
        : base.morningDigestTime,
    morningDigestEmailEnabled:
      typeof incoming.morningDigestEmailEnabled === 'boolean'
        ? incoming.morningDigestEmailEnabled
        : base.morningDigestEmailEnabled,
    activePushSubscriptions:
      typeof incoming.activePushSubscriptions === 'number' &&
      Number.isFinite(incoming.activePushSubscriptions)
        ? incoming.activePushSubscriptions
        : base.activePushSubscriptions,
  };
}

export interface SettingsPreferencesTabProps {
  readonly calendarOAuthBanner: 'connected' | 'error' | null;
  readonly onDismissCalendarOAuthBanner: () => void;
  readonly navigateToExternalUrl?: (url: string) => void;
}

export function SettingsPreferencesTab({
  calendarOAuthBanner,
  onDismissCalendarOAuthBanner,
  navigateToExternalUrl,
}: SettingsPreferencesTabProps): ReactNode {
  const mode = useThemeMode();
  const { setMode } = useThemeActions();
  const { locale, setLocale, supportedLocales, t } = useI18n();
  const { status } = useAuthState();
  const apiClient = useApiClient();
  const { canInstall, isInstalled, promptInstall } = usePwaInstallPrompt();

  const copy = PREFERENCES_COPY[locale];
  const browserTimezone = useMemo(() => resolveBrowserTimezone(), []);
  const isAuthenticated = status === 'authenticated';

  const [defaultAiEnabled, setDefaultAiEnabled] = useState<boolean>(() =>
    readDefaultAiPreference(),
  );
  const [aiSyncMode, setAiSyncMode] = useState<AiSyncMode>(() => readAiSyncMode());
  const [appearancePopoverOpen, setAppearancePopoverOpen] = useState(false);
  const [appearanceMounted, setAppearanceMounted] = useState(false);
  const appearanceAnchorRef = useRef<HTMLSpanElement | null>(null);
  const [isPromptingInstall, setIsPromptingInstall] = useState(false);
  const [installFeedback, setInstallFeedback] = useState<'accepted' | 'dismissed' | null>(null);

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
  const [updatingCalendarConnectionId, setUpdatingCalendarConnectionId] = useState<string | null>(
    null,
  );
  const [calendarsByConnection, setCalendarsByConnection] = useState<
    Readonly<Record<string, CalendarListEntry>>
  >({});
  const [calendarNotice, setCalendarNotice] = useState<string | null>(null);
  const [calendarError, setCalendarError] = useState<string | null>(null);

  // Notifications & Web Push state
  const [webPushSupported, setWebPushSupported] = useState<boolean>(() => isWebPushSupported());
  const [iosNeedsPwaInstall, setIosNeedsPwaInstall] = useState<boolean>(() =>
    isIosSafariNonStandalone(),
  );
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
  const [morningDigestTime, setMorningDigestTime] = useState(DEFAULT_MORNING_DIGEST_TIME);
  const [isUpdatingDigestTime, setIsUpdatingDigestTime] = useState(false);
  const [notifTimezone, setNotifTimezone] = useState<string>(() => resolveBrowserTimezone());
  const [isUpdatingPush, setIsUpdatingPush] = useState(false);
  const [pushNotice, setPushNotice] = useState<string | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);
  const [isSavingNotifPrefs, setIsSavingNotifPrefs] = useState(false);
  const [notifPrefsNotice, setNotifPrefsNotice] = useState<string | null>(null);
  const [notifPrefsError, setNotifPrefsError] = useState<string | null>(null);
  const [morningDigestNotice, setMorningDigestNotice] = useState<string | null>(null);
  const [morningDigestError, setMorningDigestError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const morningDigestSeqRef = useRef(0);
  const morningDigestTimeSeqRef = useRef(0);
  const dirtyPrefsRef = useRef<Set<SyncedPreferenceField>>(new Set());
  const requestedCalendarConnectionsRef = useRef<Set<string>>(new Set());
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const tRef = useRef(t);
  tRef.current = t;

  const notifFormHeadingId = useId();
  const morningDigestTimeId = useId();
  const quietStartId = useId();
  const quietStartLabelId = useId();
  const quietEndId = useId();
  const quietEndLabelId = useId();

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

  const persistWorkspacePrefToServer = useCallback(
    (patch: UpdateNotificationPreferencesInput) => {
      if (!isAuthenticated) {
        return;
      }
      void apiClient.notifications
        .updatePreferences(patch)
        .then((updated) => {
          if (!mountedRef.current) {
            return;
          }
          setServerNotifPrefs((prev) =>
            mergeNotificationPreferences(prev, updated, browserTimezone),
          );
        })
        .catch(() => {
          // Preserve localStorage value cleanly when offline or server sync is temporarily unavailable.
        });
    },
    [apiClient, browserTimezone, isAuthenticated],
  );

  const handleDefaultAiChange = useCallback(
    (checked: boolean) => {
      dirtyPrefsRef.current.add('defaultAiEnabled');
      setDefaultAiEnabled(checked);
      writeDefaultAiPreference(checked);
      persistWorkspacePrefToServer({ defaultAiEnabled: checked });
    },
    [persistWorkspacePrefToServer],
  );

  const handleAiSyncModeChange = useCallback(
    (nextMode: AiSyncMode) => {
      dirtyPrefsRef.current.add('autoAcceptAi');
      setAiSyncMode(nextMode);
      writeAiSyncMode(nextMode);
      persistWorkspacePrefToServer({ autoAcceptAi: nextMode === 'auto' });
    },
    [persistWorkspacePrefToServer],
  );

  const handleLocaleChange = useCallback(
    (nextLocale: SupportedLocale) => {
      dirtyPrefsRef.current.add('locale');
      setLocale(nextLocale);
      persistWorkspacePrefToServer({ locale: nextLocale });
    },
    [persistWorkspacePrefToServer, setLocale],
  );

  const handleThemeModeChange = useCallback(
    (nextMode: ThemeMode) => {
      dirtyPrefsRef.current.add('theme');
      setMode(nextMode);
      persistWorkspacePrefToServer({ theme: nextMode });
    },
    [persistWorkspacePrefToServer, setMode],
  );

  const fetchCalendarConnections = useCallback(async (): Promise<void> => {
    setIsLoadingConnections(true);
    try {
      const response = await apiClient.calendar.listConnections();
      if (!mountedRef.current) {
        return;
      }
      setCalendarConnections(Array.isArray(response.connections) ? response.connections : []);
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

  const loadCalendarsForConnection = useCallback(
    async (connectionId: string): Promise<void> => {
      requestedCalendarConnectionsRef.current.add(connectionId);
      setCalendarsByConnection((prev) => ({
        ...prev,
        [connectionId]: {
          status: 'loading',
          items: prev[connectionId]?.items ?? [],
        },
      }));
      try {
        const response = await apiClient.calendar.listCalendars(connectionId);
        if (!mountedRef.current) {
          return;
        }
        if (!Array.isArray(response?.calendars)) {
          throw new Error('Invalid calendar list payload');
        }
        setCalendarsByConnection((prev) => ({
          ...prev,
          [connectionId]: {
            status: 'loaded',
            items: response.calendars,
          },
        }));
      } catch {
        if (!mountedRef.current) {
          return;
        }
        setCalendarsByConnection((prev) => ({
          ...prev,
          [connectionId]: {
            status: 'error',
            items: prev[connectionId]?.items ?? [],
          },
        }));
      }
    },
    [apiClient],
  );

  const fetchNotificationSettings = useCallback(async (): Promise<void> => {
    setWebPushSupported(isWebPushSupported());
    setIosNeedsPwaInstall(isIosSafariNonStandalone());
    setPushPermission(getNotificationPermissionState());

    const [prefsResult, subsResult, browserSubResult] = await Promise.allSettled([
      apiClient.notifications.getPreferences(),
      apiClient.notifications.listPushSubscriptions(),
      getBrowserPushSubscription(),
    ]);

    if (!mountedRef.current) {
      return;
    }

    if (prefsResult.status === 'fulfilled' && prefsResult.value) {
      const prefs = prefsResult.value;
      setServerNotifPrefs((prev) => mergeNotificationPreferences(prev, prefs, browserTimezone));

      if (prefs.quietHoursStart === null || typeof prefs.quietHoursStart === 'string') {
        setQuietHoursStart(prefs.quietHoursStart ?? '');
      }
      if (prefs.quietHoursEnd === null || typeof prefs.quietHoursEnd === 'string') {
        setQuietHoursEnd(prefs.quietHoursEnd ?? '');
      }
      if (
        !dirtyPrefsRef.current.has('morningDigestEmailEnabled') &&
        typeof prefs.morningDigestEmailEnabled === 'boolean'
      ) {
        setMorningDigestEmailEnabled(prefs.morningDigestEmailEnabled);
      }
      if (
        !dirtyPrefsRef.current.has('morningDigestTime') &&
        typeof prefs.morningDigestTime === 'string'
      ) {
        const normalizedDigestTime = normalizeTimeOfDayInput(prefs.morningDigestTime);
        if (normalizedDigestTime !== null) {
          setMorningDigestTime(normalizedDigestTime);
        }
      }
      if (typeof prefs.timezone === 'string' && prefs.timezone.trim().length > 0) {
        setNotifTimezone(prefs.timezone);
      }

      // Hydrate workspace preferences from server without overriding local state with empty/null values.
      if (
        !dirtyPrefsRef.current.has('defaultAiEnabled') &&
        typeof prefs.defaultAiEnabled === 'boolean'
      ) {
        setDefaultAiEnabled(prefs.defaultAiEnabled);
        writeDefaultAiPreference(prefs.defaultAiEnabled);
      }
      if (!dirtyPrefsRef.current.has('autoAcceptAi') && typeof prefs.autoAcceptAi === 'boolean') {
        const hydratedSyncMode: AiSyncMode = prefs.autoAcceptAi ? 'auto' : 'review';
        setAiSyncMode(hydratedSyncMode);
        writeAiSyncMode(hydratedSyncMode);
      }
      if (
        !dirtyPrefsRef.current.has('locale') &&
        isSupportedLocale(prefs.locale) &&
        prefs.locale !== localeRef.current
      ) {
        setLocale(prefs.locale);
      }
      if (
        !dirtyPrefsRef.current.has('theme') &&
        isThemeMode(prefs.theme) &&
        prefs.theme !== modeRef.current
      ) {
        setMode(prefs.theme);
      }
    }

    if (subsResult.status === 'fulfilled' && Array.isArray(subsResult.value?.subscriptions)) {
      setPushSubscriptions(subsResult.value.subscriptions);
    }

    if (browserSubResult.status === 'fulfilled') {
      setBrowserPushEndpoint(browserSubResult.value?.endpoint ?? null);
    }
  }, [apiClient, browserTimezone, setLocale, setMode]);

  useEffect(() => {
    if (status === 'unauthenticated') {
      dirtyPrefsRef.current.clear();
      requestedCalendarConnectionsRef.current.clear();
      setCalendarConnections([]);
      setCalendarsByConnection({});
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
      void fetchCalendarConnections();
      void fetchNotificationSettings();
    }
  }, [fetchCalendarConnections, fetchNotificationSettings, status]);

  const visibleCalendarConnections = useMemo(
    () => calendarConnections.filter((conn) => conn.status !== 'disconnected'),
    [calendarConnections],
  );

  // Automatically load selectable Google calendars for active connections.
  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
    for (const connection of visibleCalendarConnections) {
      if (
        connection.providerId === 'google' &&
        connection.status === 'active' &&
        !requestedCalendarConnectionsRef.current.has(connection.id)
      ) {
        void loadCalendarsForConnection(connection.id);
      }
    }
  }, [isAuthenticated, loadCalendarsForConnection, visibleCalendarConnections]);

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

  const handleSelectExternalCalendar = useCallback(
    async (connection: CalendarConnectionSummary, nextCalendarId: string) => {
      if (
        nextCalendarId === connection.externalCalendarId ||
        updatingCalendarConnectionId !== null ||
        syncingConnectionId !== null ||
        disconnectingConnectionId !== null
      ) {
        return;
      }

      const entry = calendarsByConnection[connection.id];
      const chosen = entry?.items.find((item) => item.id === nextCalendarId);
      const nextCalendarName = chosen?.summary?.trim() || nextCalendarId;

      setUpdatingCalendarConnectionId(connection.id);
      setCalendarError(null);
      setCalendarNotice(null);
      try {
        const updated = await apiClient.calendar.updateConnection(connection.id, {
          externalCalendarId: nextCalendarId,
          calendarName: nextCalendarName,
        });
        if (!mountedRef.current) {
          return;
        }
        setCalendarConnections((prev) =>
          prev.map((conn) => (conn.id === connection.id ? { ...conn, ...updated } : conn)),
        );
        setCalendarNotice(tRef.current('settings.calendarSelectSaved'));
        if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
          window.dispatchEvent(
            new CustomEvent(LIVE_HINT_EVENT_NAME, {
              detail: { type: 'SYNC_HINT', entityType: 'calendar_event' },
            }),
          );
        }
        await fetchCalendarConnections();
      } catch (error) {
        if (mountedRef.current) {
          setCalendarError(mapApiErrorMessage(error, tRef.current));
        }
      } finally {
        if (mountedRef.current) {
          setUpdatingCalendarConnectionId(null);
        }
      }
    },
    [
      apiClient,
      calendarsByConnection,
      disconnectingConnectionId,
      fetchCalendarConnections,
      syncingConnectionId,
      updatingCalendarConnectionId,
    ],
  );

  const handleSyncConnection = useCallback(
    async (connectionId: string) => {
      if (
        syncingConnectionId !== null ||
        disconnectingConnectionId !== null ||
        updatingCalendarConnectionId !== null
      ) {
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
    [
      apiClient,
      copy.calendarsSyncedNotice,
      disconnectingConnectionId,
      syncingConnectionId,
      updatingCalendarConnectionId,
    ],
  );

  const handleDisconnectConnection = useCallback(
    async (connectionId: string) => {
      if (
        disconnectingConnectionId !== null ||
        syncingConnectionId !== null ||
        updatingCalendarConnectionId !== null
      ) {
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
        requestedCalendarConnectionsRef.current.delete(connectionId);
        setCalendarConnections((prev) => prev.filter((conn) => conn.id !== connectionId));
        setCalendarsByConnection((prev) => {
          const { [connectionId]: _removed, ...rest } = prev;
          return rest;
        });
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
    [
      apiClient,
      copy.calendarsDisconnectedNotice,
      disconnectingConnectionId,
      syncingConnectionId,
      updatingCalendarConnectionId,
    ],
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
      setIosNeedsPwaInstall(isIosSafariNonStandalone());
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

  const handleInstallPwa = useCallback(async () => {
    if (isPromptingInstall) {
      return;
    }
    setIsPromptingInstall(true);
    setInstallFeedback(null);
    try {
      const outcome = await promptInstall();
      if (!mountedRef.current) {
        return;
      }
      if (outcome === 'accepted' || outcome === 'dismissed') {
        setInstallFeedback(outcome);
      }
    } finally {
      if (mountedRef.current) {
        setIsPromptingInstall(false);
      }
    }
  }, [isPromptingInstall, promptInstall]);

  const handleToggleMorningDigest = useCallback(
    async (checked: boolean) => {
      dirtyPrefsRef.current.add('morningDigestEmailEnabled');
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
        setServerNotifPrefs((prev) => mergeNotificationPreferences(prev, updated, browserTimezone));
        const confirmed =
          typeof updated?.morningDigestEmailEnabled === 'boolean'
            ? updated.morningDigestEmailEnabled
            : checked;
        setMorningDigestEmailEnabled(confirmed);
        setMorningDigestNotice(confirmed ? copy.morningDigestSavedOn : copy.morningDigestSavedOff);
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
      browserTimezone,
      copy.morningDigestSavedOff,
      copy.morningDigestSavedOn,
      morningDigestEmailEnabled,
      serverNotifPrefs,
    ],
  );

  const handleMorningDigestTimeChange = useCallback(
    async (rawValue: string) => {
      const normalized = normalizeTimeOfDayInput(rawValue);
      if (normalized === null) {
        if (rawValue.trim().length > 0) {
          setMorningDigestError(tRef.current('settings.morningDigestTimeInvalid'));
        }
        return;
      }

      dirtyPrefsRef.current.add('morningDigestTime');
      const rollbackValue = serverNotifPrefs?.morningDigestTime ?? morningDigestTime;
      const requestSeq = morningDigestTimeSeqRef.current + 1;
      morningDigestTimeSeqRef.current = requestSeq;

      setMorningDigestTime(normalized);
      setMorningDigestError(null);
      setMorningDigestNotice(null);
      setIsUpdatingDigestTime(true);

      try {
        const updated = await apiClient.notifications.updatePreferences({
          morningDigestTime: normalized,
        });
        if (!mountedRef.current || morningDigestTimeSeqRef.current !== requestSeq) {
          return;
        }
        setServerNotifPrefs((prev) => mergeNotificationPreferences(prev, updated, browserTimezone));
        const serverTime =
          typeof updated?.morningDigestTime === 'string'
            ? normalizeTimeOfDayInput(updated.morningDigestTime)
            : null;
        setMorningDigestTime(serverTime ?? normalized);
        setMorningDigestNotice(tRef.current('settings.morningDigestTimeSaved'));
      } catch (error) {
        if (!mountedRef.current || morningDigestTimeSeqRef.current !== requestSeq) {
          return;
        }
        setMorningDigestTime(rollbackValue || DEFAULT_MORNING_DIGEST_TIME);
        setMorningDigestError(mapApiErrorMessage(error, tRef.current));
      } finally {
        if (mountedRef.current && morningDigestTimeSeqRef.current === requestSeq) {
          setIsUpdatingDigestTime(false);
        }
      }
    },
    [apiClient, browserTimezone, morningDigestTime, serverNotifPrefs],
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
        setServerNotifPrefs((prev) => mergeNotificationPreferences(prev, updated, browserTimezone));
        setQuietHoursStart(updated.quietHoursStart ?? '');
        setQuietHoursEnd(updated.quietHoursEnd ?? '');
        if (typeof updated.morningDigestEmailEnabled === 'boolean') {
          setMorningDigestEmailEnabled(updated.morningDigestEmailEnabled);
        }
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

  const activePushCount = Math.max(
    pushSubscriptions.length,
    serverNotifPrefs?.activePushSubscriptions ?? 0,
  );
  const hasActivePush = browserPushEndpoint !== null || activePushCount > 0;
  const activePushCountLabel =
    activePushCount === 1
      ? copy.pushActiveSingle
      : copy.pushActivePlural.replace('{count}', String(activePushCount));
  const showIosPwaPushGuide = !webPushSupported && iosNeedsPwaInstall;

  return (
    <>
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
            onValueChange={handleLocaleChange}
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

          <span
            ref={appearanceAnchorRef}
            className="cedar-morph-anchor cedar-settings__appearance-anchor"
          >
            <Button
              type="button"
              variant="secondary"
              size="sm"
              pill
              leftIcon={<Palette size={15} strokeWidth={1.5} />}
              aria-haspopup="dialog"
              aria-expanded={appearancePopoverOpen}
              onPointerEnter={prewarmAppearancePopover}
              onFocus={prewarmAppearancePopover}
              onClick={() => {
                prewarmAppearancePopover();
                setAppearanceMounted(true);
                setAppearancePopoverOpen((prev) => !prev);
              }}
            >
              <span>{copy.customizeAppearance}</span>
            </Button>
          </span>

          {appearanceMounted ? (
            <Suspense fallback={null}>
              <LazyAppearancePopover
                open={appearancePopoverOpen}
                onOpenChange={setAppearancePopoverOpen}
                anchorRef={appearanceAnchorRef}
                side="bottom"
                align="end"
              />
            </Suspense>
          ) : null}
        </div>

        <div className="cedar-settings__theme-bar">
          <SegmentedTabs
            aria-label={t('settings.appearance')}
            mode="radiogroup"
            options={themeOptions}
            value={mode}
            onValueChange={handleThemeModeChange}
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
              onClick={onDismissCalendarOAuthBanner}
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
              const isUpdatingCalendarThis = updatingCalendarConnectionId === connection.id;
              const isActiveGoogle =
                connection.providerId === 'google' && connection.status === 'active';
              const calendarListEntry = calendarsByConnection[connection.id];
              const writableCalendars = (calendarListEntry?.items ?? []).filter(
                (item) =>
                  isWritableCalendarRole(item.accessRole) ||
                  item.id === connection.externalCalendarId,
              );
              const hasCurrentOption = writableCalendars.some(
                (item) => item.id === connection.externalCalendarId,
              );
              const selectId = `cedar-calendar-select-${connection.id}`;

              return (
                <div
                  key={connection.id}
                  className="cedar-settings__integration-item cedar-settings__integration-item--calendar"
                  data-status={connection.status}
                >
                  <div className="cedar-settings__integration-main">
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
                        <p className="cedar-settings__reauth-hint">{copy.calendarsReauthHint}</p>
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
                        disabled={isDisconnectingThis || isUpdatingCalendarThis}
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
                        disabled={isSyncingThis || isUpdatingCalendarThis}
                        onClick={() => void handleDisconnectConnection(connection.id)}
                      >
                        {copy.calendarsDisconnectButton}
                      </Button>
                    </div>
                  </div>

                  {isActiveGoogle ? (
                    <div
                      className="cedar-settings__calendar-picker"
                      data-testid={`calendar-picker-${connection.id}`}
                    >
                      <label htmlFor={selectId} className="cedar-settings__time-label">
                        {t('settings.calendarSelectLabel')}
                      </label>

                      {calendarListEntry?.status === 'loading' ? (
                        <div className="cedar-settings__calendar-picker-status" aria-busy="true">
                          <span className="cedar-settings__guest-note">
                            {t('settings.calendarSelectLoading')}
                          </span>
                        </div>
                      ) : calendarListEntry?.status === 'error' ? (
                        <div className="cedar-settings__calendar-picker-status">
                          <span className="cedar-settings__guest-note">
                            {t('settings.calendarSelectError')}
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            pill
                            onClick={() => void loadCalendarsForConnection(connection.id)}
                          >
                            {t('common.retry')}
                          </Button>
                        </div>
                      ) : calendarListEntry?.status === 'loaded' ? (
                        <div className="cedar-settings__select-wrap">
                          <select
                            id={selectId}
                            className="cedar-settings__select"
                            value={connection.externalCalendarId}
                            disabled={
                              isUpdatingCalendarThis || isSyncingThis || isDisconnectingThis
                            }
                            onChange={(event) => {
                              void handleSelectExternalCalendar(
                                connection,
                                event.currentTarget.value,
                              );
                            }}
                          >
                            {!hasCurrentOption ? (
                              <option value={connection.externalCalendarId}>
                                {connection.calendarName || connection.externalCalendarId}
                              </option>
                            ) : null}
                            {writableCalendars.map((calendarItem) => (
                              <option key={calendarItem.id} value={calendarItem.id}>
                                {calendarItem.primary
                                  ? `${calendarItem.summary} (${t('settings.calendarSelectPrimaryTag')})`
                                  : calendarItem.summary}
                              </option>
                            ))}
                          </select>
                          <ChevronDown
                            size={15}
                            strokeWidth={1.5}
                            aria-hidden="true"
                            className="cedar-settings__select-chevron"
                          />
                        </div>
                      ) : null}
                    </div>
                  ) : null}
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
          {isInstalled || (isAuthenticated && activePushCount > 0) ? (
            <div className="cedar-settings__card-badges">
              {isInstalled ? (
                <Badge
                  size="sm"
                  tone="neutral"
                  icon={<CheckCircle2 size={14} strokeWidth={1.5} />}
                  data-testid="settings-pwa-installed-badge"
                >
                  {copy.pwaInstalledBadge}
                </Badge>
              ) : null}
              {isAuthenticated && activePushCount > 0 ? (
                <Badge size="sm" tone="success">
                  {activePushCountLabel}
                </Badge>
              ) : null}
            </div>
          ) : null}
        </div>

        {canInstall && !isInstalled ? (
          <div className="cedar-settings__integration-item" data-testid="settings-pwa-install-row">
            <div className="cedar-settings__integration-info">
              <span className="cedar-settings__integration-name">{copy.pwaInstallTitle}</span>
              <p className="cedar-settings__control-desc">{copy.pwaInstallDescription}</p>
            </div>
            <div className="cedar-settings__integration-actions">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                pill
                leftIcon={<Download size={15} strokeWidth={1.5} />}
                loading={isPromptingInstall}
                loadingLabel={t('common.loading')}
                data-testid="settings-pwa-install-btn"
                onClick={() => void handleInstallPwa()}
              >
                {copy.pwaInstallButton}
              </Button>
            </div>
          </div>
        ) : null}

        {installFeedback !== null ? (
          <output
            data-testid="settings-pwa-install-feedback"
            className={
              installFeedback === 'accepted'
                ? 'cedar-settings__status-banner cedar-settings__status-banner--success'
                : 'cedar-settings__status-banner cedar-settings__status-banner--neutral'
            }
          >
            <CheckCircle2 size={15} strokeWidth={1.5} aria-hidden="true" />
            <span>
              {installFeedback === 'accepted'
                ? copy.pwaInstallAcceptedNotice
                : copy.pwaInstallDismissedNotice}
            </span>
          </output>
        ) : null}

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
            {showIosPwaPushGuide ? (
              <div className="cedar-settings__ios-push-guide" data-testid="ios-pwa-push-guide">
                <div className="cedar-settings__ios-push-guide-head">
                  <span className="cedar-settings__integration-name">
                    {t('settings.iosPushGuideTitle')}
                  </span>
                  <p className="cedar-settings__ios-push-guide-summary">
                    {t('settings.iosPushGuideCompact')}
                  </p>
                </div>
                <ol className="cedar-settings__ios-push-steps">
                  <li className="cedar-settings__ios-push-step">
                    <span className="cedar-settings__ios-push-step-icon" aria-hidden="true">
                      <Share size={15} strokeWidth={1.5} />
                    </span>
                    <span>{t('settings.iosPushGuideStep1')}</span>
                  </li>
                  <li className="cedar-settings__ios-push-step">
                    <span className="cedar-settings__ios-push-step-icon" aria-hidden="true">
                      <PlusSquare size={15} strokeWidth={1.5} />
                    </span>
                    <span>{t('settings.iosPushGuideStep2')}</span>
                  </li>
                </ol>
              </div>
            ) : (
              <div className="cedar-settings__integration-item">
                <div className="cedar-settings__integration-info">
                  <span className="cedar-settings__integration-name">{copy.pushRowTitle}</span>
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
            )}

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

            <div className="cedar-settings__digest-time-row">
              <label htmlFor={morningDigestTimeId} className="cedar-settings__time-label">
                {t('settings.morningDigestTimeLabel')}
              </label>
              <input
                id={morningDigestTimeId}
                type="time"
                className="cedar-settings__time-input cedar-tabular"
                value={morningDigestTime}
                disabled={isUpdatingDigestTime}
                onChange={(event) => {
                  void handleMorningDigestTimeChange(event.currentTarget.value);
                }}
              />
            </div>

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
                <legend className="cedar-settings__field-legend">{copy.quietHoursTitle}</legend>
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
                      <DeferredTimePickerPopover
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
                      <DeferredTimePickerPopover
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
    </>
  );
}

export default SettingsPreferencesTab;
