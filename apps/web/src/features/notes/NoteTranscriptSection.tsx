import { Button, Textarea } from '@cedar/ui';
import { ChevronDown, ChevronRight, FilePlus2, RefreshCw } from 'lucide-react';
import type { ChangeEvent, ReactNode } from 'react';

export interface NoteTranscriptSectionCopy {
  readonly transcriptHeading: string;
  readonly transcriptPlaceholder: string;
  readonly insertTranscriptAction: string;
  readonly reanalyzeWithAiAction: string;
}

export interface NoteTranscriptSectionProps {
  readonly transcriptBodyId: string;
  readonly transcriptDraft: string;
  readonly transcriptCollapsed: boolean;
  readonly isAiAnalyzing: boolean;
  readonly canReanalyze: boolean;
  readonly hasReanalyzeHandler: boolean;
  readonly copy: NoteTranscriptSectionCopy;
  readonly onToggleCollapsed: () => void;
  readonly onFocus: () => void;
  readonly onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  readonly onBlur: () => void;
  readonly onInsertIntoNote: () => void;
  readonly onReanalyze: () => void;
}

export function NoteTranscriptSection({
  transcriptBodyId,
  transcriptDraft,
  transcriptCollapsed,
  isAiAnalyzing,
  canReanalyze,
  hasReanalyzeHandler,
  copy,
  onToggleCollapsed,
  onFocus,
  onChange,
  onBlur,
  onInsertIntoNote,
  onReanalyze,
}: NoteTranscriptSectionProps): ReactNode {
  return (
    <section
      className="cedar-notes-editor__transcript cedar-flow-in"
      data-testid="note-transcript-section"
      aria-label={copy.transcriptHeading}
    >
      <div className="cedar-notes-editor__transcript-header">
        <button
          type="button"
          className="cedar-notes-editor__transcript-toggle"
          aria-expanded={!transcriptCollapsed}
          aria-controls={transcriptBodyId}
          onClick={onToggleCollapsed}
        >
          {transcriptCollapsed ? (
            <ChevronRight size={14} strokeWidth={1.6} aria-hidden="true" />
          ) : (
            <ChevronDown size={14} strokeWidth={1.6} aria-hidden="true" />
          )}
          <span className="cedar-notes-editor__section-label">{copy.transcriptHeading}</span>
        </button>
      </div>

      {!transcriptCollapsed ? (
        <div id={transcriptBodyId} className="cedar-notes-editor__transcript-body">
          <Textarea
            variant="borderless"
            autoGrow
            minRows={3}
            maxRows={10}
            aria-label={copy.transcriptHeading}
            placeholder={copy.transcriptPlaceholder}
            data-testid="note-transcript-editor"
            className="cedar-notes-editor__transcript-field"
            textareaClassName="cedar-notes-editor__transcript-textarea"
            value={transcriptDraft}
            onFocus={onFocus}
            onChange={onChange}
            onBlur={onBlur}
          />
          <div className="cedar-notes-editor__transcript-actions">
            <Button
              variant="secondary"
              size="sm"
              disabled={transcriptDraft.trim().length === 0}
              leftIcon={<FilePlus2 size={14} strokeWidth={1.5} aria-hidden="true" />}
              onClick={onInsertIntoNote}
            >
              {copy.insertTranscriptAction}
            </Button>
            {hasReanalyzeHandler ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={isAiAnalyzing || !canReanalyze}
                leftIcon={<RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" />}
                onClick={onReanalyze}
              >
                {copy.reanalyzeWithAiAction}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}

export default NoteTranscriptSection;
