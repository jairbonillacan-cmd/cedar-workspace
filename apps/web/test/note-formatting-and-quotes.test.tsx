import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoteFormattingToolbar } from '../src/features/notes/NoteFormattingToolbar';
import { createCedarEditorExtensions } from '../src/features/notes/editorExtensions';
import {
  deriveNoteTitle,
  editorJsonToMarkdown,
  markdownToEditorHtml,
} from '../src/features/notes/noteMarkdown';
import {
  getNormalizedDocIndex,
  hasInlineQuoteMatch,
} from '../src/features/notes/sourceQuotesExtension';
import { I18nProvider } from '../src/lib/i18n';

function createTestEditor(content = '<p>Hola mundo</p>'): Editor {
  return new Editor({
    extensions: createCedarEditorExtensions({
      headingLevels: [1, 2, 3],
      includeBlockquote: true,
      includeTaskList: true,
    }),
    content,
  });
}

describe('NoteFormattingToolbar roving tabindex and group accessibility', () => {
  const editorsToDestroy: Editor[] = [];

  afterEach(() => {
    cleanup();
    while (editorsToDestroy.length > 0) {
      editorsToDestroy.pop()?.destroy();
    }
  });

  it('maintains a single tabIndex=0 enabled button, skips disabled buttons on arrow keys, uses role=group instead of fieldset, and recovers when Undo disables', () => {
    const editor = createTestEditor('<p>Texto inicial</p>');
    editorsToDestroy.push(editor);

    render(
      <I18nProvider initialLocale="es">
        <NoteFormattingToolbar
          editor={editor}
          editorRegionId="note-editor-region"
          imageCount={0}
          isRecordingOrPaused={false}
          onImageFileChange={vi.fn()}
          onPdfFileChange={vi.fn()}
          onPrewarmVoiceDock={vi.fn()}
          onToggleVoiceRecording={vi.fn()}
        />
      </I18nProvider>,
    );

    const toolbar = screen.getByRole('toolbar', { name: 'Formato y captura de nota' });
    // Zero legendless fieldsets; uses role="group" with aria-label
    expect(toolbar.querySelectorAll('fieldset')).toHaveLength(0);
    expect(toolbar.querySelectorAll('[role="group"]')).toHaveLength(3);

    const getToolbarButtons = () =>
      Array.from(toolbar.querySelectorAll<HTMLButtonElement>('button[data-toolbar-item]'));

    // Initially Undo and Redo are disabled -> exactly ONE enabled button has tabIndex=0
    const initialEnabledWithZero = getToolbarButtons().filter(
      (btn) => !btn.disabled && btn.tabIndex === 0,
    );
    expect(initialEnabledWithZero).toHaveLength(1);
    expect(initialEnabledWithZero[0]?.getAttribute('data-toolbar-item')).toBe('block-format');

    // ArrowRight skips disabled Undo and Redo straight to Bold
    const blockBtn = initialEnabledWithZero[0] as HTMLButtonElement;
    blockBtn.focus();
    fireEvent.keyDown(blockBtn, { key: 'ArrowRight' });
    expect(document.activeElement?.getAttribute('data-toolbar-item')).toBe('bold');
    expect(getToolbarButtons().filter((btn) => !btn.disabled && btn.tabIndex === 0)).toHaveLength(
      1,
    );

    // End jumps to the last enabled button (voice), Home jumps back to block-format
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'End' });
    expect(document.activeElement?.getAttribute('data-toolbar-item')).toBe('voice');
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Home' });
    expect(document.activeElement?.getAttribute('data-toolbar-item')).toBe('block-format');

    // Perform an edit so Undo becomes enabled
    act(() => {
      editor.commands.insertContent(' editado');
    });

    const undoBtn = toolbar.querySelector<HTMLButtonElement>('button[data-toolbar-item="undo"]');
    expect(undoBtn).not.toBeNull();
    expect(undoBtn?.disabled).toBe(false);

    // Focus Undo -> Undo becomes the single tabIndex=0 roving stop
    act(() => {
      undoBtn?.focus();
    });
    expect(undoBtn?.tabIndex).toBe(0);
    expect(getToolbarButtons().filter((btn) => !btn.disabled && btn.tabIndex === 0)).toHaveLength(
      1,
    );

    // Undo the edit -> Undo becomes disabled again -> roving tabindex MUST immediately recover to an enabled button
    act(() => {
      editor.commands.undo();
    });

    expect(undoBtn?.disabled).toBe(true);
    expect(undoBtn?.tabIndex).toBe(-1);

    const recoveredZeroButtons = getToolbarButtons().filter(
      (btn) => !btn.disabled && btn.tabIndex === 0,
    );
    expect(recoveredZeroButtons).toHaveLength(1);
    expect(recoveredZeroButtons[0]?.getAttribute('data-toolbar-item')).toBe('block-format');
  });
});

