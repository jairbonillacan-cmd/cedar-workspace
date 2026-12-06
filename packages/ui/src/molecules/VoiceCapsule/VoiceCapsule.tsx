import { ATTACHMENT_LIMITS } from '@cedar/domain';
import { DEFAULT_LOCALE, type SupportedLocale, formatDuration } from '@cedar/i18n';
import {
  AlertCircle,
  LoaderCircle,
  Mic,
  Pause,
  Play,
  RotateCcw,
  Square,
  Trash2,
} from 'lucide-react';
import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '../../lib/cn';
import './VoiceCapsule.css';

export type VoiceCapsuleState =
  | 'idle'
  | 'recording'
  | 'paused'
  | 'recorded'
  | 'playing'
  | 'uploading'
  | 'error';

export interface VoiceCapsuleLabels {
  regionLabel: string;
  startRecording: string;
  pauseRecording: string;
  resumeRecording: string;
  stopRecording: string;
  playRecording: string;
  pausePlayback: string;
  discardRecording: string;
  retryRecording: string;
  idleLabel: string;
  recordingStatus: string;
  pausedStatus: string;
  recordedStatus: string;
  playingStatus: string;
  uploadingStatus: string;
  errorStatus: string;
  warningRemaining: (remainingSeconds: number) => string;
  limitReached: string;
}

export interface VoiceCapsuleProps extends Omit<ComponentPropsWithoutRef<'section'>, 'children'> {
  state: VoiceCapsuleState;
  durationSeconds?: number;
  playbackSeconds?: number;
  maxDurationSeconds?: number;
  warningThresholdSeconds?: number;
  levels?: readonly number[];
  audioUrl?: string;
  /**
   * Controls whether VoiceCapsule renders its own hidden `<audio>` element for `audioUrl`.
   * Defaults to `true` only when `onPlayToggle` is not externally controlled.
   */
  renderAudioElement?: boolean;
  locale?: SupportedLocale;
  errorMessage?: string;
  disabled?: boolean;
  onStart?: () => void;
  onPause?: () => void;
  onResume?: () => void;
  onStop?: () => void;
  onPlayToggle?: () => void;
  onDiscard?: () => void;
  labels?: Partial<VoiceCapsuleLabels>;
}

const DEFAULT_IDLE_BARS: readonly number[] = [
  0.18, 0.24, 0.2, 0.3, 0.22, 0.28, 0.18, 0.26, 0.22, 0.3, 0.24, 0.2, 0.26, 0.22, 0.28, 0.2, 0.24,
  0.18, 0.24, 0.2,
];

const DEFAULT_ACTIVE_BARS: readonly number[] = [
  0.26, 0.45, 0.34, 0.68, 0.52, 0.84, 0.62, 0.38, 0.74, 0.9, 0.58, 0.42, 0.78, 0.64, 0.48, 0.82,
  0.54, 0.36, 0.6, 0.32,
];

const DEFAULT_LABELS_BY_LOCALE: Record<SupportedLocale, VoiceCapsuleLabels> = {
  es: {
    regionLabel: 'Cápsula de voz',
    startRecording: 'Grabar nota de voz',
    pauseRecording: 'Pausar grabación',
    resumeRecording: 'Reanudar grabación',
    stopRecording: 'Detener grabación',
    playRecording: 'Reproducir grabación',
    pausePlayback: 'Pausar reproducción',
    discardRecording: 'Descartar grabación',
    retryRecording: 'Reintentar grabación',
    idleLabel: 'Nota de voz',
    recordingStatus: 'Grabando',
    pausedStatus: 'En pausa',
    recordedStatus: 'Grabación lista',
    playingStatus: 'Reproduciendo',
    uploadingStatus: 'Subiendo…',
    errorStatus: 'No se pudo procesar el audio',
    warningRemaining: (remainingSeconds) => `Quedan ${remainingSeconds} s`,
    limitReached: 'Límite de 5 minutos alcanzado',
  },
  en: {
    regionLabel: 'Voice capsule',
    startRecording: 'Record voice note',
    pauseRecording: 'Pause recording',
    resumeRecording: 'Resume recording',
    stopRecording: 'Stop recording',
    playRecording: 'Play recording',
    pausePlayback: 'Pause playback',
    discardRecording: 'Discard recording',
    retryRecording: 'Retry recording',
    idleLabel: 'Voice note',
    recordingStatus: 'Recording',
    pausedStatus: 'Paused',
    recordedStatus: 'Recording ready',
    playingStatus: 'Playing',
    uploadingStatus: 'Uploading…',
    errorStatus: 'Could not process audio',
    warningRemaining: (remainingSeconds) => `${remainingSeconds} s left`,
    limitReached: '5-minute limit reached',
  },
};

