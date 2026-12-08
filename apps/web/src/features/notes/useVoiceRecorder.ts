import { ATTACHMENT_LIMITS } from '@cedar/domain/constants';
import type { SupportedLocale } from '@cedar/i18n';
import { useCallback, useEffect, useRef, useState } from 'react';

export type VoiceRecorderStatus = 'idle' | 'recording' | 'paused' | 'recorded' | 'error';

export type VoiceRecorderErrorCode =
  | 'UNSUPPORTED'
  | 'PERMISSION_DENIED'
  | 'NO_MICROPHONE'
  | 'RECORDING_FAILED';

export interface VoiceRecorderError {
  readonly code: VoiceRecorderErrorCode;
  readonly message: string;
}

export interface VoiceRecordingResult {
  readonly blob: Blob;
  readonly mimeType: string;
  readonly durationSeconds: number;
  readonly fileName: string;
}

export interface MediaRecorderLike {
  readonly state: RecordingState;
  readonly mimeType: string;
  ondataavailable: ((event: BlobEvent) => void) | null;
  onstop: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  start: (timeslice?: number) => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
}

export interface MediaRecorderConstructorLike {
  new (stream: MediaStream, options?: MediaRecorderOptions): MediaRecorderLike;
  isTypeSupported?: (mimeType: string) => boolean;
}

export interface UseVoiceRecorderOptions {
  readonly locale?: SupportedLocale;
  readonly maxDurationSeconds?: number;
  readonly warningThresholdSeconds?: number;
  readonly onComplete?: (recording: VoiceRecordingResult) => void;
  readonly onLimitReached?: (recording: VoiceRecordingResult) => void;
  readonly onError?: (error: VoiceRecorderError) => void;
  readonly mediaDevices?: Pick<MediaDevices, 'getUserMedia'> | null;
  readonly mediaRecorderCtor?: MediaRecorderConstructorLike | null;
}

export interface UseVoiceRecorderResult {
  readonly status: VoiceRecorderStatus;
  readonly durationSeconds: number;
  readonly remainingSeconds: number;
  readonly isWarning: boolean;
  readonly limitReached: boolean;
  readonly levels: readonly number[];
  readonly recording: VoiceRecordingResult | null;
  readonly error: VoiceRecorderError | null;
  readonly isSupported: boolean;
  readonly start: () => Promise<boolean>;
  readonly pause: () => void;
  readonly resume: () => void;
  readonly stop: () => Promise<VoiceRecordingResult | null>;
  readonly discard: () => void;
}

export const VOICE_MIME_PREFERENCE: readonly string[] = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

export const VOICE_WAVEFORM_BARS = 24;

const IDLE_LEVELS: readonly number[] = Array.from({ length: VOICE_WAVEFORM_BARS }, (_, idx) =>
  Number((0.16 + ((idx * 7) % 5) * 0.03).toFixed(2)),
);

const TIMER_TICK_MS = 200;

export function pickSupportedVoiceMimeType(
  isTypeSupported?: (mimeType: string) => boolean,
): string {
  const checker =
    isTypeSupported ??
    (typeof globalThis.MediaRecorder !== 'undefined' &&
    typeof globalThis.MediaRecorder.isTypeSupported === 'function'
      ? (mime: string) => globalThis.MediaRecorder.isTypeSupported(mime)
      : undefined);

  if (!checker) {
    return 'audio/webm';
  }

  for (const candidate of VOICE_MIME_PREFERENCE) {
    try {
      if (checker(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore browser quirks when probing unsupported codec strings.
    }
  }

  return 'audio/webm';
}

function extensionForAudioMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('mp4') || lower.includes('aac') || lower.includes('m4a')) {
    return '.m4a';
  }
  if (lower.includes('ogg')) {
    return '.ogg';
  }
  return '.webm';
}

export function buildVoiceFileName(mimeType: string, locale: SupportedLocale = 'es'): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const prefix = locale === 'en' ? 'voice-note' : 'nota-voz';
  return `${prefix}-${stamp}${extensionForAudioMime(mimeType)}`;
}

