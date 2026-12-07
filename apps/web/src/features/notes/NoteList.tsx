import type { Note, NoteAiStatus, NoteCaptureType } from '@cedar/domain';
import { formatRelativeDate } from '@cedar/i18n';
import { Badge, type BadgeTone, Button, IconButton, Input, Kbd, Skeleton } from '@cedar/ui';
import { FileText, Image as ImageIcon, Layers, Mic, Plus, Search, Trash2 } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useMemo, useRef } from 'react';
import { useI18n } from '../../lib/i18n';
import type { WorkspaceAttachment } from './useNotesWorkspace';

export interface NoteListProps {
  readonly notes: readonly Note[];
  readonly selectedNoteId: string | null;
  readonly attachmentsByNoteId: Readonly<Record<string, readonly WorkspaceAttachment[]>>;
  readonly filterQuery: string;
  readonly isLoading: boolean;
  readonly hideHeading?: boolean;
  readonly onFilterChange: (query: string) => void;
  readonly onSelectNote: (noteId: string) => void;
  readonly onCreateNote: () => void;
  readonly onDeleteNote?: (noteId: string) => void;
}

function getDisplayTitle(note: Note, untitledFallback: string): string {
  const trimmedTitle = note.title?.trim() ?? '';
  if (trimmedTitle.length > 0) {
    return trimmedTitle;
  }

  const firstBodyLine = note.body
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#>*\-\d.\s]+/, '').trim())
    .find((line) => line.length > 0);
  if (firstBodyLine) {
    return firstBodyLine.slice(0, 72);
  }

  const firstTranscriptLine = note.transcript
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (firstTranscriptLine) {
    return firstTranscriptLine.slice(0, 72);
  }

  return untitledFallback;
}

function getDisplaySnippet(note: Note, displayTitle: string): string {
  const source = note.body.trim() || note.transcript?.trim() || '';
  if (source.length === 0) {
    return '';
  }

  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return '';
  }

  const normalizedTitle = displayTitle.trim();
  const hasExplicitTitle = (note.title?.trim().length ?? 0) > 0;
  const snippetLines = !hasExplicitTitle && lines[0] === normalizedTitle ? lines.slice(1) : lines;

  return snippetLines.join(' ').slice(0, 120);
}

function renderCaptureIcon(captureType: NoteCaptureType, attachmentCount: number): ReactNode {
  if (captureType === 'voice') {
    return <Mic size={16} strokeWidth={1.5} aria-hidden="true" />;
  }
  if (captureType === 'image') {
    return <ImageIcon size={16} strokeWidth={1.5} aria-hidden="true" />;
  }
  if (captureType === 'mixed') {
    return <Layers size={16} strokeWidth={1.5} aria-hidden="true" />;
  }
  if (captureType === 'pdf' || attachmentCount > 0) {
    return <FileText size={16} strokeWidth={1.5} aria-hidden="true" />;
  }
  return <FileText size={16} strokeWidth={1.5} aria-hidden="true" />;
}

function getAiStatusPill(
  status: NoteAiStatus,
  locale: 'es' | 'en',
): { readonly label: string; readonly tone: BadgeTone } | null {
  switch (status) {
    case 'quota_blocked':
      return {
        label: locale === 'en' ? 'No credits' : 'Sin créditos',
        tone: 'warning',
      };
    case 'queued':
      return {
        label: locale === 'en' ? 'Queued' : 'En cola',
        tone: 'accent',
      };
    case 'processing':
      return {
        label: locale === 'en' ? 'Analyzing…' : 'Analizando…',
        tone: 'accent',
      };
    case 'ready':
      return {
        label: locale === 'en' ? 'Ready' : 'Listo',
        tone: 'success',
      };
    case 'failed':
      return {
        label: locale === 'en' ? 'AI error' : 'Error IA',
        tone: 'danger',
      };
    case 'none':
      return null;
  }
}

