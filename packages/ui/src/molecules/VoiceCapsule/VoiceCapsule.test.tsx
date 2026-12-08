import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { VoiceCapsule } from './VoiceCapsule';

describe('VoiceCapsule', () => {
  it('renders idle state with region landmark, formatted timer, and start control', () => {
    const onStart = vi.fn();
    render(<VoiceCapsule state="idle" onStart={onStart} />);

    const region = screen.getByRole('region', { name: 'Cápsula de voz' });
    expect(region).toHaveAttribute('data-state', 'idle');
    expect(region).toHaveTextContent('00:00 / 05:00');

    const startBtn = screen.getByRole('button', { name: 'Grabar nota de voz' });
    fireEvent.click(startBtn);
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('renders live GPU-composited scaleY waveform bars and recording controls', () => {
    const onPause = vi.fn();
    const onStop = vi.fn();
    const onDiscard = vi.fn();
    const levels = [0.25, 0.85, 0.5];

    const { container } = render(
      <VoiceCapsule
        state="recording"
        durationSeconds={75}
        levels={levels}
        onPause={onPause}
        onStop={onStop}
        onDiscard={onDiscard}
      />,
    );

    expect(screen.getByRole('region')).toHaveTextContent('01:15 / 05:00');
    expect(screen.getByRole('status')).toHaveTextContent('Grabando');

    const bars = container.querySelectorAll<HTMLElement>('.cedar-voice-capsule__bar');
    expect(bars).toHaveLength(3);
    expect(bars[0]?.style.transform).toBe('scaleY(0.25)');
    expect(bars[1]?.style.transform).toBe('scaleY(0.85)');
    expect(bars[2]?.style.transform).toBe('scaleY(0.5)');

    fireEvent.click(screen.getByRole('button', { name: 'Pausar grabación' }));
    fireEvent.click(screen.getByRole('button', { name: 'Detener grabación' }));
    fireEvent.click(screen.getByRole('button', { name: 'Descartar grabación' }));

    expect(onPause).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  it('shows subtle remaining-time warning in the final 30 seconds before the 5-minute cap', () => {
    render(<VoiceCapsule state="recording" durationSeconds={275} maxDurationSeconds={300} />);

    const region = screen.getByRole('region');
    expect(region).toHaveAttribute('data-warning', 'true');
    expect(screen.getByText('Quedan 25 s')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Grabando. Quedan 30 s.');
  });

  it('supports paused state resume control', () => {
    const onResume = vi.fn();
    const onStop = vi.fn();

    render(
      <VoiceCapsule state="paused" durationSeconds={45} onResume={onResume} onStop={onStop} />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('En pausa');
    fireEvent.click(screen.getByRole('button', { name: 'Reanudar grabación' }));
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it('toggles playback cleanly in recorded and playing states and omits duplicate audio when externally controlled', () => {
    const onPlayToggle = vi.fn();
    const { container, rerender } = render(
      <VoiceCapsule
        state="recorded"
        durationSeconds={90}
        playbackSeconds={0}
        audioUrl="blob:voice-clip"
        onPlayToggle={onPlayToggle}
      />,
    );

    const region = screen.getByRole('region');
    expect(region).toHaveAttribute('data-has-audio', 'true');
    expect(container.querySelector('audio')).toBeNull();

    const playBtn = screen.getByRole('button', { name: 'Reproducir grabación' });
    expect(playBtn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(playBtn);
    expect(onPlayToggle).toHaveBeenCalledTimes(1);

    rerender(
      <VoiceCapsule
        state="playing"
        durationSeconds={90}
        playbackSeconds={30}
        audioUrl="blob:voice-clip"
        renderAudioElement
        onPlayToggle={onPlayToggle}
      />,
    );

    const pauseBtn = screen.getByRole('button', { name: 'Pausar reproducción' });
    expect(pauseBtn).toHaveAttribute('aria-pressed', 'true');
    expect(container.querySelector('audio')).toHaveAttribute('src', 'blob:voice-clip');
    expect(screen.getByRole('region')).toHaveTextContent('00:30 / 01:30');
    expect(screen.getByRole('status')).toHaveTextContent('Reproduciendo');
  });

  it('renders uploading and error states with accessible announcements and recovery controls', () => {
    const onStart = vi.fn();
    const onDiscard = vi.fn();
    const { rerender } = render(<VoiceCapsule state="uploading" durationSeconds={62} />);

    expect(screen.getByRole('status')).toHaveTextContent('Subiendo…');

    rerender(
      <VoiceCapsule
        state="error"
        errorMessage="Micrófono no disponible"
        onStart={onStart}
        onDiscard={onDiscard}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Micrófono no disponible');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar grabación' }));
    fireEvent.click(screen.getByRole('button', { name: 'Descartar grabación' }));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  it('clamps extreme durations and waveform levels safely and disables buttons when disabled', () => {
    const onStart = vi.fn();
    const { container, rerender } = render(
      <VoiceCapsule state="idle" disabled onStart={onStart} />,
    );

    const startBtn = screen.getByRole('button', { name: 'Grabar nota de voz' });
    expect(startBtn).toBeDisabled();
    fireEvent.click(startBtn);
    expect(onStart).not.toHaveBeenCalled();

    rerender(
      <VoiceCapsule
        state="recording"
        durationSeconds={999}
        maxDurationSeconds={300}
        levels={[-0.5, Number.NaN, 2.5]}
      />,
    );

    expect(screen.getByRole('region')).toHaveTextContent('05:00 / 05:00');
    expect(screen.getByText('Límite de 5 minutos alcanzado')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Grabando. Límite de 5 minutos alcanzado.',
    );

    const bars = container.querySelectorAll<HTMLElement>('.cedar-voice-capsule__bar');
    expect(bars[0]?.style.transform).toBe('scaleY(0.14)');
    expect(bars[1]?.style.transform).toBe('scaleY(0.16)');
    expect(bars[2]?.style.transform).toBe('scaleY(1)');
  });

  it('uses localized English default labels when locale="en"', () => {
    const { rerender } = render(<VoiceCapsule state="idle" locale="en" onStart={vi.fn()} />);

    expect(screen.getByRole('region', { name: 'Voice capsule' })).toBeInTheDocument();
    expect(screen.getByText('Voice note')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record voice note' })).toBeInTheDocument();

    rerender(
      <VoiceCapsule
        state="recording"
        locale="en"
        durationSeconds={275}
        maxDurationSeconds={300}
        onPause={vi.fn()}
        onStop={vi.fn()}
        onDiscard={vi.fn()}
      />,
    );

    expect(screen.getByText('Recording')).toBeInTheDocument();
    expect(screen.getByText('25 s left')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause recording' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop recording' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discard recording' })).toBeInTheDocument();

    rerender(<VoiceCapsule state="uploading" locale="en" durationSeconds={40} />);
    expect(screen.getByRole('status')).toHaveTextContent('Uploading…');

    rerender(<VoiceCapsule state="error" locale="en" onStart={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Could not process audio');
    expect(screen.getByRole('button', { name: 'Retry recording' })).toBeInTheDocument();

    rerender(
      <VoiceCapsule
        state="recorded"
        locale="en"
        durationSeconds={60}
        playbackSeconds={15}
        onSeek={vi.fn()}
        onPlaybackRateChange={vi.fn()}
      />,
    );
    expect(screen.getByRole('slider', { name: 'Playback position' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Playback speed 1x' })).toBeInTheDocument();
  });

  it('supports scrubbing the waveform via click and keyboard arrows and syncs audio.currentTime', () => {
    const onSeek = vi.fn();
    const { container } = render(
      <VoiceCapsule
        state="recorded"
        durationSeconds={100}
        audioUrl="blob:voice-seek-clip"
        onSeek={onSeek}
      />,
    );

    const audio = container.querySelector('audio');
    expect(audio).not.toBeNull();

    const slider = screen.getByRole('slider', { name: 'Posición de reproducción' });
    expect(slider).toHaveAttribute('aria-valuemin', '0');
    expect(slider).toHaveAttribute('aria-valuemax', '100');
    expect(slider).toHaveAttribute('aria-valuenow', '0');

    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      right: 300,
      top: 0,
      bottom: 28,
      width: 200,
      height: 28,
      x: 100,
      y: 0,
      toJSON: () => ({}),
    });

    // Click at 50% of the waveform -> seeks to 50s
    fireEvent.click(slider, { clientX: 200 });
    expect(onSeek).toHaveBeenLastCalledWith(50);
    expect(slider).toHaveAttribute('aria-valuenow', '50');
    expect(audio?.currentTime).toBe(50);

    // ArrowRight seeks +5s -> 55s
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(onSeek).toHaveBeenLastCalledWith(55);
    expect(slider).toHaveAttribute('aria-valuenow', '55');
    expect(audio?.currentTime).toBe(55);

    // ArrowLeft seeks -5s -> 50s
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(onSeek).toHaveBeenLastCalledWith(50);
    expect(slider).toHaveAttribute('aria-valuenow', '50');
    expect(audio?.currentTime).toBe(50);

    // Home / End clamp to 0 and duration
    fireEvent.keyDown(slider, { key: 'End' });
    expect(onSeek).toHaveBeenLastCalledWith(100);
    expect(audio?.currentTime).toBe(100);

    fireEvent.keyDown(slider, { key: 'Home' });
    expect(onSeek).toHaveBeenLastCalledWith(0);
    expect(audio?.currentTime).toBe(0);
  });

  it('cycles playback rate pill 1x -> 1.5x -> 2x -> 1x and updates audio.playbackRate', () => {
    const onPlaybackRateChange = vi.fn();
    const { container } = render(
      <VoiceCapsule
        state="playing"
        durationSeconds={80}
        playbackSeconds={10}
        audioUrl="blob:voice-rate-clip"
        onPlaybackRateChange={onPlaybackRateChange}
      />,
    );

    const audio = container.querySelector('audio');
    expect(audio).not.toBeNull();
    expect(audio?.playbackRate).toBe(1);

    const rateButton = screen.getByRole('button', { name: 'Velocidad de reproducción 1x' });
    expect(rateButton).toHaveTextContent('1x');

    fireEvent.click(rateButton);
    expect(rateButton).toHaveTextContent('1.5x');
    expect(rateButton).toHaveAttribute('aria-label', 'Velocidad de reproducción 1.5x');
    expect(audio?.playbackRate).toBe(1.5);
    expect(onPlaybackRateChange).toHaveBeenLastCalledWith(1.5);

    fireEvent.click(rateButton);
    expect(rateButton).toHaveTextContent('2x');
    expect(rateButton).toHaveAttribute('aria-label', 'Velocidad de reproducción 2x');
    expect(audio?.playbackRate).toBe(2);
    expect(onPlaybackRateChange).toHaveBeenLastCalledWith(2);

    fireEvent.click(rateButton);
    expect(rateButton).toHaveTextContent('1x');
    expect(audio?.playbackRate).toBe(1);
    expect(onPlaybackRateChange).toHaveBeenLastCalledWith(1);
  });

  it('omits slider semantics and playback-rate pill when neither audioUrl nor callbacks are wired', () => {
    const { rerender } = render(
      <VoiceCapsule state="recorded" durationSeconds={60} playbackSeconds={10} />,
    );

    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Velocidad de reproducción/ }),
    ).not.toBeInTheDocument();

    // Also hides slider when duration is 0 even if onSeek is wired
    rerender(
      <VoiceCapsule
        state="recorded"
        durationSeconds={0}
        onSeek={vi.fn()}
        onPlaybackRateChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Velocidad de reproducción 1x' }),
    ).toBeInTheDocument();
  });

  it('enables slider scrubbing and playback-rate cycling when external callbacks are wired without audioUrl', () => {
    const onSeek = vi.fn();
    const onPlaybackRateChange = vi.fn();

    render(
      <VoiceCapsule
        state="playing"
        durationSeconds={80}
        playbackSeconds={20}
        playbackRate={1.5}
        onSeek={onSeek}
        onPlaybackRateChange={onPlaybackRateChange}
      />,
    );

    const slider = screen.getByRole('slider', { name: 'Posición de reproducción' });
    expect(slider).toHaveAttribute('data-scrubbable', 'true');
    expect(slider).toHaveAttribute('aria-valuenow', '20');

    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(onSeek).toHaveBeenCalledWith(25);

    const rateButton = screen.getByRole('button', { name: 'Velocidad de reproducción 1.5x' });
    expect(rateButton).toHaveTextContent('1.5x');
    fireEvent.click(rateButton);
    expect(onPlaybackRateChange).toHaveBeenCalledWith(2);
  });
});