describe('sourceQuotesExtension WeakMap doc-index caching', () => {
  const editorsToDestroy: Editor[] = [];

  afterEach(() => {
    while (editorsToDestroy.length > 0) {
      editorsToDestroy.pop()?.destroy();
    }
  });

  it('caches NormalizedDocIndex per ProseMirror doc instance for O(1) hover lookups and rebuilds only when doc changes', () => {
    const editor = createTestEditor(
      '<p>Enviar presupuesto al cliente hoy a las 15:00</p><p>Reunión de diseño mañana</p>',
    );
    editorsToDestroy.push(editor);

    const firstDoc = editor.state.doc;
    const descendantsSpy = vi.spyOn(firstDoc, 'descendants');

    const firstIndex = getNormalizedDocIndex(firstDoc);
    const secondIndex = getNormalizedDocIndex(firstDoc);
    expect(secondIndex).toBe(firstIndex);
    expect(hasInlineQuoteMatch(firstDoc, 'Enviar presupuesto al cliente')).toBe(true);
    expect(hasInlineQuoteMatch(firstDoc, 'Reunion de diseno')).toBe(true);
    expect(hasInlineQuoteMatch(firstDoc, 'Cita inexistente en el texto')).toBe(false);

    // Full-doc scan happened exactly ONCE across all lookups on the same doc instance
    expect(descendantsSpy).toHaveBeenCalledTimes(1);

    // Editing the doc produces a new immutable ProseMirror doc node -> builds a fresh index
    editor.commands.insertContent(' extra');
    const updatedDoc = editor.state.doc;
    expect(updatedDoc).not.toBe(firstDoc);

    const updatedIndex = getNormalizedDocIndex(updatedDoc);
    expect(updatedIndex).not.toBe(firstIndex);
    expect(updatedIndex.text).toContain('extra');
  });
});

describe('Explicit TipTap interactive checklists (- [ ] / - [x]) and lazy block format menu', () => {
  const editorsToDestroy: Editor[] = [];

  afterEach(() => {
    cleanup();
    while (editorsToDestroy.length > 0) {
      editorsToDestroy.pop()?.destroy();
    }
  });

  it('parses flat and nested - [ ] / - [x] checklists into TipTap taskList HTML, toggles via toolbar, and round-trips cleanly to Markdown', () => {
    const sourceMarkdown = [
      '- [ ] Comprar café',
      '  - [x] Molido fino',
      '- [x] Enviar presupuesto',
      '- Elemento de viñeta normal',
    ].join('\n');

    const html = markdownToEditorHtml(sourceMarkdown);
    expect(html).toContain('<ul data-type="taskList">');
    expect(html).toContain('<li data-type="taskItem" data-checked="false"><p>Comprar café</p>');
    expect(html).toContain('<li data-type="taskItem" data-checked="true"><p>Molido fino</p></li>');
    expect(html).toContain(
      '<li data-type="taskItem" data-checked="true"><p>Enviar presupuesto</p></li>',
    );
    expect(html).toContain('<ul><li><p>Elemento de viñeta normal</p></li></ul>');

    expect(deriveNoteTitle('- [ ] Comprar café')).toBe('Comprar café');
    expect(deriveNoteTitle('- [x] Enviar presupuesto')).toBe('Enviar presupuesto');

    const editor = createTestEditor(html);
    editorsToDestroy.push(editor);

    const roundTripped = editorJsonToMarkdown(editor.getJSON());
    expect(roundTripped).toBe(sourceMarkdown);

    // Toolbar checklist toggle button converts a plain paragraph into an interactive taskList
    const plainEditor = createTestEditor('<p>Revisar diseños</p>');
    editorsToDestroy.push(plainEditor);

    render(
      <I18nProvider initialLocale="es">
        <NoteFormattingToolbar
          editor={plainEditor}
          editorRegionId="checklist-editor"
          imageCount={0}
          isRecordingOrPaused={false}
          onImageFileChange={vi.fn()}
          onPdfFileChange={vi.fn()}
          onPrewarmVoiceDock={vi.fn()}
          onToggleVoiceRecording={vi.fn()}
        />
      </I18nProvider>,
    );

    const checklistBtn = screen.getByRole('button', { name: 'Lista de tareas' });
    expect(checklistBtn).toHaveAttribute('data-toolbar-item', 'task-list');
    expect(checklistBtn).toHaveAttribute('aria-pressed', 'false');

    act(() => {
      fireEvent.click(checklistBtn);
    });

    expect(checklistBtn).toHaveAttribute('aria-pressed', 'true');
    expect(editorJsonToMarkdown(plainEditor.getJSON())).toBe('- [ ] Revisar diseños');
  });

  it('lazy-mounts the block format menu on keyboard activation and applies heading styles', async () => {
    const editor = createTestEditor('<p>Sección principal</p>');
    editorsToDestroy.push(editor);

    render(
      <I18nProvider initialLocale="es">
        <NoteFormattingToolbar
          editor={editor}
          editorRegionId="block-menu-editor"
          imageCount={0}
          isRecordingOrPaused={false}
          onImageFileChange={vi.fn()}
          onPdfFileChange={vi.fn()}
          onPrewarmVoiceDock={vi.fn()}
          onToggleVoiceRecording={vi.fn()}
        />
      </I18nProvider>,
    );

    const blockTrigger = screen.getByRole('button', { name: 'Formato de bloque' });
    fireEvent.keyDown(blockTrigger, { key: 'Enter' });

    const headingItem = await screen.findByRole('menuitem', { name: /Título/i });
    fireEvent.click(headingItem);

    expect(editorJsonToMarkdown(editor.getJSON())).toBe('# Sección principal');
  });
});