const VOICE_RECORDER_ERROR_MESSAGES: Readonly<
  Record<SupportedLocale, Readonly<Record<VoiceRecorderErrorCode, string>>>
> = {
  es: {
    UNSUPPORTED: 'Este navegador no admite grabación de audio',
    PERMISSION_DENIED: 'Permiso de micrófono denegado',
    NO_MICROPHONE: 'No se encontró un micrófono disponible',
    RECORDING_FAILED: 'No se pudo completar la grabación de audio',
  },
  en: {
    UNSUPPORTED: 'This browser does not support audio recording',
    PERMISSION_DENIED: 'Microphone permission denied',
    NO_MICROPHONE: 'No available microphone was found',
    RECORDING_FAILED: 'Could not complete audio recording',
  },
};

export function getVoiceRecorderErrorMessage(
  code: VoiceRecorderErrorCode,
  locale: SupportedLocale = 'es',
): string {
  return VOICE_RECORDER_ERROR_MESSAGES[locale][code];
}

function mapMediaError(err: unknown, locale: SupportedLocale): VoiceRecorderError {
  if (err && typeof err === 'object' && 'name' in err) {
    const name = String((err as { name: unknown }).name);
    if (
      name === 'NotAllowedError' ||
      name === 'PermissionDeniedError' ||
      name === 'SecurityError'
    ) {
      return {
        code: 'PERMISSION_DENIED',
        message: getVoiceRecorderErrorMessage('PERMISSION_DENIED', locale),
      };
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return {
        code: 'NO_MICROPHONE',
        message: getVoiceRecorderErrorMessage('NO_MICROPHONE', locale),
      };
    }
  }

  return {
    code: 'RECORDING_FAILED',
    message: getVoiceRecorderErrorMessage('RECORDING_FAILED', locale),
  };
}

function prefersReducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'true') {
    return true;
  }
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function getAudioContextConstructor(): (new () => AudioContext) | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as Window & {
    webkitAudioContext?: new () => AudioContext;
  };
  return window.AudioContext ?? win.webkitAudioContext ?? null;
}