export function NoteList({
  notes,
  selectedNoteId,
  attachmentsByNoteId,
  filterQuery,
  isLoading,
  hideHeading = false,
  onFilterChange,
  onSelectNote,
  onCreateNote,
  onDeleteNote,
}: NoteListProps): ReactNode {
  const { t, locale } = useI18n();
  const itemButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const untitledFallback = locale === 'en' ? 'Untitled' : 'Sin título';
  const noMatchesTitle = locale === 'en' ? 'No matching notes' : 'Sin coincidencias';
  const clearFilterLabel = locale === 'en' ? 'Clear search' : 'Limpiar búsqueda';
  const emptySnippetFallback = locale === 'en' ? 'No additional text' : 'Sin texto adicional';

  const normalizedQuery = filterQuery.trim().toLowerCase();

  const filteredNotes = useMemo(() => {
    if (normalizedQuery.length === 0) {
      return notes;
    }
    return notes.filter((note) => {
      const titleMatch = (note.title ?? '').toLowerCase().includes(normalizedQuery);
      const bodyMatch = note.body.toLowerCase().includes(normalizedQuery);
      const transcriptMatch = (note.transcript ?? '').toLowerCase().includes(normalizedQuery);
      const tagMatch = (note.tagSlugs ?? []).some((tag) =>
        tag.toLowerCase().includes(normalizedQuery),
      );
      return titleMatch || bodyMatch || transcriptMatch || tagMatch;
    });
  }, [notes, normalizedQuery]);

  const handleListKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }
    event.preventDefault();
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    const nextIndex = currentIndex + delta;
    const targetNote = filteredNotes[nextIndex];
    if (!targetNote) {
      return;
    }
    itemButtonRefs.current.get(targetNote.id)?.focus();
  };

  return (
    <section
      className="cedar-notes-list"
      aria-label={t('nav.notes')}
      data-testid="notes-switcher-list"
    >
      <header className="cedar-notes-list__header">
        <div className="cedar-notes-list__title-row">
          {hideHeading ? (
            <span className="cedar-notes-list__count-caption cedar-tabular">
              {notes.length}{' '}
              {notes.length === 1
                ? locale === 'en'
                  ? 'note'
                  : 'nota'
                : locale === 'en'
                  ? 'notes'
                  : 'notas'}
            </span>
          ) : (
            <div className="cedar-notes-list__heading-wrap">
              <h2 className="cedar-notes-list__title">{t('nav.notes')}</h2>
              <span className="cedar-notes-list__header-count cedar-tabular">{notes.length}</span>
            </div>
          )}

          <Button
            variant="primary"
            size="sm"
            leftIcon={<Plus size={16} strokeWidth={1.5} aria-hidden="true" />}
            onClick={onCreateNote}
            className="cedar-notes-list__new-btn cedar-no-motion"
          >
            <span>{t('notes.newNote')}</span>
            <Kbd size="sm" className="cedar-notes-new-kbd cedar-notes-desktop-only">
              N
            </Kbd>
          </Button>
        </div>

        <Input
          size="sm"
          name="notes-filter"
          type="search"
          autoComplete="off"
          enterKeyHint="search"
          clearable
          clearLabel={clearFilterLabel}
          aria-label={t('nav.search')}
          placeholder={t('nav.search')}
          leftElement={<Search size={16} strokeWidth={1.5} aria-hidden="true" />}
          value={filterQuery}
          onChange={(event) => onFilterChange(event.currentTarget.value)}
          onClear={() => onFilterChange('')}
        />
      </header>

      <div className="cedar-notes-list__scroll cedar-scroll-contain">
        {isLoading ? (
          <div
            className="cedar-notes-list__skeletons"
            aria-busy="true"
            aria-label={t('common.loading')}
          >
            {[0, 1, 2].map((row) => (
              <div key={`note-skeleton-${row}`} className="cedar-notes-list__skeleton-item">
                <Skeleton variant="text" width="68%" height={16} />
                <Skeleton variant="text" width="92%" height={13} />
                <Skeleton variant="text" width="38%" height={12} />
              </div>
            ))}
          </div>
        ) : notes.length === 0 ? (
          <div className="cedar-notes-list__empty">
            <span className="cedar-notes-list__empty-icon" aria-hidden="true">
              <FileText size={18} strokeWidth={1.5} />
            </span>
            <p className="cedar-notes-list__empty-title">{t('notes.emptyTitle')}</p>
            <p className="cedar-notes-list__empty-body">{t('notes.emptyBody')}</p>
            <Button variant="secondary" size="sm" onClick={onCreateNote}>
              {t('notes.newNote')}
            </Button>
          </div>
        ) : filteredNotes.length === 0 ? (
          <div className="cedar-notes-list__empty">
            <p className="cedar-notes-list__empty-title">{noMatchesTitle}</p>
            <Button variant="ghost" size="sm" onClick={() => onFilterChange('')}>
              {clearFilterLabel}
            </Button>
          </div>
        ) : (
          <ul className="cedar-notes-list__items">
            {filteredNotes.map((note, index) => {
              const isSelected = note.id === selectedNoteId;
              const title = getDisplayTitle(note, untitledFallback);
              const snippet = getDisplaySnippet(note, title);
              const noteAttachments = attachmentsByNoteId[note.id] ?? [];
              const aiPill = getAiStatusPill(note.aiStatus, locale);
              const relativeDate = formatRelativeDate(note.updatedAt, locale);

              return (
                <li
                  key={note.id}
                  className="cedar-notes-list__item"
                  data-active={isSelected ? 'true' : undefined}
                >
                  <button
                    ref={(node) => {
                      if (node) {
                        itemButtonRefs.current.set(note.id, node);
                      } else {
                        itemButtonRefs.current.delete(note.id);
                      }
                    }}
                    type="button"
                    aria-current={isSelected ? 'true' : undefined}
                    data-active={isSelected ? 'true' : undefined}
                    className="cedar-notes-list__item-btn cedar-no-motion"
                    onClick={() => onSelectNote(note.id)}
                    onKeyDown={(event) => handleListKeyDown(event, index)}
                  >
                    <span className="cedar-notes-list__item-top">
                      <span className="cedar-notes-list__item-icon">
                        {renderCaptureIcon(note.captureType, noteAttachments.length)}
                      </span>
                      <span className="cedar-notes-list__item-title">{title}</span>
                    </span>

                    <span className="cedar-notes-list__item-snippet">
                      {snippet || emptySnippetFallback}
                    </span>

                    <span className="cedar-notes-list__item-meta">
                      <span className="cedar-notes-list__item-date cedar-tabular">
                        {relativeDate}
                      </span>

                      <span className="cedar-notes-list__item-badges">
                        {noteAttachments.length > 0 ? (
                          <span className="cedar-notes-list__item-count cedar-tabular">
                            {noteAttachments.length}
                          </span>
                        ) : null}
                        {aiPill ? (
                          <Badge size="sm" tone={aiPill.tone}>
                            {aiPill.label}
                          </Badge>
                        ) : null}
                      </span>
                    </span>
                  </button>

                  {onDeleteNote ? (
                    <IconButton
                      variant="ghost"
                      size="sm"
                      shape="squircle"
                      aria-label={`${t('notes.deleteNote')}: ${title}`}
                      title={t('notes.deleteNote')}
                      icon={<Trash2 size={14} strokeWidth={1.5} />}
                      className="cedar-notes-list__item-delete"
                      onClick={() => onDeleteNote(note.id)}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
