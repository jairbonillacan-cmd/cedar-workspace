import { ATTACHMENT_LIMITS } from '@cedar/domain/constants';
import type { SupportedLocale } from '@cedar/i18n';
import {
  VoiceCapsule,
  type VoiceCapsuleLabels,
  type VoiceCapsuleState,
  type VoicePlaybackRate,
} from '@cedar/ui';
import { type ReactNode, memo, useCallback, useEffect, useRef, useState } from 'react';
import type { NoteEditorNotice } from './NoteEditor';
import type { WorkspaceAttachment } from './useNotesWorkspace';
import {
  type UseVoiceRecorderOptions,
  type VoiceRecordingResult,
  getVoiceRecorderErrorMessage,
  useVoiceRecorder,
} from './useVoiceRecorder';

const VOICE_CAPSULE_LABELS: Readonly<Record<SupportedLocale, VoiceCapsuleLabels>> = {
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
    playbackRateLabel: (rate) => `Velocidad ${rate}x`,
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
    warningRemaining: (remainingSeconds) => `${remainingSeconds} s remaining`,
    limitReached: '5-minute limit reached',
  },
};

function safePauseAudio(audioEl: HTMLAudioElement | null, resetTime = false): void {
  if (!audioEl) {
    return;
  }
  try {
    if (!audioEl.paused) {
      audioEl.pause();
    }
    if (resetTime && audioEl.currentTime !== 0) {
      audioEl.currentTime = 0;
    }
  } catch {
    // Ignore unsupported HTMLMediaElement methods in non-media test environments.
  }
}

export interface VoicePlayRequest {
  readonly attachmentId: string;
  readonly seq: number;
}

export interface NoteVoiceDockProps {
  readonly noteId: string | null;
  readonly locale: SupportedLocale;
  readonly activeAudioAttachment: WorkspaceAttachment | null;
  readonly audioAttachmentCount: number;
  readonly voiceRecorderOptions?: Partial<UseVoiceRecorderOptions>;
  readonly autoStartSeq: number;
  readonly stopRequestSeq: number;
  readonly playRequest: VoicePlayRequest | null;
  readonly resetPlaybackSeq: number;
  readonly recordingCancelledNotice: string;
  readonly onEnsureNoteId: () => string;
  readonly onRecordingComplete: (recording: VoiceRecordingResult) => void;
  readonly onRecordingActiveChange: (active: boolean) => void;
  readonly onRemoveAudioAttachment: (attachment: WorkspaceAttachment) => void;
  readonly onVoiceLimitWarning?: () => void;
  readonly onNotify?: (notice: NoteEditorNotice) => void;
  readonly onClose: () => void;
}

