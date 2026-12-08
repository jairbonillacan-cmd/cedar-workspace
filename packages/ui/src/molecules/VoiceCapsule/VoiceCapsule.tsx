import { ATTACHMENT_LIMITS } from '@cedar/domain/constants';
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
import {
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { cn } from '../../lib/cn';
import { resolveDefaultUiLocale } from '../../utils/default-locale';
import './VoiceCapsule.css';

export type VoiceCapsuleState =
  | 'idle'
  | 'recording'
  | 'paused'
  | 'recorded'
  | 'playing'
  | 'uploading'
  | 'error';

export type VoicePlaybackRate = 1 | 1.5 | 2;

const PLAYBACK_RATES: readonly VoicePlaybackRate[] = [1, 1.5, 2];
const KEYBOARD_SEEK_STEP_SECONDS = 5;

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
  seekLabel: string;
  playbackRateLabel: (rate: VoicePlaybackRate) => string;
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
  playbackRate?: VoicePlaybackRate;
  defaultPlaybackRate?: VoicePlaybackRate;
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
  onSeek?: (seconds: number) => void;
  onPlaybackRateChange?: (rate: VoicePlaybackRate) => void;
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
    seekLabel: 'Posición de reproducción',
    playbackRateLabel: (rate) => `Velocidad de reproducción ${rate}x`,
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
    seekLabel: 'Playback position',
    playbackRateLabel: (rate) => `Playback speed ${rate}x`,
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
  playbackRate,
  defaultPlaybackRate = 1,
  maxDurationSeconds = ATTACHMENT_LIMITS.MAX_VOICE_SECONDS,
  warningThresholdSeconds = 30,
  levels,
  audioUrl,
  renderAudioElement,
  locale,
  errorMessage,
  disabled = false,
  onStart,
  onPause,
  onResume,
  onStop,
  onPlayToggle,
  onSeek,
  onPlaybackRateChange,
  onDiscard,
  labels: labelOverrides,
  className,
  ...rest
}: VoiceCapsuleProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveformRef = useRef<HTMLDivElement | null>(null);
  const scrubbingRef = useRef<{ pointerId: number } | null>(null);
  const pointerSeekHandledRef = useRef(false);

  const [isScrubbing, setIsScrubbing] = useState(false);
  const [internalPlaybackSeconds, setInternalPlaybackSeconds] = useState(0);
  const [hasInternalPlayback, setHasInternalPlayback] = useState(false);
  const [internalPlaybackRate, setInternalPlaybackRate] =
    useState<VoicePlaybackRate>(defaultPlaybackRate);

  const resolvedLocale = locale ?? resolveDefaultUiLocale();
  const defaultLabels =
    DEFAULT_LABELS_BY_LOCALE[resolvedLocale] ?? DEFAULT_LABELS_BY_LOCALE[DEFAULT_LOCALE];
  const labels: VoiceCapsuleLabels = {
    ...defaultLabels,
    ...labelOverrides,
  };
  const shouldRenderAudioElement = renderAudioElement ?? onPlayToggle === undefined;
  const resolvedPlaybackRate = playbackRate ?? internalPlaybackRate;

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
  const canScrub =
    isPlaybackState && !disabled && clampedDuration > 0 && Boolean(audioUrl || onSeek);
  const canControlPlaybackRate = Boolean(audioUrl || onPlaybackRateChange);

  useEffect(() => {
    if (!isPlaybackState) {
      setInternalPlaybackSeconds(0);
      setHasInternalPlayback(false);
    }
  }, [isPlaybackState]);

  useEffect(() => {
    if (!canScrub) {
      scrubbingRef.current = null;
      setIsScrubbing(false);
    }
  }, [canScrub]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = resolvedPlaybackRate;
    }
  }, [resolvedPlaybackRate]);

  const clampedPlayback =
    playbackSeconds !== undefined
      ? clampSeconds(playbackSeconds, clampedDuration)
      : hasInternalPlayback
        ? clampSeconds(internalPlaybackSeconds, clampedDuration)
        : undefined;

  const sliderValueNow = clampedPlayback ?? 0;

  const applySeek = (rawSeconds: number) => {
    if (!canScrub) {
      return;
    }
    const nextSeconds = Math.min(clampedDuration, Math.max(0, Math.round(rawSeconds)));
    if (audioRef.current) {
      audioRef.current.currentTime = nextSeconds;
    }
    if (playbackSeconds === undefined) {
      setInternalPlaybackSeconds(nextSeconds);
      setHasInternalPlayback(true);
    }
    onSeek?.(nextSeconds);
  };

  const seekFromClientX = (clientX: number) => {
    const rect = waveformRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || clampedDuration <= 0) {
      return;
    }
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    applySeek(ratio * clampedDuration);
  };

  const handleWaveformPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!canScrub || (event.pointerType === 'mouse' && event.button !== 0)) {
      return;
    }
    const pointerId = event.pointerId ?? 0;
    scrubbingRef.current = { pointerId };
    pointerSeekHandledRef.current = true;
    setIsScrubbing(true);
    event.currentTarget.setPointerCapture?.(pointerId);
    seekFromClientX(event.clientX);
  };

  const handleWaveformPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const pointerId = event.pointerId ?? 0;
    if (!scrubbingRef.current || scrubbingRef.current.pointerId !== pointerId) {
      return;
    }
    seekFromClientX(event.clientX);
  };

  const handleWaveformPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const pointerId = event.pointerId ?? 0;
    if (!scrubbingRef.current || scrubbingRef.current.pointerId !== pointerId) {
      return;
    }
    scrubbingRef.current = null;
    setIsScrubbing(false);
    if (event.currentTarget.hasPointerCapture?.(pointerId)) {
      event.currentTarget.releasePointerCapture(pointerId);
    }
  };

  const handleWaveformClick = (event: MouseEvent<HTMLDivElement>) => {
    if (pointerSeekHandledRef.current) {
      pointerSeekHandledRef.current = false;
      return;
    }
    if (!canScrub) {
      return;
    }
    seekFromClientX(event.clientX);
  };

  const handleWaveformKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!canScrub) {
      return;
    }
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        event.preventDefault();
        applySeek(sliderValueNow + KEYBOARD_SEEK_STEP_SECONDS);
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        event.preventDefault();
        applySeek(sliderValueNow - KEYBOARD_SEEK_STEP_SECONDS);
        break;
      case 'Home':
        event.preventDefault();
        applySeek(0);
        break;
      case 'End':
        event.preventDefault();
        applySeek(clampedDuration);
        break;
      default:
        break;
    }
  };

  const handleCyclePlaybackRate = () => {
    if (disabled || !canControlPlaybackRate) {
      return;
    }
    const currentIndex = PLAYBACK_RATES.indexOf(resolvedPlaybackRate);
    const nextRate = PLAYBACK_RATES[(currentIndex + 1) % PLAYBACK_RATES.length] ?? 1;
    if (playbackRate === undefined) {
      setInternalPlaybackRate(nextRate);
    }
    if (audioRef.current) {
      audioRef.current.playbackRate = nextRate;
    }
    onPlaybackRateChange?.(nextRate);
  };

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

            {canScrub ? (
              <div
                ref={waveformRef}
                role="slider"
                tabIndex={0}
                aria-label={labels.seekLabel}
                aria-valuemin={0}
                aria-valuemax={clampedDuration}
                aria-valuenow={sliderValueNow}
                aria-valuetext={`${formatDuration(sliderValueNow)} / ${formatDuration(clampedDuration)}`}
                data-scrubbable="true"
                data-scrubbing={isScrubbing ? 'true' : undefined}
                className="cedar-voice-capsule__waveform cedar-voice-capsule__waveform--scrubbable"
                onPointerDown={handleWaveformPointerDown}
                onPointerMove={handleWaveformPointerMove}
                onPointerUp={handleWaveformPointerEnd}
                onPointerCancel={handleWaveformPointerEnd}
                onClick={handleWaveformClick}
                onKeyDown={handleWaveformKeyDown}
              >
                {rawBars.map((level, index) => {
                  const barProgress = (index + 1) / rawBars.length;
                  const isPlayed = playedRatio > 0 && barProgress <= playedRatio;
                  return (
                    <span
                      key={`bar-${index}-${rawBars.length}`}
                      aria-hidden="true"
                      className="cedar-voice-capsule__bar"
                      data-played={isPlayed ? 'true' : undefined}
                      style={{ transform: `scaleY(${clampBarLevel(level)})` }}
                    />
                  );
                })}
              </div>
            ) : (
              <div className="cedar-voice-capsule__waveform" aria-hidden="true">
                {rawBars.map((level, index) => {
                  const barProgress = (index + 1) / rawBars.length;
                  const isPlayed = playedRatio > 0 && barProgress <= playedRatio;
                  return (
                    <span
                      key={`bar-${index}-${rawBars.length}`}
                      aria-hidden="true"
                      className="cedar-voice-capsule__bar"
                      data-played={isPlayed ? 'true' : undefined}
                      style={{ transform: `scaleY(${clampBarLevel(level)})` }}
                    />
                  );
                })}
              </div>
            )}

            <span className="cedar-voice-capsule__timer">
              {primaryTime}
              <span className="cedar-voice-capsule__timer-sep" aria-hidden="true">
                {' / '}
              </span>
              {secondaryTime}
            </span>

            {canControlPlaybackRate || onDiscard ? (
              <div className="cedar-voice-capsule__controls">
                {canControlPlaybackRate ? (
                  <button
                    type="button"
                    className="cedar-voice-capsule__rate"
                    data-active={resolvedPlaybackRate !== 1 ? 'true' : undefined}
                    aria-label={labels.playbackRateLabel(resolvedPlaybackRate)}
                    disabled={disabled}
                    onClick={handleCyclePlaybackRate}
                  >
                    {`${resolvedPlaybackRate}x`}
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
            ) : null}

            {audioUrl && shouldRenderAudioElement ? (
              <audio
                ref={(node) => {
                  audioRef.current = node;
                  if (node) {
                    node.playbackRate = resolvedPlaybackRate;
                  }
                }}
                src={audioUrl}
                preload="metadata"
                hidden
                onTimeUpdate={(event) => {
                  if (playbackSeconds === undefined && !scrubbingRef.current) {
                    setInternalPlaybackSeconds(
                      clampSeconds(event.currentTarget.currentTime, clampedDuration),
                    );
                    setHasInternalPlayback(true);
                  }
                }}
              >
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