export function useVoiceRecorder(options: UseVoiceRecorderOptions = {}): UseVoiceRecorderResult {
  const maxDurationSeconds = Math.max(
    1,
    Math.floor(options.maxDurationSeconds ?? ATTACHMENT_LIMITS.MAX_VOICE_SECONDS),
  );
  const warningThresholdSeconds = Math.max(0, Math.floor(options.warningThresholdSeconds ?? 30));

  const [status, setStatus] = useState<VoiceRecorderStatus>('idle');
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [limitReached, setLimitReached] = useState(false);
  const [levels, setLevels] = useState<readonly number[]>(IDLE_LEVELS);
  const [recording, setRecording] = useState<VoiceRecordingResult | null>(null);
  const [error, setError] = useState<VoiceRecorderError | null>(null);

  const onCompleteRef = useRef(options.onComplete);
  onCompleteRef.current = options.onComplete;
  const onLimitReachedRef = useRef(options.onLimitReached);
  onLimitReachedRef.current = options.onLimitReached;
  const onErrorRef = useRef(options.onError);
  onErrorRef.current = options.onError;
  const localeRef = useRef<SupportedLocale>(options.locale ?? 'es');
  localeRef.current = options.locale ?? 'es';
  const mediaDevicesRef = useRef(options.mediaDevices);
  mediaDevicesRef.current = options.mediaDevices;
  const mediaRecorderCtorRef = useRef(options.mediaRecorderCtor);
  mediaRecorderCtorRef.current = options.mediaRecorderCtor;

  const mountedRef = useRef(true);
  const startRequestIdRef = useRef(0);
  const recorderRef = useRef<MediaRecorderLike | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mimeTypeRef = useRef<string>('audio/webm');
  const accumulatedMsRef = useRef(0);
  const segmentStartedAtRef = useRef<number | null>(null);
  const timerIdRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const discardingRef = useRef(false);
  const autoStoppedRef = useRef(false);
  const pendingStopResolverRef = useRef<((value: VoiceRecordingResult | null) => void) | null>(
    null,
  );

  const resolvedMediaDevices =
    options.mediaDevices !== undefined
      ? options.mediaDevices
      : typeof navigator !== 'undefined'
        ? (navigator.mediaDevices ?? null)
        : null;
  const resolvedRecorderCtor =
    options.mediaRecorderCtor !== undefined
      ? options.mediaRecorderCtor
      : typeof globalThis.MediaRecorder !== 'undefined'
        ? (globalThis.MediaRecorder as unknown as MediaRecorderConstructorLike)
        : null;

  const isSupported = Boolean(
    resolvedMediaDevices &&
      typeof resolvedMediaDevices.getUserMedia === 'function' &&
      resolvedRecorderCtor,
  );

  const getElapsedMs = useCallback((): number => {
    const running =
      segmentStartedAtRef.current !== null ? Date.now() - segmentStartedAtRef.current : 0;
    return accumulatedMsRef.current + Math.max(0, running);
  }, []);

  const stopTimer = useCallback(() => {
    if (timerIdRef.current !== null) {
      clearInterval(timerIdRef.current);
      timerIdRef.current = null;
    }
  }, []);

  const stopMeter = useCallback(() => {
    if (rafIdRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafIdRef.current);
    }
    rafIdRef.current = null;
    analyserRef.current = null;

    const ctx = audioContextRef.current;
    audioContextRef.current = null;
    if (ctx && typeof ctx.close === 'function') {
      void ctx.close().catch(() => undefined);
    }
  }, []);

  const stopStreamTracks = useCallback(() => {
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream && typeof stream.getTracks === 'function') {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track teardown errors.
        }
      }
    }
  }, []);

  const cleanupResources = useCallback(() => {
    stopTimer();
    stopMeter();
    stopStreamTracks();
    recorderRef.current = null;
    segmentStartedAtRef.current = null;
  }, [stopMeter, stopStreamTracks, stopTimer]);

  const startMeter = useCallback((stream: MediaStream) => {
    if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
      return;
    }

    const AudioCtx = getAudioContextConstructor();
    if (!AudioCtx) {
      return;
    }

    try {
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);

      audioContextRef.current = ctx;
      analyserRef.current = analyser;

      const frequencyData = new Uint8Array(analyser.frequencyBinCount);
      const METER_SAMPLE_INTERVAL_MS = 75;
      let lastMeterSampleAt = 0;

      const sampleFrame = (timestamp: number) => {
        if (!mountedRef.current || analyserRef.current !== analyser) {
          return;
        }
        const activeRecorder = recorderRef.current;
        if (
          activeRecorder &&
          activeRecorder.state === 'recording' &&
          timestamp - lastMeterSampleAt >= METER_SAMPLE_INTERVAL_MS
        ) {
          lastMeterSampleAt = timestamp;
          analyser.getByteFrequencyData(frequencyData);
          const binStep = Math.max(1, Math.floor(frequencyData.length / VOICE_WAVEFORM_BARS));
          const nextBars: number[] = [];
          for (let i = 0; i < VOICE_WAVEFORM_BARS; i += 1) {
            const startBin = i * binStep;
            let sum = 0;
            let count = 0;
            for (let j = 0; j < binStep && startBin + j < frequencyData.length; j += 1) {
              sum += frequencyData[startBin + j] ?? 0;
              count += 1;
            }
            const normalized = count > 0 ? sum / count / 255 : 0;
            nextBars.push(Math.min(1, Math.max(0.14, Number(normalized.toFixed(2)))));
          }
          setLevels(nextBars);
        }
        rafIdRef.current = requestAnimationFrame(sampleFrame);
      };

      rafIdRef.current = requestAnimationFrame(sampleFrame);
    } catch {
      // Optional visual metering: audio capture still proceeds if Web Audio fails.
    }
  }, []);

  const stop = useCallback(async (): Promise<VoiceRecordingResult | null> => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') {
      return recording;
    }

    if (segmentStartedAtRef.current !== null) {
      accumulatedMsRef.current += Math.max(0, Date.now() - segmentStartedAtRef.current);
      segmentStartedAtRef.current = null;
    }
    stopTimer();

    return new Promise<VoiceRecordingResult | null>((resolve) => {
      pendingStopResolverRef.current = resolve;
      try {
        recorder.stop();
      } catch {
        pendingStopResolverRef.current = null;
        cleanupResources();
        resolve(null);
      }
    });
  }, [cleanupResources, recording, stopTimer]);

  const start = useCallback(async (): Promise<boolean> => {
    const devices =
      mediaDevicesRef.current !== undefined
        ? mediaDevicesRef.current
        : typeof navigator !== 'undefined'
          ? (navigator.mediaDevices ?? null)
          : null;
    const RecorderCtor =
      mediaRecorderCtorRef.current !== undefined
        ? mediaRecorderCtorRef.current
        : typeof globalThis.MediaRecorder !== 'undefined'
          ? (globalThis.MediaRecorder as unknown as MediaRecorderConstructorLike)
          : null;

    if (!devices || typeof devices.getUserMedia !== 'function' || !RecorderCtor) {
      const unsupportedError: VoiceRecorderError = {
        code: 'UNSUPPORTED',
        message: getVoiceRecorderErrorMessage('UNSUPPORTED', localeRef.current),
      };
      setError(unsupportedError);
      setStatus('error');
      onErrorRef.current?.(unsupportedError);
      return false;
    }

    cleanupResources();
    const requestId = ++startRequestIdRef.current;
    chunksRef.current = [];
    accumulatedMsRef.current = 0;
    discardingRef.current = false;
    autoStoppedRef.current = false;
    setError(null);
    setRecording(null);
    setDurationSeconds(0);
    setLimitReached(false);
    setLevels(IDLE_LEVELS);

    let stream: MediaStream;
    try {
      stream = await devices.getUserMedia({ audio: true });
    } catch (err) {
      if (startRequestIdRef.current !== requestId) {
        return false;
      }
      const mapped = mapMediaError(err, localeRef.current);
      if (mountedRef.current) {
        setError(mapped);
        setStatus('error');
        onErrorRef.current?.(mapped);
      }
      return false;
    }

    if (!mountedRef.current || startRequestIdRef.current !== requestId) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return false;
    }

    streamRef.current = stream;
    const chosenMime = pickSupportedVoiceMimeType(
      typeof RecorderCtor.isTypeSupported === 'function'
        ? (mime) => RecorderCtor.isTypeSupported?.(mime) ?? false
        : undefined,
    );

    let recorder: MediaRecorderLike;
    try {
      recorder = new RecorderCtor(stream, chosenMime ? { mimeType: chosenMime } : undefined);
    } catch {
      try {
        recorder = new RecorderCtor(stream);
      } catch (err) {
        stopStreamTracks();
        const mapped = mapMediaError(err, localeRef.current);
        setError(mapped);
        setStatus('error');
        onErrorRef.current?.(mapped);
        return false;
      }
    }

    mimeTypeRef.current = recorder.mimeType || chosenMime || 'audio/webm';
    recorderRef.current = recorder;

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        chunksRef.current.push(event.data);
      }
    };

    recorder.onerror = () => {
      const recError: VoiceRecorderError = {
        code: 'RECORDING_FAILED',
        message: getVoiceRecorderErrorMessage('RECORDING_FAILED', localeRef.current),
      };
      cleanupResources();
      if (pendingStopResolverRef.current) {
        pendingStopResolverRef.current(null);
        pendingStopResolverRef.current = null;
      }
      if (mountedRef.current) {
        setError(recError);
        setStatus('error');
        onErrorRef.current?.(recError);
      }
    };

    recorder.onstop = () => {
      const wasDiscarded = discardingRef.current;
      const hitCap = autoStoppedRef.current;
      const elapsedSeconds = Math.min(
        maxDurationSeconds,
        Math.max(1, Math.round(getElapsedMs() / 1000)),
      );
      const finalMime = recorder.mimeType || mimeTypeRef.current || 'audio/webm';
      const chunks = chunksRef.current;
      chunksRef.current = [];
      cleanupResources();

      if (wasDiscarded) {
        if (pendingStopResolverRef.current) {
          pendingStopResolverRef.current(null);
          pendingStopResolverRef.current = null;
        }
        return;
      }

      const blob = new Blob(chunks, { type: finalMime });
      const result: VoiceRecordingResult = {
        blob,
        mimeType: finalMime,
        durationSeconds: elapsedSeconds,
        fileName: buildVoiceFileName(finalMime, localeRef.current),
      };

      if (mountedRef.current) {
        setDurationSeconds(elapsedSeconds);
        setRecording(result);
        setStatus('recorded');
        if (hitCap) {
          setLimitReached(true);
          onLimitReachedRef.current?.(result);
        }
        onCompleteRef.current?.(result);
      }

      if (pendingStopResolverRef.current) {
        pendingStopResolverRef.current(result);
        pendingStopResolverRef.current = null;
      }
    };

    try {
      recorder.start(250);
    } catch (err) {
      cleanupResources();
      const mapped = mapMediaError(err, localeRef.current);
      setError(mapped);
      setStatus('error');
      onErrorRef.current?.(mapped);
      return false;
    }

    segmentStartedAtRef.current = Date.now();
    setStatus('recording');
    startMeter(stream);

    timerIdRef.current = setInterval(() => {
      if (!mountedRef.current) {
        return;
      }
      const elapsedSec = Math.floor(getElapsedMs() / 1000);
      const clamped = Math.min(maxDurationSeconds, elapsedSec);
      setDurationSeconds(clamped);

      if (elapsedSec >= maxDurationSeconds) {
        autoStoppedRef.current = true;
        setLimitReached(true);
        void stop();
      }
    }, TIMER_TICK_MS);

    return true;
  }, [cleanupResources, getElapsedMs, maxDurationSeconds, startMeter, stop, stopStreamTracks]);

  const pause = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== 'recording') {
      return;
    }
    try {
      recorder.pause();
      if (segmentStartedAtRef.current !== null) {
        accumulatedMsRef.current += Math.max(0, Date.now() - segmentStartedAtRef.current);
        segmentStartedAtRef.current = null;
      }
      setDurationSeconds(Math.min(maxDurationSeconds, Math.floor(accumulatedMsRef.current / 1000)));
      setStatus('paused');
    } catch {
      // Ignore unsupported pause transitions.
    }
  }, [maxDurationSeconds]);

  const resume = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== 'paused') {
      return;
    }
    try {
      recorder.resume();
      segmentStartedAtRef.current = Date.now();
      setStatus('recording');
    } catch {
      // Ignore unsupported resume transitions.
    }
  }, []);

  const discard = useCallback(() => {
    discardingRef.current = true;
    autoStoppedRef.current = false;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Proceed with cleanup.
      }
    }
    cleanupResources();
    chunksRef.current = [];
    accumulatedMsRef.current = 0;
    setRecording(null);
    setError(null);
    setDurationSeconds(0);
    setLimitReached(false);
    setLevels(IDLE_LEVELS);
    setStatus('idle');
  }, [cleanupResources]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      discardingRef.current = true;
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Ignore teardown errors on unmount.
        }
      }
      cleanupResources();
    };
  }, [cleanupResources]);

  const remainingSeconds = Math.max(0, maxDurationSeconds - durationSeconds);
  const isWarning =
    (status === 'recording' || status === 'paused') &&
    durationSeconds > 0 &&
    remainingSeconds <= warningThresholdSeconds;

  return {
    status,
    durationSeconds,
    remainingSeconds,
    isWarning,
    limitReached,
    levels,
    recording,
    error,
    isSupported,
    start,
    pause,
    resume,
    stop,
    discard,
  };
}
