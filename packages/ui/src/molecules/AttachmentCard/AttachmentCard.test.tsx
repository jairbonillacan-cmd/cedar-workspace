import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AttachmentCard, type AttachmentCardStatus } from './AttachmentCard';

describe('AttachmentCard', () => {
  it('renders an image thumbnail with explicit dimensions, formatted size, and interactive actions', () => {
    const onOpen = vi.fn();
    const onRemove = vi.fn();

    render(
      <AttachmentCard
        kind="image"
        fileName="pizarra.webp"
        sizeBytes={1_572_864}
        status="processed"
        previewUrl="blob:preview-1"
        onOpen={onOpen}
        onRemove={onRemove}
      />,
    );

    const img = screen.getByRole('img', { name: 'Vista previa de pizarra.webp' });
    expect(img).toHaveAttribute('src', 'blob:preview-1');
    expect(img).toHaveAttribute('width', '44');
    expect(img).toHaveAttribute('height', '44');
    expect(screen.getByText('pizarra.webp')).toBeInTheDocument();
    expect(screen.getByText('1,5 MB')).toBeInTheDocument();
    expect(screen.getByText('Procesado')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Abrir pizarra.webp' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar pizarra.webp' }));

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('falls back gracefully when image thumbnail fails to load', () => {
    render(
      <AttachmentCard
        kind="image"
        fileName="roto.png"
        sizeBytes={512_000}
        previewUrl="blob:broken"
      />,
    );

    const img = screen.getByRole('img', { name: 'Vista previa de roto.png' });
    fireEvent.error(img);
    expect(screen.queryByRole('img', { name: 'Vista previa de roto.png' })).not.toBeInTheDocument();
  });

  it('renders PDF page count and audio duration using tabular-nums formatters', () => {
    const { rerender } = render(
      <AttachmentCard
        kind="pdf"
        fileName="especificacion.pdf"
        sizeBytes={2_097_152}
        pageCount={1}
        status="uploaded"
      />,
    );

    expect(screen.getByText('1 página')).toBeInTheDocument();
    expect(screen.getByText('2 MB')).toBeInTheDocument();
    expect(screen.getByText('Subido')).toBeInTheDocument();

    rerender(
      <AttachmentCard
        kind="pdf"
        fileName="manual.pdf"
        sizeBytes={3_145_728}
        pageCount={14}
        status="pending"
      />,
    );
    expect(screen.getByText('14 páginas')).toBeInTheDocument();

    rerender(
      <AttachmentCard
        kind="audio"
        fileName="voz.webm"
        sizeBytes={524_288}
        durationSeconds={125}
        status="uploading"
      />,
    );
    expect(screen.getByText('02:05')).toBeInTheDocument();
    expect(screen.getByText('512 KB')).toBeInTheDocument();
    expect(screen.getByText('Subiendo…')).toBeInTheDocument();
  });

  it('renders every supported attachment status pill cleanly', () => {
    const cases: ReadonlyArray<readonly [AttachmentCardStatus, string]> = [
      ['pending', 'Pendiente'],
      ['uploading', 'Subiendo…'],
      ['uploaded', 'Subido'],
      ['processed', 'Procesado'],
      ['failed', 'Error al subir'],
      ['quota_blocked', 'Sin créditos IA'],
    ];

    const { rerender } = render(
      <AttachmentCard kind="pdf" fileName="archivo.pdf" sizeBytes={1024} status="pending" />,
    );

    for (const [status, expectedLabel] of cases) {
      rerender(
        <AttachmentCard kind="pdf" fileName="archivo.pdf" sizeBytes={1024} status={status} />,
      );
      expect(screen.getByText(expectedLabel)).toBeInTheDocument();
    }
  });

  it('keeps open and remove buttons as siblings with no nested buttons', () => {
    const { container } = render(
      <AttachmentCard
        kind="pdf"
        fileName="notas.pdf"
        sizeBytes={4096}
        onOpen={() => undefined}
        onRemove={() => undefined}
      />,
    );

    expect(container.querySelectorAll('button button')).toHaveLength(0);
    expect(screen.getAllByRole('button')).toHaveLength(2);
  });

  it('renders non-interactive variant when callbacks are omitted and respects disabled state', () => {
    const onOpen = vi.fn();
    const onRemove = vi.fn();
    const { rerender } = render(
      <AttachmentCard kind="image" fileName="sin-acciones.png" sizeBytes={2048} locale="en" />,
    );

    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByText('2 KB')).toBeInTheDocument();
    expect(screen.getByText('Image')).toBeInTheDocument();
    expect(screen.getByText('Uploaded')).toBeInTheDocument();

    rerender(
      <AttachmentCard
        kind="image"
        fileName="bloqueado.png"
        sizeBytes={2048}
        disabled
        onOpen={onOpen}
        onRemove={onRemove}
      />,
    );

    const openBtn = screen.getByRole('button', { name: 'Abrir bloqueado.png' });
    const removeBtn = screen.getByRole('button', { name: 'Eliminar bloqueado.png' });
    expect(openBtn).toBeDisabled();
    expect(removeBtn).toBeDisabled();
    fireEvent.click(openBtn);
    fireEvent.click(removeBtn);
    expect(onOpen).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
  });

  it('uses localized English default labels across actions, page counts, and statuses when locale="en"', () => {
    const { rerender } = render(
      <AttachmentCard
        kind="pdf"
        fileName="roadmap.pdf"
        sizeBytes={1_048_576}
        pageCount={1}
        status="quota_blocked"
        locale="en"
        onOpen={vi.fn()}
        onRemove={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Open roadmap.pdf' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove roadmap.pdf' })).toBeInTheDocument();
    expect(screen.getByText('1 page')).toBeInTheDocument();
    expect(screen.getByText('No AI credits')).toBeInTheDocument();

    rerender(
      <AttachmentCard
        kind="image"
        fileName="board.webp"
        sizeBytes={512_000}
        previewUrl="blob:preview-en"
        status="uploading"
        locale="en"
      />,
    );

    expect(screen.getByRole('img', { name: 'Preview of board.webp' })).toBeInTheDocument();
    expect(screen.getByText('Uploading…')).toBeInTheDocument();
  });
});