export const NoteVoiceDock = memo(function NoteVoiceDock({
  noteId,
  locale,
  activeAudioAttachment,
  audioAttachmentCount,
  voiceRecorderOptions,
  autoStartSeq,
  stopRequestSeq,
  playRequest,
  resetPlaybackSeq,
  recordingCancelledNotice,
  onEnsureNoteId,
  onRecordingComplete,
  onRecordingActiveChange,
  onRemoveAudioAttachment,
  onVoiceLimitWarning,
  onNotify,
  onClose,
}: NoteVoiceDockProps): ReactNode {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [playbackSeconds, setPlaybackSeconds] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<VoicePlaybackRate>(1);
  const playbackRateRef = useRef<VoicePlaybackRate>(playbackRate);
  playbackRateRef.current = playbackRate;

  const warningNotifiedRef = useRef(false);
  const pendingAutoPlayIdRef = useRef<string | null>(null);
  const handledAutoStartSeqRef = useRef(0);
  const handledStopSeqRef = useRef(stopRequestSeq);
  const handledPlayReqSeqRef = useRef(0);
  const handledResetSeqRef = useRef(resetPlaybackSeq);
  const previousNoteIdRef = useRef<string | null>(noteId);

  const voiceRecorder = useVoiceRecorder({
    ...voiceRecorderOptions,
    locale,
    onComplete: (result) => {
      voiceRecorderOptions?.onComplete?.(result);
      onRecordingComplete(result);
    },
  });

  const {
    status: voiceStatus,
    isWarning: voiceIsWarning,
    start: startVoice,
    stop: stopVoice,
    discard: discardVoice,
  } = voiceRecorder;

  const isRecordingOrPaused = voiceStatus === 'recording' || voiceStatus === 'paused';

  useEffect(() => {
    onRecordingActiveChange(isRecordingOrPaused);
  }, [isRecordingOrPaused, onRecordingActiveChange]);

  useEffect(() => {
    return () => {
      safePauseAudio(audioRef.current, true);
      onRecordingActiveChange(false);
    };
  }, [onRecordingActiveChange]);

  // Honor start recording signal from toolbar Mic button (including first-mount lazy start)
  useEffect(() => {
    if (autoStartSeq > handledAutoStartSeqRef.current) {
      handledAutoStartSeqRef.current = autoStartSeq;
      void startVoice();
    }
  }, [autoStartSeq, startVoice]);

  // Honor stop recording signal from toolbar Mic button while recording/paused
  useEffect(() => {
    if (stopRequestSeq > handledStopSeqRef.current) {
      handledStopSeqRef.current = stopRequestSeq;
      if (voiceStatus === 'recording' || voiceStatus === 'paused') {
        void stopVoice();
      }
    }
  }, [stopRequestSeq, stopVoice, voiceStatus]);

  // Reset audio playback if NoteEditor removes the currently active audio attachment
  useEffect(() => {
    if (resetPlaybackSeq > handledResetSeqRef.current) {
      handledResetSeqRef.current = resetPlaybackSeq;
      pendingAutoPlayIdRef.current = null;
      safePauseAudio(audioRef.current, true);
      setIsPlayingAudio(false);
      setPlaybackSeconds(0);
    }
  }, [resetPlaybackSeq]);

  // Notify caller once when recording crosses 4:30 warning threshold
  useEffect(() => {
    if (voiceIsWarning && !warningNotifiedRef.current) {
      warningNotifiedRef.current = true;
      onVoiceLimitWarning?.();
    } else if (!voiceIsWarning && voiceStatus === 'idle') {
      warningNotifiedRef.current = false;
    }
  }, [onVoiceLimitWarning, voiceIsWarning, voiceStatus]);

  // Reset playback and recorder state only when switching away from an existing note
  useEffect(() => {
    const prevId = previousNoteIdRef.current;
    if (prevId !== noteId) {
      previousNoteIdRef.current = noteId;
      if (prevId !== null) {
        pendingAutoPlayIdRef.current = null;
        safePauseAudio(audioRef.current, true);
        setIsPlayingAudio(false);
        setPlaybackSeconds(0);
        if (voiceStatus === 'recording' || voiceStatus === 'paused') {
          discardVoice();
        }
      }
    }
  }, [discardVoice, noteId, voiceStatus]);

  // Handle play/pause toggle triggered by clicking an audio AttachmentCard
  useEffect(() => {
    if (!playRequest || playRequest.seq <= handledPlayReqSeqRef.current) {
      return;
    }
    handledPlayReqSeqRef.current = playRequest.seq;
    if (voiceStatus === 'recorded') {
      discardVoice();
    }
    const audioEl = audioRef.current;
    if (
      audioEl &&
      activeAudioAttachment?.id === playRequest.attachmentId &&
      activeAudioAttachment.contentUrl
    ) {
      if (isPlayingAudio) {
        safePauseAudio(audioEl);
        setIsPlayingAudio(false);
      } else {
        audioEl.playbackRate = playbackRateRef.current;
        void audioEl
          .play()
          .then(() => setIsPlayingAudio(true))
          .catch(() => setIsPlayingAudio(false));
      }
    } else {
      pendingAutoPlayIdRef.current = playRequest.attachmentId;
    }
  }, [activeAudioAttachment, discardVoice, isPlayingAudio, playRequest, voiceStatus]);

  // Sync playbackRate onto the external <audio> element whenever playback speed changes
  useEffect(() => {
    const audioEl = audioRef.current;
    if (audioEl) {
      audioEl.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  // Wire audio playback events cleanly
  useEffect(() => {
    const audioEl = audioRef.current;
    if (!audioEl) {
      return;
    }

    audioEl.playbackRate = playbackRateRef.current;

    const handleLoadedMetadata = () => {
      audioEl.playbackRate = playbackRateRef.current;
    };
    const handleTimeUpdate = () => {
      setPlaybackSeconds(Math.floor(audioEl.currentTime || 0));
    };
    const handleEnded = () => {
      setIsPlayingAudio(false);
      setPlaybackSeconds(0);
    };
    const handlePause = () => {
      setIsPlayingAudio(false);
    };
    const handlePlay = () => {
      audioEl.playbackRate = playbackRateRef.current;
      setIsPlayingAudio(true);
    };

    audioEl.addEventListener('loadedmetadata', handleLoadedMetadata);
    audioEl.addEventListener('timeupdate', handleTimeUpdate);
    audioEl.addEventListener('ended', handleEnded);
    audioEl.addEventListener('pause', handlePause);
    audioEl.addEventListener('play', handlePlay);

    if (
      activeAudioAttachment !== null &&
      pendingAutoPlayIdRef.current === activeAudioAttachment.id &&
      activeAudioAttachment.contentUrl
    ) {
      pendingAutoPlayIdRef.current = null;
      audioEl.playbackRate = playbackRateRef.current;
      void audioEl
        .play()
        .then(() => setIsPlayingAudio(true))
        .catch(() => setIsPlayingAudio(false));
    }

    return () => {
      audioEl.removeEventListener('loadedmetadata', handleLoadedMetadata);
      audioEl.removeEventListener('timeupdate', handleTimeUpdate);
      audioEl.removeEventListener('ended', handleEnded);
      audioEl.removeEventListener('pause', handlePause);
      audioEl.removeEventListener('play', handlePlay);
    };
  }, [activeAudioAttachment]);

  const handleSeekAudio = useCallback((nextSeconds: number) => {
    if (audioRef.current) {
      try {
        audioRef.current.currentTime = nextSeconds;
      } catch {
        // Ignore unsupported HTMLMediaElement currentTime assignment in non-media environments.
      }
    }
    setPlaybackSeconds(nextSeconds);
  }, []);

  const handleTogglePlayAudio = useCallback(async () => {
    const audioEl = audioRef.current;
    if (!audioEl || !activeAudioAttachment?.contentUrl) {
      return;
    }

    if (isPlayingAudio) {
      safePauseAudio(audioEl);
      setIsPlayingAudio(false);
      return;
    }

    try {
      audioEl.playbackRate = playbackRateRef.current;
      await audioEl.play();
      setIsPlayingAudio(true);
    } catch {
      setIsPlayingAudio(false);
    }
  }, [activeAudioAttachment?.contentUrl, isPlayingAudio]);

  const isRecorderActive =
    voiceRecorder.status === 'recording' ||
    voiceRecorder.status === 'paused' ||
    voiceRecorder.status === 'error';

  let capsuleState: VoiceCapsuleState = 'idle';
  let capsuleDuration = voiceRecorder.durationSeconds;
  let capsuleAudioUrl: string | undefined;

  if (voiceRecorder.status === 'recording') {
    capsuleState = 'recording';
  } else if (voiceRecorder.status === 'paused') {
    capsuleState = 'paused';
  } else if (voiceRecorder.status === 'error') {
    capsuleState = 'error';
  } else if (activeAudioAttachment !== null) {
    capsuleAudioUrl = activeAudioAttachment.contentUrl;
    capsuleDuration = activeAudioAttachment.durationSeconds ?? voiceRecorder.durationSeconds;
    if (activeAudioAttachment.status === 'uploading') {
      capsuleState = 'uploading';
    } else {
      capsuleState = isPlayingAudio ? 'playing' : 'recorded';
    }
  } else if (voiceRecorder.status === 'recorded') {
    capsuleState = 'recorded';
  }

  return (
    <div className="cedar-notes-editor__voice-slot cedar-flow-in">
      <VoiceCapsule
        state={capsuleState}
        durationSeconds={capsuleDuration}
        playbackSeconds={
          capsuleState === 'playing' || capsuleState === 'recorded' ? playbackSeconds : undefined
        }
        playbackRate={playbackRate}
        maxDurationSeconds={ATTACHMENT_LIMITS.MAX_VOICE_SECONDS}
        levels={voiceRecorder.levels}
        audioUrl={undefined}
        data-has-audio={capsuleAudioUrl ? 'true' : undefined}
        labels={VOICE_CAPSULE_LABELS[locale]}
        errorMessage={
          voiceRecorder.error
            ? getVoiceRecorderErrorMessage(voiceRecorder.error.code, locale)
            : undefined
        }
        onStart={() => {
          onEnsureNoteId();
          void voiceRecorder.start();
        }}
        onPause={voiceRecorder.pause}
        onResume={voiceRecorder.resume}
        onStop={() => void voiceRecorder.stop()}
        onPlayToggle={() => void handleTogglePlayAudio()}
        onSeek={capsuleAudioUrl ? handleSeekAudio : undefined}
        onPlaybackRateChange={capsuleAudioUrl ? setPlaybackRate : undefined}
        onDiscard={() => {
          if (isRecorderActive) {
            const hadAudioDuration = voiceRecorder.durationSeconds > 0;
            voiceRecorder.discard();
            if (hadAudioDuration) {
              onNotify?.({
                tone: 'neutral',
                title: recordingCancelledNotice,
              });
            }
            if (activeAudioAttachment === null) {
              onClose();
            }
          } else if (activeAudioAttachment !== null && noteId) {
            safePauseAudio(audioRef.current, true);
            setIsPlayingAudio(false);
            setPlaybackSeconds(0);
            onRemoveAudioAttachment(activeAudioAttachment);
            if (audioAttachmentCount <= 1) {
              onClose();
            }
          } else {
            onClose();
          }
        }}
      />
      {capsuleAudioUrl ? (
        <audio
          ref={audioRef}
          src={capsuleAudioUrl}
          preload="metadata"
          hidden
          onLoadedMetadata={(event) => {
            event.currentTarget.playbackRate = playbackRateRef.current;
          }}
        >
          <track kind="captions" />
        </audio>
      ) : null}
    </div>
  );
});
