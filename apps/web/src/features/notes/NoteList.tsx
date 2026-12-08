import type { Note, NoteAiStatus, NoteCaptureType } from '@cedar/domain';
import { formatRelativeDate } from '@cedar/i18n';
import { Badge, type BadgeTone, Button, IconButton, Input, Kbd, Skeleton } from '@cedar/ui';
import {
  Archive,
  ArchiveRestore,
  ArrowUpDown,
  FileText,
  Image as ImageIcon,
  Layers,
  Mic,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import { AnimatePresence, LayoutGroup } from 'motion/react';
import { type KeyboardEvent, type ReactNode, memo, useId, useMemo, useRef, useState } from 'react';
import { HoverHighlight } from '../../components/morph';
import { useI18n } from '../../lib/i18n';
import { normalizeSearchText } from '../../lib/runtime-utils';
import { type WorkspaceAttachment, normalizeNoteTagSlugs } from './useNotesWorkspace';
import './NoteList.css';

export type NoteListScope = 'active' | 'archived' | 'trash';
export type NoteSortBy = 'updated' | 'created' | 'title';

export interface NoteListProps {
  readonly notes: readonly Note[];
  readonly deletedNotes?: readonly Note[];
  readonly selectedNoteId: string | null;
  readonly attachmentsByNoteId: Readonly<Record<string, readonly WorkspaceAttachment[]>>;
  readonly filterQuery: string;
  readonly selectedTag?: string | null;
  readonly isLoading: boolean;
  readonly hideHeading?: boolean;
  readonly onFilterChange: (query: string) => void;
  readonly onSelectTag?: (tag: string | null) => void;
  readonly onSelectNote: (noteId: string) => void;
  readonly onCreateNote: () => void;
  readonly onTogglePinNote?: (noteId: string, pinned: boolean) => void;
  readonly onToggleArchiveNote?: (noteId: string, archived: boolean) => void;
  readonly onDeleteNote?: (noteId: string) => void;
  readonly onRestoreNote?: (note: Note) => void;
}

function getDisplayTitle(note: Note, untitledFallback: string): string {
  const trimmedTitle = note.title?.trim() ?? '';
  if (trimmedTitle.length > 0) {
    return trimmedTitle;
  }

  const firstBodyLine = note.body
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^(?:[#>*\-\d.\s]+|[-*]\s+\[[ xX]\]\s*)/, '')
        .replace(/^\[[ xX]\]\s*/, '')
        .trim(),
    )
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

export const NoteList = memo(function NoteList({
  notes,
  deletedNotes = [],
  selectedNoteId,
  attachmentsByNoteId,
  filterQuery,
  selectedTag: controlledSelectedTag,
  isLoading,
  hideHeading = false,
  onFilterChange,
  onSelectTag,
  onSelectNote,
  onCreateNote,
  onTogglePinNote,
  onToggleArchiveNote,
  onDeleteNote,
  onRestoreNote,
}: NoteListProps): ReactNode {
  const { t, locale } = useI18n();
  const listGroupId = useId();
  const itemButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [listScope, setListScope] = useState<NoteListScope>('active');
  const [sortBy, setSortBy] = useState<NoteSortBy>('updated');
  const [hoveredNoteId, setHoveredNoteId] = useState<string | null>(null);
  const [internalSelectedTag, setInternalSelectedTag] = useState<string | null>(null);

  const rawSelectedTag =
    controlledSelectedTag !== undefined ? controlledSelectedTag : internalSelectedTag;
  const setSelectedTag = (nextTag: string | null) => {
    if (controlledSelectedTag === undefined) {
      setInternalSelectedTag(nextTag);
    }
    onSelectTag?.(nextTag);
  };

  const untitledFallback = locale === 'en' ? 'Untitled' : 'Sin título';
  const clearFilterLabel = locale === 'en' ? 'Clear filters' : 'Limpiar filtros';
  const clearSearchLabel = locale === 'en' ? 'Clear search' : 'Limpiar búsqueda';
  const tagFilterGroupLabel = locale === 'en' ? 'Filter by tag' : 'Filtrar por etiqueta';
  const allTagsLabel = locale === 'en' ? 'All' : 'Todas';
  const emptySnippetFallback = locale === 'en' ? 'No additional text' : 'Sin texto adicional';
  const activeScopeLabel = locale === 'en' ? 'Active' : 'Activas';
  const archivedScopeLabel = locale === 'en' ? 'Archived' : 'Archivadas';
  const trashScopeLabel = locale === 'en' ? 'Trash' : 'Eliminadas';
  const restoreTrashLabel = locale === 'en' ? 'Restore' : 'Restaurar';
  const sortGroupLabel = locale === 'en' ? 'Sort notes' : 'Ordenar notas';
  const sortLabels: Readonly<Record<NoteSortBy, string>> =
    locale === 'en'
      ? { updated: 'Updated', created: 'Created', title: 'Title' }
      : { updated: 'Recientes', created: 'Creadas', title: 'Título' };
  const pinLabel = locale === 'en' ? 'Pin note' : 'Fijar nota';
  const unpinLabel = locale === 'en' ? 'Unpin note' : 'Desfijar nota';
  const pinnedIndicatorLabel = locale === 'en' ? 'Pinned' : 'Fijada';
  const archiveLabel = locale === 'en' ? 'Archive note' : 'Archivar nota';
  const unarchiveLabel = locale === 'en' ? 'Unarchive note' : 'Restaurar nota';
  const emptyArchivedTitle = locale === 'en' ? 'No archived notes' : 'No hay notas archivadas';
  const emptyTrashTitle = locale === 'en' ? 'Trash is empty' : 'No hay notas eliminadas';
  const emptyActiveTitle =
    locale === 'en' ? 'All notes are archived' : 'Todas las notas están archivadas';

  const { activeNotes, archivedNotes } = useMemo(() => {
    const active: Note[] = [];
    const archived: Note[] = [];
    for (const note of notes) {
      if (note.archived) {
        archived.push(note);
      } else {
        active.push(note);
      }
    }
    return { activeNotes: active, archivedNotes: archived };
  }, [notes]);

  const hasArchivedNotes = archivedNotes.length > 0;
  const hasDeletedNotes = deletedNotes.length > 0;
  const showScopeTabs = hasArchivedNotes || hasDeletedNotes;
  const effectiveScope: NoteListScope =
    listScope === 'archived' && hasArchivedNotes
      ? 'archived'
      : listScope === 'trash' && hasDeletedNotes
        ? 'trash'
        : 'active';
  const scopedNotes =
    effectiveScope === 'archived'
      ? archivedNotes
      : effectiveScope === 'trash'
        ? deletedNotes
        : activeNotes;

  const availableTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of scopedNotes) {
      for (const slug of normalizeNoteTagSlugs(note.tagSlugs ?? [])) {
        counts.set(slug, (counts.get(slug) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([slug, count]) => ({ slug, count }))
      .sort((a, b) => b.count - a.count || a.slug.localeCompare(b.slug));
  }, [scopedNotes]);

  const effectiveSelectedTag =
    rawSelectedTag !== null && availableTags.some((entry) => entry.slug === rawSelectedTag)
      ? rawSelectedTag
      : null;

  const trimmedQuery = filterQuery.trim();
  const normalizedQuery = normalizeSearchText(trimmedQuery);
  const isFiltering = normalizedQuery.length > 0 || effectiveSelectedTag !== null;
  const noMatchesTitle =
    trimmedQuery.length > 0 && effectiveSelectedTag !== null
      ? locale === 'en'
        ? `No matches for “${trimmedQuery}” in #${effectiveSelectedTag}`
        : `Sin coincidencias para «${trimmedQuery}» en #${effectiveSelectedTag}`
      : trimmedQuery.length > 0
        ? locale === 'en'
          ? `No matches for “${trimmedQuery}”`
          : `Sin coincidencias para «${trimmedQuery}»`
        : effectiveSelectedTag !== null
          ? locale === 'en'
            ? `No notes tagged #${effectiveSelectedTag}`
            : `Sin notas con #${effectiveSelectedTag}`
          : locale === 'en'
            ? 'No matching notes'
            : 'Sin coincidencias';

  const filteredNotes = useMemo(() => {
    const matching =
      normalizedQuery.length === 0 && effectiveSelectedTag === null
        ? scopedNotes
        : scopedNotes.filter((note) => {
            const normalizedTags = normalizeNoteTagSlugs(note.tagSlugs ?? []);
            if (effectiveSelectedTag !== null && !normalizedTags.includes(effectiveSelectedTag)) {
              return false;
            }
            if (normalizedQuery.length === 0) {
              return true;
            }
            const titleMatch = normalizeSearchText(note.title ?? '').includes(normalizedQuery);
            const bodyMatch = normalizeSearchText(note.body).includes(normalizedQuery);
            const summaryMatch = normalizeSearchText(note.summary ?? '').includes(normalizedQuery);
            const transcriptMatch = normalizeSearchText(note.transcript ?? '').includes(
              normalizedQuery,
            );
            const tagMatch = normalizedTags.some((tag) =>
              normalizeSearchText(tag).includes(normalizedQuery),
            );
            return titleMatch || bodyMatch || summaryMatch || transcriptMatch || tagMatch;
          });

    return [...matching].sort((a, b) => {
      if (effectiveScope !== 'trash') {
        const pinnedDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
        if (pinnedDiff !== 0) {
          return pinnedDiff;
        }
      }
      if (sortBy === 'title') {
        const titleA = getDisplayTitle(a, untitledFallback);
        const titleB = getDisplayTitle(b, untitledFallback);
        const cmp = titleA.localeCompare(titleB, locale, { sensitivity: 'base' });
        if (cmp !== 0) {
          return cmp;
        }
      } else if (sortBy === 'created') {
        const cmp = b.createdAt.localeCompare(a.createdAt);
        if (cmp !== 0) {
          return cmp;
        }
      }
      if (effectiveScope === 'trash') {
        return (b.deletedAt ?? b.updatedAt).localeCompare(a.deletedAt ?? a.updatedAt);
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [
    effectiveScope,
    effectiveSelectedTag,
    locale,
    normalizedQuery,
    scopedNotes,
    sortBy,
    untitledFallback,
  ]);

  const handleFilterKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'ArrowDown' || event.nativeEvent.isComposing) {
      return;
    }
    const firstNote = filteredNotes[0];
    if (!firstNote) {
      return;
    }
    const firstButton = itemButtonRefs.current.get(firstNote.id);
    if (firstButton) {
      event.preventDefault();
      firstButton.focus();
    }
  };

  const handleListKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    if (filteredNotes.length === 0) {
      return;
    }
    event.preventDefault();
    let nextIndex = currentIndex;
    if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = filteredNotes.length - 1;
    } else if (event.key === 'ArrowDown') {
      nextIndex = currentIndex + 1;
    } else {
      nextIndex = currentIndex - 1;
    }
    const targetNote = filteredNotes[nextIndex];
    if (!targetNote) {
      return;
    }
    itemButtonRefs.current.get(targetNote.id)?.focus();
  };

  const visibleScopeCount = scopedNotes.length;
  const totalNotesCount = notes.length + deletedNotes.length;
  const filteredAnnouncement = isFiltering
    ? locale === 'en'
      ? filteredNotes.length === 1
        ? `1 of ${visibleScopeCount} notes matching`
        : `${filteredNotes.length} of ${visibleScopeCount} notes matching`
      : filteredNotes.length === 1
        ? `1 de ${visibleScopeCount} notas coincide`
        : `${filteredNotes.length} de ${visibleScopeCount} notas coinciden`
    : '';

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
              {isFiltering
                ? `${filteredNotes.length}/${visibleScopeCount}`
                : `${visibleScopeCount} ${
                    visibleScopeCount === 1
                      ? locale === 'en'
                        ? 'note'
                        : 'nota'
                      : locale === 'en'
                        ? 'notes'
                        : 'notas'
                  }`}
            </span>
          ) : (
            <div className="cedar-notes-list__heading-wrap">
              <h2 className="cedar-notes-list__title">{t('nav.notes')}</h2>
              <span className="cedar-notes-list__header-count cedar-tabular">
                {isFiltering ? `${filteredNotes.length}/${visibleScopeCount}` : visibleScopeCount}
              </span>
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
          clearLabel={clearSearchLabel}
          aria-label={t('nav.search')}
          placeholder={t('nav.search')}
          leftElement={<Search size={16} strokeWidth={1.5} aria-hidden="true" />}
          value={filterQuery}
          onChange={(event) => onFilterChange(event.currentTarget.value)}
          onKeyDown={handleFilterKeyDown}
          onClear={() => onFilterChange('')}
        />

        <output className="sr-only" aria-live="polite" aria-atomic="true">
          {filteredAnnouncement}
        </output>

        {availableTags.length > 0 ? (
          // biome-ignore lint/a11y/useSemanticElements: horizontal tag filter pills use role="group" instead of legendless <fieldset>
          <div
            role="group"
            aria-label={tagFilterGroupLabel}
            data-testid="notes-tag-filter-bar"
            className="cedar-notes-list__tag-filters"
          >
            <button
              type="button"
              aria-pressed={effectiveSelectedTag === null}
              data-active={effectiveSelectedTag === null ? 'true' : undefined}
              data-testid="notes-tag-filter-all"
              className="cedar-notes-list__tag-filter-btn cedar-pressable"
              onClick={() => setSelectedTag(null)}
            >
              {allTagsLabel}
            </button>
            {availableTags.map((entry) => {
              const isSelectedTag = effectiveSelectedTag === entry.slug;
              return (
                <button
                  key={entry.slug}
                  type="button"
                  aria-pressed={isSelectedTag}
                  data-active={isSelectedTag ? 'true' : undefined}
                  data-testid={`notes-tag-filter-${entry.slug}`}
                  className="cedar-notes-list__tag-filter-btn cedar-pressable"
                  onClick={() => setSelectedTag(isSelectedTag ? null : entry.slug)}
                >
                  <span aria-hidden="true">#</span>
                  <span>{entry.slug}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        {showScopeTabs || totalNotesCount > 1 ? (
          <div className="cedar-notes-list__controls-row">
            {showScopeTabs ? (
              // biome-ignore lint/a11y/useSemanticElements: segmented status toggle pills use role="group" instead of legendless <fieldset>
              <div
                role="group"
                className="cedar-notes-list__scope-tabs"
                aria-label={locale === 'en' ? 'Note status filter' : 'Filtro de estado de notas'}
              >
                <button
                  type="button"
                  aria-pressed={effectiveScope === 'active'}
                  data-active={effectiveScope === 'active' ? 'true' : undefined}
                  data-testid="notes-scope-active"
                  className="cedar-notes-list__scope-btn cedar-pressable"
                  onClick={() => setListScope('active')}
                >
                  <span>{activeScopeLabel}</span>
                  <span className="cedar-notes-list__scope-count cedar-tabular">
                    {activeNotes.length}
                  </span>
                </button>
                {hasArchivedNotes ? (
                  <button
                    type="button"
                    aria-pressed={effectiveScope === 'archived'}
                    data-active={effectiveScope === 'archived' ? 'true' : undefined}
                    data-testid="notes-scope-archived"
                    className="cedar-notes-list__scope-btn cedar-pressable"
                    onClick={() => setListScope('archived')}
                  >
                    <span>{archivedScopeLabel}</span>
                    <span className="cedar-notes-list__scope-count cedar-tabular">
                      {archivedNotes.length}
                    </span>
                  </button>
                ) : null}
                {hasDeletedNotes ? (
                  <button
                    type="button"
                    aria-pressed={effectiveScope === 'trash'}
                    data-active={effectiveScope === 'trash' ? 'true' : undefined}
                    data-testid="notes-scope-trash"
                    className="cedar-notes-list__scope-btn cedar-pressable"
                    onClick={() => setListScope('trash')}
                  >
                    <span>{trashScopeLabel}</span>
                    <span className="cedar-notes-list__scope-count cedar-tabular">
                      {deletedNotes.length}
                    </span>
                  </button>
                ) : null}
              </div>
            ) : null}

            {totalNotesCount > 1 ? (
              // biome-ignore lint/a11y/useSemanticElements: compact sort pills use role="group" instead of legendless <fieldset>
              <div
                role="group"
                aria-label={sortGroupLabel}
                data-testid="notes-sort-control"
                className="cedar-notes-list__sort-group"
              >
                <span className="cedar-notes-list__sort-icon" aria-hidden="true">
                  <ArrowUpDown size={12} strokeWidth={1.6} />
                </span>
                {(['updated', 'created', 'title'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={sortBy === option}
                    data-active={sortBy === option ? 'true' : undefined}
                    data-testid={`notes-sort-${option}`}
                    className="cedar-notes-list__sort-btn cedar-pressable"
                    onClick={() => setSortBy(option)}
                  >
                    {sortLabels[option]}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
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
        ) : totalNotesCount === 0 ? (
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
        ) : scopedNotes.length === 0 ? (
          <div className="cedar-notes-list__empty">
            <span className="cedar-notes-list__empty-icon" aria-hidden="true">
              {effectiveScope === 'trash' ? (
                <Trash2 size={18} strokeWidth={1.5} />
              ) : (
                <Archive size={18} strokeWidth={1.5} />
              )}
            </span>
            <p className="cedar-notes-list__empty-title">
              {effectiveScope === 'archived'
                ? emptyArchivedTitle
                : effectiveScope === 'trash'
                  ? emptyTrashTitle
                  : emptyActiveTitle}
            </p>
            {effectiveScope === 'active' && hasArchivedNotes ? (
              <Button variant="ghost" size="sm" onClick={() => setListScope('archived')}>
                {archivedScopeLabel}
              </Button>
            ) : effectiveScope === 'active' && hasDeletedNotes ? (
              <Button variant="ghost" size="sm" onClick={() => setListScope('trash')}>
                {trashScopeLabel}
              </Button>
            ) : null}
          </div>
        ) : filteredNotes.length === 0 ? (
          <div className="cedar-notes-list__empty">
            <span className="cedar-notes-list__empty-icon" aria-hidden="true">
              <Search size={18} strokeWidth={1.5} />
            </span>
            <p className="cedar-notes-list__empty-title">{noMatchesTitle}</p>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                onFilterChange('');
                setSelectedTag(null);
              }}
            >
              {effectiveSelectedTag !== null ? clearFilterLabel : clearSearchLabel}
            </Button>
          </div>
        ) : (
          <LayoutGroup id={listGroupId}>
            <ul className="cedar-notes-list__items" onPointerLeave={() => setHoveredNoteId(null)}>
              {filteredNotes.map((note, index) => {
                const isTrashItem = effectiveScope === 'trash';
                const isSelected = !isTrashItem && note.id === selectedNoteId;
                const title = getDisplayTitle(note, untitledFallback);
                const snippet = getDisplaySnippet(note, title);
                const noteAttachments = attachmentsByNoteId[note.id] ?? [];
                const noteTags = normalizeNoteTagSlugs(note.tagSlugs ?? []);
                const visibleNoteTags = noteTags.slice(0, 3);
                const hiddenTagCount = Math.max(0, noteTags.length - visibleNoteTags.length);
                const aiPill = getAiStatusPill(note.aiStatus, locale);
                const dateIso = isTrashItem
                  ? (note.deletedAt ?? note.updatedAt)
                  : sortBy === 'created'
                    ? note.createdAt
                    : note.updatedAt;
                const relativeDate = formatRelativeDate(dateIso, locale);

                if (isTrashItem) {
                  return (
                    <li
                      key={note.id}
                      className="cedar-notes-list__item"
                      data-trashed="true"
                      data-testid={`trashed-note-item-${note.id}`}
                    >
                      <div className="cedar-notes-list__item-body--trashed">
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
                        </span>
                      </div>

                      {onRestoreNote ? (
                        <button
                          ref={(node) => {
                            if (node) {
                              itemButtonRefs.current.set(note.id, node);
                            } else {
                              itemButtonRefs.current.delete(note.id);
                            }
                          }}
                          type="button"
                          data-testid={`restore-note-${note.id}`}
                          aria-label={`${restoreTrashLabel}: ${title}`}
                          className="cedar-notes-list__restore-btn cedar-pressable"
                          onClick={() => onRestoreNote(note)}
                          onKeyDown={(event) => handleListKeyDown(event, index)}
                        >
                          <RotateCcw size={13} strokeWidth={1.6} aria-hidden="true" />
                          <span>{restoreTrashLabel}</span>
                        </button>
                      ) : null}
                    </li>
                  );
                }

                return (
                  <li
                    key={note.id}
                    className="cedar-notes-list__item"
                    data-active={isSelected ? 'true' : undefined}
                    data-pinned={note.pinned ? 'true' : undefined}
                    onPointerEnter={(event) => {
                      if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
                        setHoveredNoteId(note.id);
                      }
                    }}
                  >
                    <AnimatePresence>
                      {hoveredNoteId === note.id && !isSelected ? (
                        <HoverHighlight layoutId={`${listGroupId}-hover`} radius={14} />
                      ) : null}
                    </AnimatePresence>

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
                        {note.pinned ? (
                          <span
                            className="cedar-notes-list__pin-indicator"
                            title={pinnedIndicatorLabel}
                            aria-label={pinnedIndicatorLabel}
                          >
                            <Pin size={12} strokeWidth={1.75} aria-hidden="true" />
                          </span>
                        ) : null}
                      </span>

                      <span className="cedar-notes-list__item-snippet">
                        {snippet || emptySnippetFallback}
                      </span>

                      {visibleNoteTags.length > 0 ? (
                        <span className="cedar-notes-list__item-tags">
                          {visibleNoteTags.map((slug) => (
                            <span key={slug} className="cedar-notes-list__item-tag">
                              #{slug}
                            </span>
                          ))}
                          {hiddenTagCount > 0 ? (
                            <span className="cedar-notes-list__item-tag cedar-tabular">
                              +{hiddenTagCount}
                            </span>
                          ) : null}
                        </span>
                      ) : null}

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

                    {onTogglePinNote || onToggleArchiveNote || onDeleteNote ? (
                      <div className="cedar-notes-list__item-actions">
                        {onTogglePinNote ? (
                          <IconButton
                            variant="ghost"
                            size="sm"
                            shape="squircle"
                            active={note.pinned}
                            aria-pressed={note.pinned}
                            aria-label={`${note.pinned ? unpinLabel : pinLabel}: ${title}`}
                            title={note.pinned ? unpinLabel : pinLabel}
                            icon={
                              note.pinned ? (
                                <PinOff size={13} strokeWidth={1.5} />
                              ) : (
                                <Pin size={13} strokeWidth={1.5} />
                              )
                            }
                            className="cedar-notes-list__item-action"
                            onClick={() => onTogglePinNote(note.id, !note.pinned)}
                          />
                        ) : null}

                        {onToggleArchiveNote ? (
                          <IconButton
                            variant="ghost"
                            size="sm"
                            shape="squircle"
                            active={note.archived}
                            aria-pressed={note.archived}
                            aria-label={`${note.archived ? unarchiveLabel : archiveLabel}: ${title}`}
                            title={note.archived ? unarchiveLabel : archiveLabel}
                            icon={
                              note.archived ? (
                                <ArchiveRestore size={13} strokeWidth={1.5} />
                              ) : (
                                <Archive size={13} strokeWidth={1.5} />
                              )
                            }
                            className="cedar-notes-list__item-action"
                            onClick={() => onToggleArchiveNote(note.id, !note.archived)}
                          />
                        ) : null}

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
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </LayoutGroup>
        )}
      </div>
    </section>
  );
});