function clampBarLevel(value: number): number {
  if (!Number.isFinite(value)) {
    return 0.16;
  }
  return Math.min(1, Math.max(0.14, value));
}

function clampSeconds(value: number, max: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.min(max, Math.floor(value));
}

function buildAnnouncement(
  state: VoiceCapsuleState,
  isWarning: boolean,
  remainingSeconds: number,
  warningThresholdSeconds: number,
  labels: VoiceCapsuleLabels,
  errorMessage?: string,
): string {
  switch (state) {
    case 'idle':
      return '';
    case 'recording':
      if (isWarning) {
        return remainingSeconds <= 0
          ? `${labels.recordingStatus}. ${labels.limitReached}.`
          : `${labels.recordingStatus}. ${labels.warningRemaining(warningThresholdSeconds)}.`;
      }
      return labels.recordingStatus;
    case 'paused':
      return labels.pausedStatus;
    case 'recorded':
      return labels.recordedStatus;
    case 'playing':
      return labels.playingStatus;
    case 'uploading':
      return labels.uploadingStatus;
    case 'error':
      return errorMessage ?? labels.errorStatus;
  }
}

export function VoiceCapsule({
  state,
  durationSeconds = 0,
  playbackSeconds,
  maxDurationSeconds = ATTACHMENT_LIMITS.MAX_VOICE_SECONDS,
  warningThresholdSeconds = 30,
  levels,
  audioUrl,
  renderAudioElement,
  locale = DEFAULT_LOCALE,
  errorMessage,
  disabled = false,
  onStart,
  onPause,
  onResume,
  onStop,
  onPlayToggle,
  onDiscard,
  labels: labelOverrides,
  className,
  ...rest
}: VoiceCapsuleProps) {
  const defaultLabels =
    DEFAULT_LABELS_BY_LOCALE[locale] ?? DEFAULT_LABELS_BY_LOCALE[DEFAULT_LOCALE];
  const labels: VoiceCapsuleLabels = {
    ...defaultLabels,
    ...labelOverrides,
  };
  const shouldRenderAudioElement = renderAudioElement ?? onPlayToggle === undefined;

  const safeMaxSeconds =
    Number.isFinite(maxDurationSeconds) && maxDurationSeconds > 0
      ? Math.floor(maxDurationSeconds)
      : ATTACHMENT_LIMITS.MAX_VOICE_SECONDS;
  const clampedDuration = clampSeconds(durationSeconds, safeMaxSeconds);
  const remainingSeconds = Math.max(0, safeMaxSeconds - clampedDuration);
  const isNearCap =
    (state === 'recording' || state === 'paused') &&
    clampedDuration > 0 &&
    remainingSeconds <= warningThresholdSeconds;

  const isPlaybackState = state === 'recorded' || state === 'playing';
  const clampedPlayback =
    playbackSeconds !== undefined ? clampSeconds(playbackSeconds, clampedDuration) : undefined;

  const primaryTime =
    isPlaybackState && clampedPlayback !== undefined
      ? formatDuration(clampedPlayback)
      : formatDuration(clampedDuration);
  const secondaryTime =
    isPlaybackState && clampedPlayback !== undefined && clampedDuration > 0
      ? formatDuration(clampedDuration)
      : formatDuration(safeMaxSeconds);

  const rawBars =
    levels && levels.length > 0
      ? levels
      : state === 'idle' || state === 'error'
        ? DEFAULT_IDLE_BARS
        : DEFAULT_ACTIVE_BARS;

  const playedRatio =
    isPlaybackState && clampedPlayback !== undefined && clampedDuration > 0
      ? Math.min(1, Math.max(0, clampedPlayback / clampedDuration))
      : state === 'playing'
        ? 1
        : 0;

  const announcement = buildAnnouncement(
    state,
    isNearCap,
    remainingSeconds,
    warningThresholdSeconds,
    labels,
    errorMessage,
  );

  const warningCopy =
    remainingSeconds <= 0 ? labels.limitReached : labels.warningRemaining(remainingSeconds);

  return (
    <section
      aria-label={labels.regionLabel}
      data-state={state}
      data-warning={isNearCap ? 'true' : undefined}
      data-has-audio={audioUrl ? 'true' : undefined}
      className={cn('cedar-voice-capsule', state === 'error' && 'cedar-shake', className)}
      {...rest}
    >
      <div className="cedar-voice-capsule__row">
        {state === 'idle' ? (
          <>
            <button
              type="button"
              className="cedar-voice-capsule__btn cedar-voice-capsule__btn--primary"
              aria-label={labels.startRecording}
              disabled={disabled}
              onClick={onStart}
            >
              <Mic size={16} strokeWidth={1.5} aria-hidden="true" />
            </button>

            <span className="cedar-voice-capsule__label-text">{labels.idleLabel}</span>

            <div className="cedar-voice-capsule__waveform" aria-hidden="true">
              {rawBars.map((level, index) => (
                <span
                  key={`bar-${index}-${rawBars.length}`}
                  className="cedar-voice-capsule__bar"
                  style={{ transform: `scaleY(${clampBarLevel(level)})` }}
                />
              ))}
            </div>

            <span className="cedar-voice-capsule__timer">
              {primaryTime}
              <span className="cedar-voice-capsule__timer-sep" aria-hidden="true">
                {' / '}
              </span>
              {secondaryTime}
            </span>
          </>
        ) : null}

        {state === 'recording' || state === 'paused' ? (
          <>
            <span className="cedar-voice-capsule__status">
              <span className="cedar-voice-capsule__dot" aria-hidden="true" />
              <span>{state === 'recording' ? labels.recordingStatus : labels.pausedStatus}</span>
            </span>

            <div className="cedar-voice-capsule__waveform" aria-hidden="true">
              {rawBars.map((level, index) => (
                <span
                  key={`bar-${index}-${rawBars.length}`}
                  className="cedar-voice-capsule__bar"
                  style={{ transform: `scaleY(${clampBarLevel(level)})` }}
                />
              ))}
            </div>

            <span className="cedar-voice-capsule__timer">
              {primaryTime}
              <span className="cedar-voice-capsule__timer-sep" aria-hidden="true">
                {' / '}
              </span>
              {secondaryTime}
            </span>

            <div className="cedar-voice-capsule__controls">
              {state === 'recording' ? (
                <button
                  type="button"
                  className="cedar-voice-capsule__btn"
                  aria-label={labels.pauseRecording}
                  disabled={disabled}
                  onClick={onPause}
                >
                  <Pause size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  className="cedar-voice-capsule__btn"
                  aria-label={labels.resumeRecording}
                  disabled={disabled}
                  onClick={onResume}
                >
                  <Mic size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
              )}

              <button
                type="button"
                className="cedar-voice-capsule__btn cedar-voice-capsule__btn--accent"
                aria-label={labels.stopRecording}
                disabled={disabled}
                onClick={onStop}
              >
                <Square size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>

              {onDiscard ? (
                <button
                  type="button"
                  className="cedar-voice-capsule__btn cedar-voice-capsule__btn--danger"
                  aria-label={labels.discardRecording}
                  disabled={disabled}
                  onClick={onDiscard}
                >
                  <Trash2 size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </>
        ) : null}

        {isPlaybackState ? (
          <>
            <button
              type="button"
              className="cedar-voice-capsule__btn cedar-voice-capsule__btn--primary"
              aria-label={state === 'playing' ? labels.pausePlayback : labels.playRecording}
              aria-pressed={state === 'playing'}
              disabled={disabled}
              onClick={onPlayToggle}
            >
              <span
                className="cedar-voice-capsule__icon-swap"
                data-active={state === 'playing' ? 'pause' : 'play'}
                aria-hidden="true"
              >
                <span className="cedar-voice-capsule__icon-slot" data-icon="play">
                  <Play size={15} strokeWidth={1.5} aria-hidden="true" />
                </span>
                <span className="cedar-voice-capsule__icon-slot" data-icon="pause">
                  <Pause size={15} strokeWidth={1.5} aria-hidden="true" />
                </span>
              </span>
            </button>

            <div className="cedar-voice-capsule__waveform" aria-hidden="true">
              {rawBars.map((level, index) => {
                const barProgress = (index + 1) / rawBars.length;
                const isPlayed = playedRatio > 0 && barProgress <= playedRatio;
                return (
                  <span
                    key={`bar-${index}-${rawBars.length}`}
                    className="cedar-voice-capsule__bar"
                    data-played={isPlayed ? 'true' : undefined}
                    style={{ transform: `scaleY(${clampBarLevel(level)})` }}
                  />
                );
              })}
            </div>

            <span className="cedar-voice-capsule__timer">
              {primaryTime}
              <span className="cedar-voice-capsule__timer-sep" aria-hidden="true">
                {' / '}
              </span>
              {secondaryTime}
            </span>

            {onDiscard ? (
              <div className="cedar-voice-capsule__controls">
                <button
                  type="button"
                  className="cedar-voice-capsule__btn cedar-voice-capsule__btn--danger"
                  aria-label={labels.discardRecording}
                  disabled={disabled}
                  onClick={onDiscard}
                >
                  <Trash2 size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </div>
            ) : null}

            {audioUrl && shouldRenderAudioElement ? (
              <audio src={audioUrl} preload="metadata" hidden>
                <track kind="captions" />
              </audio>
            ) : null}
          </>
        ) : null}

        {state === 'uploading' ? (
          <>
            <span className="cedar-voice-capsule__status">
              <LoaderCircle
                size={16}
                strokeWidth={1.5}
                className="cedar-voice-capsule__spinner"
                aria-hidden="true"
              />
              <span className="cedar-shimmer-text" data-text={labels.uploadingStatus}>
                {labels.uploadingStatus}
              </span>
            </span>

            <div className="cedar-voice-capsule__waveform" aria-hidden="true">
              {rawBars.map((level, index) => (
                <span
                  key={`bar-${index}-${rawBars.length}`}
                  className="cedar-voice-capsule__bar"
                  style={{ transform: `scaleY(${clampBarLevel(level)})` }}
                />
              ))}
            </div>

            <span className="cedar-voice-capsule__timer">
              {primaryTime}
              <span className="cedar-voice-capsule__timer-sep" aria-hidden="true">
                {' / '}
              </span>
              {secondaryTime}
            </span>
          </>
        ) : null}

        {state === 'error' ? (
          <>
            <div className="cedar-voice-capsule__error-body">
              <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
              <span className="cedar-voice-capsule__error-text">
                {errorMessage ?? labels.errorStatus}
              </span>
            </div>

            <div className="cedar-voice-capsule__controls">
              {onStart ? (
                <button
                  type="button"
                  className="cedar-voice-capsule__btn"
                  aria-label={labels.retryRecording}
                  disabled={disabled}
                  onClick={onStart}
                >
                  <RotateCcw size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
              ) : null}

              {onDiscard ? (
                <button
                  type="button"
                  className="cedar-voice-capsule__btn cedar-voice-capsule__btn--danger"
                  aria-label={labels.discardRecording}
                  disabled={disabled}
                  onClick={onDiscard}
                >
                  <Trash2 size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </>
        ) : null}
      </div>

      {isNearCap ? (
        <div className="cedar-voice-capsule__meta-row">
          <span className="cedar-voice-capsule__warning">
            <AlertCircle size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>{warningCopy}</span>
          </span>
        </div>
      ) : null}

      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </output>
    </section>
  );
}
