import type { Meta, StoryObj } from '@storybook/react';
import { useEffect, useState } from 'react';
import { VoiceCapsule, type VoiceCapsuleState, type VoicePlaybackRate } from './VoiceCapsule';

const SAMPLE_LEVELS = [
  0.22, 0.42, 0.35, 0.72, 0.64, 0.88, 0.56, 0.34, 0.78, 0.94, 0.62, 0.46, 0.82, 0.58, 0.4, 0.76,
  0.52, 0.3, 0.64, 0.38,
];

const meta = {
  title: 'Molecules/VoiceCapsule',
  component: VoiceCapsule,
  tags: ['autodocs'],
  parameters: {
    layout: 'padded',
  },
  argTypes: {
    state: {
      control: 'select',
      options: ['idle', 'recording', 'paused', 'recorded', 'playing', 'uploading', 'error'],
    },
    durationSeconds: {
      control: { type: 'number', min: 0, max: 300, step: 1 },
    },
    maxDurationSeconds: {
      control: { type: 'number', min: 30, max: 600, step: 30 },
    },
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: '30rem', width: '100%' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof VoiceCapsule>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Idle: Story = {
  args: {
    state: 'idle',
    durationSeconds: 0,
    onStart: () => undefined,
  },
};

export const Recording: Story = {
  args: {
    state: 'recording',
    durationSeconds: 83,
    levels: SAMPLE_LEVELS,
    onPause: () => undefined,
    onStop: () => undefined,
    onDiscard: () => undefined,
  },
};

export const RecordingNearLimit: Story = {
  args: {
    state: 'recording',
    durationSeconds: 278,
    maxDurationSeconds: 300,
    levels: SAMPLE_LEVELS,
    onPause: () => undefined,
    onStop: () => undefined,
    onDiscard: () => undefined,
  },
};

export const Paused: Story = {
  args: {
    state: 'paused',
    durationSeconds: 124,
    levels: SAMPLE_LEVELS,
    onResume: () => undefined,
    onStop: () => undefined,
    onDiscard: () => undefined,
  },
};

export const Recorded: Story = {
  args: {
    state: 'recorded',
    durationSeconds: 95,
    playbackSeconds: 0,
    levels: SAMPLE_LEVELS,
    onPlayToggle: () => undefined,
    onDiscard: () => undefined,
  },
};

export const Playing: Story = {
  args: {
    state: 'playing',
    durationSeconds: 95,
    playbackSeconds: 42,
    levels: SAMPLE_LEVELS,
    onPlayToggle: () => undefined,
    onDiscard: () => undefined,
  },
};

export const Uploading: Story = {
  args: {
    state: 'uploading',
    durationSeconds: 95,
    levels: SAMPLE_LEVELS,
  },
};

export const ErrorState: Story = {
  args: {
    state: 'error',
    errorMessage: 'Permiso de micrófono denegado. Revisa los ajustes del navegador.',
    onStart: () => undefined,
    onDiscard: () => undefined,
  },
};

export const Disabled: Story = {
  args: {
    state: 'idle',
    disabled: true,
    onStart: () => undefined,
  },
};

function InteractiveVoiceCapsuleDemo() {
  const [state, setState] = useState<VoiceCapsuleState>('idle');
  const [duration, setDuration] = useState(0);
  const [playback, setPlayback] = useState(0);
  const [levels, setLevels] = useState<number[]>(SAMPLE_LEVELS);

  useEffect(() => {
    if (state !== 'recording') {
      return;
    }

    const timer = window.setInterval(() => {
      setDuration((prev) => {
        if (prev >= 300) {
          setState('recorded');
          return 300;
        }
        return prev + 1;
      });
      setLevels((prev) => {
        const nextLevel = 0.2 + ((Math.sin(Date.now() / 190) + 1) / 2) * 0.72;
        return [...prev.slice(1), Number(nextLevel.toFixed(2))];
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [state]);

  useEffect(() => {
    if (state !== 'playing') {
      return;
    }

    const timer = window.setInterval(() => {
      setPlayback((prev) => {
        if (prev >= duration) {
          setState('recorded');
          return 0;
        }
        return prev + 1;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [state, duration]);

  return (
    <VoiceCapsule
      state={state}
      durationSeconds={duration}
      playbackSeconds={state === 'recorded' || state === 'playing' ? playback : undefined}
      levels={levels}
      onStart={() => {
        setDuration(0);
        setPlayback(0);
        setState('recording');
      }}
      onPause={() => setState('paused')}
      onResume={() => setState('recording')}
      onStop={() => {
        setPlayback(0);
        setState('recorded');
      }}
      onPlayToggle={() => setState((prev) => (prev === 'playing' ? 'recorded' : 'playing'))}
      onDiscard={() => {
        setDuration(0);
        setPlayback(0);
        setState('idle');
      }}
    />
  );
}

export const Interactive: Story = {
  args: {
    state: 'idle',
  },
  render: () => <InteractiveVoiceCapsuleDemo />,
};

function PlaybackSpeedAndScrubberDemo() {
  const durationSeconds = 115;
  const [state, setState] = useState<'recorded' | 'playing'>('playing');
  const [playbackSeconds, setPlaybackSeconds] = useState(38);
  const [playbackRate, setPlaybackRate] = useState<VoicePlaybackRate>(1.5);

  useEffect(() => {
    if (state !== 'playing') {
      return;
    }

    const stepMs = Math.max(250, Math.round(1000 / playbackRate));
    const timer = window.setInterval(() => {
      setPlaybackSeconds((prev) => {
        if (prev >= durationSeconds) {
          setState('recorded');
          return 0;
        }
        return prev + 1;
      });
    }, stepMs);

    return () => window.clearInterval(timer);
  }, [state, playbackRate]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <VoiceCapsule
        state={state}
        durationSeconds={durationSeconds}
        playbackSeconds={playbackSeconds}
        playbackRate={playbackRate}
        levels={SAMPLE_LEVELS}
        onPlayToggle={() => setState((prev) => (prev === 'playing' ? 'recorded' : 'playing'))}
        onSeek={(nextSeconds) => setPlaybackSeconds(nextSeconds)}
        onPlaybackRateChange={(nextRate) => setPlaybackRate(nextRate)}
        onDiscard={() => {
          setState('recorded');
          setPlaybackSeconds(0);
          setPlaybackRate(1);
        }}
      />
      <p
        className="tabular-nums"
        style={{
          margin: 0,
          fontFamily: 'var(--font-mono)',
          fontSize: 'var(--text-xs)',
          color: 'var(--text-secondary)',
        }}
      >
        Posición: {playbackSeconds}s / {durationSeconds}s · Velocidad: {playbackRate}x
      </p>
    </div>
  );
}

export const PlaybackSpeedAndScrubber: Story = {
  args: {
    state: 'playing',
    durationSeconds: 115,
    playbackSeconds: 38,
    playbackRate: 1.5,
  },
  render: () => <PlaybackSpeedAndScrubberDemo />,
};

export const ThemeComparison: Story = {
  args: {
    state: 'recording',
  },
  decorators: [],
  render: () => (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(18rem, 1fr))',
        gap: 'var(--space-4)',
      }}
    >
      <div
        data-theme="light"
        style={{
          padding: 'var(--space-5)',
          borderRadius: 'var(--radius-xl)',
          backgroundColor: 'var(--bg-canvas)',
          border: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--space-3)',
        }}
      >
        <VoiceCapsule
          state="recording"
          durationSeconds={64}
          levels={SAMPLE_LEVELS}
          onPause={() => undefined}
          onStop={() => undefined}
        />
        <VoiceCapsule
          state="playing"
          durationSeconds={95}
          playbackSeconds={36}
          levels={SAMPLE_LEVELS}
          onPlayToggle={() => undefined}
          onDiscard={() => undefined}
        />
      </div>
      <div
        data-theme="dark"
        style={{
          padding: 'var(--space-5)',
          borderRadius: 'var(--radius-xl)',
          backgroundColor: 'var(--bg-canvas)',
          border: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--space-3)',
        }}
      >
        <VoiceCapsule
          state="recording"
          durationSeconds={278}
          levels={SAMPLE_LEVELS}
          onPause={() => undefined}
          onStop={() => undefined}
        />
        <VoiceCapsule state="uploading" durationSeconds={95} levels={SAMPLE_LEVELS} />
      </div>
    </div>
  ),
};
