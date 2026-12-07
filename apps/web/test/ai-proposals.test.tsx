import {
  type AiExtractionOutput,
  AiExtractionOutputSchema,
  type CreditSummary,
  type Note,
} from '@cedar/domain';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type AiActivityDisplayEntry,
  AiActivityPanel,
} from '../src/features/notes/AiActivityPanel';
import { AiProposalTray } from '../src/features/notes/AiProposalTray';
import { AiSelectionBar } from '../src/features/notes/AiSelectionBar';
import {
  AiQuotaError,
  appendLocalAiActivity,
  extractLocalHeuristic,
  extractProposalsForNote,
  isAiQuotaError,
  readLocalAiActivity,
  runSelectionQuickAction,
} from '../src/features/notes/aiLocalExtractor';
import type { WorkspaceTaskItem } from '../src/features/notes/useWorkspaceTasks';

const FIXED_NOW = new Date('2026-12-07T09:00:00.000Z');

function createSampleNote(overrides: Partial<Note> = {}): Note {
  return {
    id: 'note-sprint-1',
    userId: 'user-local',
    title: 'Planificación semanal',
    body: [
      '# Planificación semanal',
      '- Enviar presupuesto al cliente hoy a las 15:00 (urgente) #finanzas',
      '  - Revisar totales de impuestos',
      '  - Confirmar fecha de entrega',
      '- Reunión de revisión mañana a las 10am en Sala Norte',
      '- En mente: explorar nueva tipografía para el catálogo',
      '- Comprar café para la oficina el viernes (baja)',
    ].join('\n'),
    transcript: null,
    summary: null,
    captureType: 'text',
    aiEnabled: true,
    aiStatus: 'ready',
    aiErrorCode: null,
    conflictCopyBody: null,
    pinned: false,
    archived: false,
    version: 1,
    syncSeq: 1,
    createdAt: FIXED_NOW.toISOString(),
    updatedAt: FIXED_NOW.toISOString(),
    deletedAt: null,
    ...overrides,
  };
}

function createExistingTask(overrides: Partial<WorkspaceTaskItem> = {}): WorkspaceTaskItem {
  return {
    id: 'task-existing-1',
    noteId: 'note-sprint-1',
    title: 'Comprar café para la oficina el viernes',
    description: null,
    notes: null,
    status: 'pending',
    priority: 'low',
    tag: null,
    dueLabel: null,
    dueTime: null,
    archived: false,
    sourceQuote: 'Comprar café para la oficina el viernes (baja)',
    subtasks: [],
    createdAt: FIXED_NOW.toISOString(),
    updatedAt: FIXED_NOW.toISOString(),
    ...overrides,
  };
}

function createSampleCredits(overrides: Partial<CreditSummary> = {}): CreditSummary {
  return {
    planCode: 'beta_free',
    periodYm: '2026-12',
    monthlyAllowance: 100,
    monthlyUsed: 18,
    monthlyRemaining: 82,
    topupBalance: 0,
    totalRemaining: 82,
    storageBytesUsed: 4096,
    storageLimitBytes: 150 * 1024 * 1024,
    maxCalendars: 1,
    maxVoiceSecondsPerNote: 300,
    resetAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('aiLocalExtractor', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('extracts Spanish tasks, dates, priorities, nested subtasks, events, in-mind items, and tags', () => {
    const note = createSampleNote();
    const output = extractLocalHeuristic(note.body, [], 'es', FIXED_NOW);

    // Strictly adheres to domain Zod schema
    expect(() => AiExtractionOutputSchema.parse(output)).not.toThrow();
    expect(output.detectedLanguage).toBe('es');
    expect(output.suggestedTitle).toBe('Planificación semanal');

    // Urgent task with today 15:00 + nested subtasks
    const budgetTask = output.tasks.find((task) => task.title.includes('Enviar presupuesto'));
    expect(budgetTask).toBeDefined();
    expect(budgetTask?.priority).toBe('high');
    expect(budgetTask?.dueAt).toBeTruthy();
    expect(budgetTask?.reconciliationAction).toBe('create');
    expect(budgetTask?.sourceQuote).toContain('Enviar presupuesto al cliente hoy a las 15:00');
    expect(budgetTask?.subtasks).toEqual([
      'Revisar totales de impuestos',
      'Confirmar fecha de entrega',
    ]);

    // Low priority task on Friday
    const coffeeTask = output.tasks.find((task) => task.title.includes('Comprar café'));
    expect(coffeeTask).toBeDefined();
    expect(coffeeTask?.priority).toBe('low');
    expect(coffeeTask?.dueAt).toBeTruthy();

    // Calendar event tomorrow at 10am
    expect(output.events).toHaveLength(1);
    const meeting = output.events[0];
    expect(meeting?.title).toContain('Reunión de revisión');
    expect(meeting?.allDay).toBe(false);
    expect(meeting?.location).toBe('Sala Norte');
    expect(new Date(meeting?.endAt ?? 0).getTime()).toBeGreaterThan(
      new Date(meeting?.startAt ?? 0).getTime(),
    );

    // In-mind item
    expect(output.inMindItems).toHaveLength(1);
    expect(output.inMindItems[0]?.title).toContain('Explorar nueva tipografía');
    expect(output.inMindItems[0]?.suggestedNudgeDays).toBeGreaterThanOrEqual(1);

    // Every extracted task, event, and in-mind proposal carries a non-empty trimmed sourceQuote
    for (const proposal of [...output.tasks, ...output.events, ...output.inMindItems]) {
      expect(proposal.sourceQuote.length).toBeGreaterThan(0);
      expect(proposal.sourceQuote).toBe(proposal.sourceQuote.trim());
    }

    // Hashtag extraction
    expect(output.tags.some((tag) => tag.slug === 'finanzas')).toBe(true);
  });

  it('deduplicates against existingTasks by setting reconciliationAction to noop with targetEntityId', () => {
    const note = createSampleNote();
    const existing = [createExistingTask()];
    const output = extractLocalHeuristic(note.body, existing, 'es', FIXED_NOW);

    const coffeeTask = output.tasks.find((task) => task.title.includes('Comprar café'));
    const budgetTask = output.tasks.find((task) => task.title.includes('Enviar presupuesto'));

    expect(coffeeTask?.reconciliationAction).toBe('noop');
    expect(coffeeTask?.targetEntityId).toBe('task-existing-1');
    expect(budgetTask?.reconciliationAction).toBe('create');
    expect(budgetTask?.targetEntityId).toBeUndefined();
  });

  it('falls back gracefully to deterministic local extraction when unauthenticated or offline', async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const note = createSampleNote();

    const offlineResult = await extractProposalsForNote({
      note,
      existingTasks: [],
      apiBaseUrl: 'https://api.example.test',
      isAuthenticated: true,
      isOnline: false,
      locale: 'es',
      fetchImpl: fetchSpy,
      now: FIXED_NOW,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(offlineResult.source).toBe('local');
    expect(offlineResult.creditsCharged).toBe(0);
    expect(offlineResult.output.tasks.length).toBeGreaterThan(0);

    const guestResult = await extractProposalsForNote({
      note,
      existingTasks: [],
      apiBaseUrl: 'https://api.example.test',
      isAuthenticated: false,
      isOnline: true,
      locale: 'es',
      fetchImpl: fetchSpy,
      now: FIXED_NOW,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(guestResult.source).toBe('local');
  });

  it('calls POST /v1/ai/extract with credentials include when authenticated and online', async () => {
    const note = createSampleNote();
    const remoteOutput: AiExtractionOutput = {
      suggestedTitle: 'Planificación semanal',
      summary: '1 tarea detectada',
      detectedLanguage: 'es',
      tags: [],
      tasks: [
        {
          type: 'task',
          title: 'Enviar presupuesto al cliente',
          description: null,
          priority: 'high',
          dueAt: '2026-12-07T15:00:00.000Z',
          estimatedMinutes: 30,
          sourceQuote: 'Enviar presupuesto al cliente hoy a las 15:00',
          confidence: 0.96,
          reconciliationAction: 'create',
        },
      ],
      events: [],
      inMindItems: [],
    };

    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        output: remoteOutput,
        extraction: {
          modelId: 'cedar-fast-v1',
          creditsCharged: 1,
        },
        creditsRemaining: 81,
        actionType: 'text_extract',
      }),
    );

    const result = await extractProposalsForNote({
      note,
      existingTasks: [],
      apiBaseUrl: 'https://api.example.test/',
      isAuthenticated: true,
      isOnline: true,
      locale: 'es',
      fetchImpl: fetchSpy,
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.example.test/v1/ai/extract',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
      }),
    );
    expect(result.source).toBe('remote');
    expect(result.modelId).toBe('cedar-fast-v1');
    expect(result.creditsCharged).toBe(1);
    expect(result.creditsRemaining).toBe(81);
    expect(result.output.tasks[0]?.title).toBe('Enviar presupuesto al cliente');
  });

  it('throws typed AiQuotaError on HTTP 402 INSUFFICIENT_CREDITS without falling back', async () => {
    const note = createSampleNote();
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'INSUFFICIENT_CREDITS',
            message: 'Sin créditos suficientes',
          },
        },
        402,
      ),
    );

    await expect(
      extractProposalsForNote({
        note,
        apiBaseUrl: 'https://api.example.test',
        isAuthenticated: true,
        isOnline: true,
        locale: 'es',
        fetchImpl: fetchSpy,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AiQuotaError);
      expect(isAiQuotaError(error)).toBe(true);
      return true;
    });
  });

  it('runs surgical quick actions locally for make_task, extract_subtasks, summarize, and clarify', async () => {
    const taskRes = await runSelectionQuickAction({
      action: 'make_task',
      selectedText: 'Enviar contrato actualizado mañana (urgente)',
      locale: 'es',
      now: FIXED_NOW,
    });
    expect(taskRes.task?.priority).toBe('high');
    expect(taskRes.task?.title).toContain('Enviar contrato actualizado');

    const subtasksRes = await runSelectionQuickAction({
      action: 'extract_subtasks',
      selectedText: 'Preparar demo; revisar métricas y luego compartir enlaces con el equipo',
      locale: 'es',
    });
    expect(subtasksRes.subtasks && subtasksRes.subtasks.length >= 2).toBe(true);

    const summaryRes = await runSelectionQuickAction({
      action: 'summarize',
      selectedText:
        'Revisamos los tiempos de entrega del trimestre. El equipo acordó priorizar el editor antes del viernes. También se ajustaron las metas de rendimiento.',
      locale: 'es',
    });
    expect(summaryRes.summary).toBeTruthy();

    const clarifyRes = await runSelectionQuickAction({
      action: 'clarify',
      selectedText: '- bueno, revisar los textos pendientes del formulario',
      locale: 'es',
    });
    expect(clarifyRes.text).toBe('- Revisar los textos pendientes del formulario');
  });

  it('parses remote /v1/ai/quick-action response envelope and throws AiQuotaError on 402', async () => {
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        action: 'clarify',
        output: {
          action: 'clarify',
          summary: null,
          clarifiedText: 'Revisar los textos pendientes del formulario.',
          task: null,
          subtasks: [],
        },
        modelId: 'cedar/fast-v1',
        creditsCharged: 1,
        creditsRemaining: 80,
        extraction: null,
      }),
    );

    const remoteRes = await runSelectionQuickAction({
      action: 'clarify',
      selectedText: 'bueno revisar textos del formulario',
      noteId: 'note-1',
      apiBaseUrl: 'https://api.example.test',
      isAuthenticated: true,
      isOnline: true,
      locale: 'es',
      fetchImpl: fetchSpy,
    });

    expect(remoteRes.source).toBe('remote');
    expect(remoteRes.creditsCharged).toBe(1);
    expect(remoteRes.text).toBe('Revisar los textos pendientes del formulario.');

    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ error: { code: 'INSUFFICIENT_CREDITS', message: 'Sin créditos' } }, 402),
    );

    await expect(
      runSelectionQuickAction({
        action: 'summarize',
        selectedText: 'Texto largo de prueba',
        apiBaseUrl: 'https://api.example.test',
        isAuthenticated: true,
        isOnline: true,
        locale: 'es',
        fetchImpl: fetchSpy,
      }),
    ).rejects.toBeInstanceOf(AiQuotaError);
  });

  it('persists and deduplicates local AI activity in localStorage safely under StrictMode double writes', () => {
    const entry = {
      id: 'act-strict-1',
      noteId: 'note-1',
      userId: 'user-a',
      actionType: 'text_extract' as const,
      status: 'completed' as const,
      creditsCharged: 0,
      modelId: 'local-heuristic',
      itemsCreated: 3,
      summary: '3 tareas detectadas',
      mode: 'local' as const,
    };

    appendLocalAiActivity('user-a', entry);
    appendLocalAiActivity('user-a', { ...entry, itemsCreated: 4 });

    const storedA = readLocalAiActivity('user-a');
    expect(storedA).toHaveLength(1);
    expect(storedA[0]?.id).toBe('act-strict-1');
    expect(storedA[0]?.itemsCreated).toBe(4);
    expect(readLocalAiActivity('user-b')).toHaveLength(0);
    expect(window.localStorage.getItem('cedar-ai-activity-v1:user-a')).toBeTruthy();
  });
});

describe('AiProposalTray', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders ThinkingStatus shimmer while analyzing', () => {
    render(
      <AiProposalTray extraction={null} isAnalyzing={true} thinkingState="thinking" locale="es" />,
    );

    expect(screen.getByTestId('ai-proposal-thinking')).toBeInTheDocument();
    expect(screen.getByText('Analizando nota…')).toBeInTheDocument();
  });

  it('supports inline title editing, accept-single, dismiss-single, accept-all, and sourceQuote hover/focus highlight', () => {
    const note = createSampleNote();
    const extraction = extractLocalHeuristic(note.body, [createExistingTask()], 'es', FIXED_NOW);
    const onAcceptTask = vi.fn();
    const onAcceptAll = vi.fn();
    const onDismissProposal = vi.fn();
    const onHoverSourceQuote = vi.fn();
    const onReanalyze = vi.fn();

    render(
      <AiProposalTray
        extraction={extraction}
        locale="es"
        now={FIXED_NOW}
        onAcceptTask={onAcceptTask}
        onAcceptAll={onAcceptAll}
        onDismissProposal={onDismissProposal}
        onHoverSourceQuote={onHoverSourceQuote}
        onReanalyze={onReanalyze}
      />,
    );

    // Header & already-synced footnote for the noop task
    expect(screen.getByText('Propuestas de la nota')).toBeInTheDocument();
    expect(screen.getByTestId('ai-proposal-noop-note')).toHaveTextContent(
      '1 ya registrada en tus tareas',
    );

    // Hover and focus highlight on task row
    const taskRow = screen.getByTestId('proposal-task-0');
    fireEvent.mouseEnter(taskRow);
    expect(onHoverSourceQuote).toHaveBeenCalledWith(extraction.tasks[0]?.sourceQuote);
    fireEvent.mouseLeave(taskRow);
    expect(onHoverSourceQuote).toHaveBeenLastCalledWith(null);

    // Inline edit task title and accept single
    const titleInput = within(taskRow).getByRole('textbox');
    fireEvent.focus(titleInput);
    expect(onHoverSourceQuote).toHaveBeenLastCalledWith(extraction.tasks[0]?.sourceQuote);
    fireEvent.change(titleInput, { target: { value: 'Enviar presupuesto final Q4' } });

    const acceptBtn = within(taskRow).getByRole('button', {
      name: /Aceptar: Enviar presupuesto final Q4/i,
    });
    fireEvent.click(acceptBtn);

    expect(onAcceptTask).toHaveBeenCalledTimes(1);
    expect(onAcceptTask.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        title: 'Enviar presupuesto final Q4',
        priority: 'high',
      }),
    );
    expect(screen.queryByTestId('proposal-task-0')).not.toBeInTheDocument();

    // Dismiss the in-mind proposal
    const inMindRow = screen.getByTestId('proposal-in-mind-0');
    const dismissBtn = within(inMindRow).getByRole('button', { name: /Descartar:/i });
    fireEvent.click(dismissBtn);
    expect(onDismissProposal).toHaveBeenCalledWith(
      'in_mind',
      0,
      extraction.inMindItems[0]?.sourceQuote,
    );
    expect(screen.queryByTestId('proposal-in-mind-0')).not.toBeInTheDocument();

    // Re-analyze icon button triggers callback
    fireEvent.click(screen.getByRole('button', { name: 'Re-analizar' }));
    expect(onReanalyze).toHaveBeenCalledTimes(1);

    // Accept all remaining proposals (the event)
    fireEvent.click(screen.getByRole('button', { name: 'Aceptar todo' }));
    expect(onAcceptAll).toHaveBeenCalledTimes(1);
    expect(onAcceptAll.mock.calls[0]?.[0]?.events).toHaveLength(1);
    expect(onAcceptAll.mock.calls[0]?.[0]?.tasks).toHaveLength(0);
    expect(screen.queryByTestId('ai-proposal-tray')).not.toBeInTheDocument();
  });

  it('supports dismiss-all and preserves sourceQuote highlight when moving focus within a row', () => {
    const extraction = extractLocalHeuristic(
      [
        '- Send quarterly deck tomorrow at 2pm (urgent)',
        '- Design sync Friday 10:00',
        '- Keep in mind: explore dark theme contrast',
      ].join('\n'),
      [],
      'en',
      FIXED_NOW,
    );
    expect(extraction.detectedLanguage).toBe('en');
    expect(extraction.tasks).toHaveLength(1);
    expect(extraction.events).toHaveLength(1);
    expect(extraction.inMindItems).toHaveLength(1);

    const onDismissAll = vi.fn();
    const onHoverSourceQuote = vi.fn();

    render(
      <AiProposalTray
        extraction={extraction}
        locale="en"
        now={FIXED_NOW}
        onDismissAll={onDismissAll}
        onHoverSourceQuote={onHoverSourceQuote}
      />,
    );

    const taskRow = screen.getByTestId('proposal-task-0');
    const titleInput = within(taskRow).getByRole('textbox');
    const acceptBtn = within(taskRow).getByRole('button', { name: /^Accept:/i });

    fireEvent.focus(titleInput);
    expect(onHoverSourceQuote).toHaveBeenLastCalledWith(extraction.tasks[0]?.sourceQuote);

    // Blurring from input into the same row's accept button must NOT clear highlight
    fireEvent.blur(titleInput, { relatedTarget: acceptBtn });
    expect(onHoverSourceQuote).toHaveBeenLastCalledWith(extraction.tasks[0]?.sourceQuote);

    // Blurring outside the row clears highlight
    fireEvent.blur(acceptBtn, { relatedTarget: document.body });
    expect(onHoverSourceQuote).toHaveBeenLastCalledWith(null);

    // Pointer hover (pointerEnter / pointerLeave) works on event & in-mind rows too
    const eventRow = screen.getByTestId('proposal-event-0');
    fireEvent.pointerEnter(eventRow);
    expect(onHoverSourceQuote).toHaveBeenLastCalledWith(extraction.events[0]?.sourceQuote);
    fireEvent.pointerLeave(eventRow);
    expect(onHoverSourceQuote).toHaveBeenLastCalledWith(null);

    const inMindRow = screen.getByTestId('proposal-in-mind-0');
    const inMindInput = within(inMindRow).getByRole('textbox');
    fireEvent.mouseOver(inMindInput);
    expect(onHoverSourceQuote).toHaveBeenLastCalledWith(extraction.inMindItems[0]?.sourceQuote);
    fireEvent.mouseLeave(inMindRow);
    expect(onHoverSourceQuote).toHaveBeenLastCalledWith(null);

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss all' }));
    expect(onDismissAll).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('ai-proposal-tray')).not.toBeInTheDocument();
  });

  it('displays calm zero-data-loss notice when quotaError is INSUFFICIENT_CREDITS', () => {
    render(<AiProposalTray extraction={null} quotaError="INSUFFICIENT_CREDITS" locale="es" />);

    const banner = screen.getByTestId('ai-quota-banner');
    expect(banner).toBeInTheDocument();
    expect(banner).toHaveTextContent(
      'Sin créditos de IA disponibles. Tu nota se guardó sin cambios.',
    );
  });
});

describe('AiSelectionBar', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('stays hidden on empty selection and fires all 3 surgical quick actions when text is selected', () => {
    const onSelectAction = vi.fn();
    const { rerender } = render(
      <AiSelectionBar selectedText="   " onSelectAction={onSelectAction} locale="es" />,
    );
    expect(screen.queryByTestId('ai-selection-bar')).not.toBeInTheDocument();

    rerender(
      <AiSelectionBar
        selectedText="Preparar resumen del trimestre para el comité"
        anchorRect={{ top: 180, left: 260, width: 120, height: 22 }}
        onSelectAction={onSelectAction}
        locale="es"
      />,
    );

    const toolbar = screen.getByRole('toolbar', { name: 'Acciones para la selección' });
    expect(toolbar).toBeInTheDocument();

    const makeTaskBtn = screen.getByRole('button', { name: 'Crear tarea' });
    const subtasksBtn = screen.getByRole('button', { name: 'Dividir en subtareas' });
    const summarizeBtn = screen.getByRole('button', { name: 'Resumir' });

    // Mousedown preserves editor selection
    const mousedownNotCancelled = fireEvent.mouseDown(makeTaskBtn);
    expect(mousedownNotCancelled).toBe(false);

    fireEvent.click(makeTaskBtn);
    fireEvent.click(subtasksBtn);
    fireEvent.click(summarizeBtn);

    expect(onSelectAction).toHaveBeenNthCalledWith(
      1,
      'make_task',
      'Preparar resumen del trimestre para el comité',
    );
    expect(onSelectAction).toHaveBeenNthCalledWith(
      2,
      'extract_subtasks',
      'Preparar resumen del trimestre para el comité',
    );
    expect(onSelectAction).toHaveBeenNthCalledWith(
      3,
      'summarize',
      'Preparar resumen del trimestre para el comité',
    );
  });

  it('supports keyboard arrow navigation, Escape dismiss, and ignores clicks while busy', () => {
    const onSelectAction = vi.fn();
    const onDismiss = vi.fn();

    const { rerender } = render(
      <AiSelectionBar
        selectedText="Revisar despliegue"
        onSelectAction={onSelectAction}
        onDismiss={onDismiss}
        locale="es"
      />,
    );

    const makeTaskBtn = screen.getByRole('button', { name: 'Crear tarea' });
    const subtasksBtn = screen.getByRole('button', { name: 'Dividir en subtareas' });
    const summarizeBtn = screen.getByRole('button', { name: 'Resumir' });

    makeTaskBtn.focus();
    fireEvent.keyDown(makeTaskBtn, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(subtasksBtn);

    fireEvent.keyDown(subtasksBtn, { key: 'End' });
    expect(document.activeElement).toBe(summarizeBtn);

    fireEvent.keyDown(summarizeBtn, { key: 'Escape' });
    expect(onDismiss).toHaveBeenCalledTimes(1);

    // Busy state sets aria-disabled and blocks re-triggering
    rerender(
      <AiSelectionBar
        selectedText="Revisar despliegue"
        pendingAction="summarize"
        onSelectAction={onSelectAction}
        onDismiss={onDismiss}
        locale="es"
      />,
    );
    expect(screen.getByRole('button', { name: 'Crear tarea' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Crear tarea' }));
    expect(onSelectAction).not.toHaveBeenCalled();
  });
});

describe('AiActivityPanel', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders recent activity entries with relative time, model/mode, accepted counts, tabular credits, and compact CreditMeter', () => {
    const onClose = vi.fn();
    const entries: AiActivityDisplayEntry[] = [
      {
        id: 'act-1',
        noteId: 'note-1',
        userId: 'user-ada',
        actionType: 'text_extract',
        status: 'completed',
        creditsCharged: 1,
        modelId: 'cedar/fast-extract-v1',
        itemsCreated: 3,
        itemsUpdated: 1,
        itemsDismissed: 0,
        itemsAccepted: 3,
        summary: 'Se detectaron 3 tareas y 1 evento',
        errorCode: null,
        createdAt: '2026-12-07T08:55:00.000Z',
        completedAt: '2026-12-07T08:55:02.000Z',
        mode: 'remote',
      },
      {
        id: 'act-2',
        noteId: 'note-1',
        userId: 'user-ada',
        actionType: 'text_extract',
        status: 'completed',
        creditsCharged: 0,
        modelId: 'local-heuristic',
        itemsCreated: 1,
        itemsUpdated: 0,
        itemsDismissed: 0,
        summary: null,
        errorCode: null,
        createdAt: '2026-12-07T08:00:00.000Z',
        completedAt: '2026-12-07T08:00:00.000Z',
        mode: 'local',
        quickAction: 'make_task',
      },
    ];

    render(
      <AiActivityPanel
        entries={entries}
        credits={createSampleCredits()}
        locale="es"
        now={FIXED_NOW}
        onClose={onClose}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Actividad IA' })).toBeInTheDocument();
    expect(screen.getByTestId('ai-activity-credit-meter')).toBeInTheDocument();

    const firstRow = screen.getByTestId('ai-activity-row-act-1');
    expect(firstRow).toHaveTextContent('Análisis de nota');
    expect(firstRow).toHaveTextContent('Hace 5 min');
    expect(firstRow).toHaveTextContent('fast-extract-v1');
    expect(firstRow).toHaveTextContent('3 creados · 1 actualizado');
    expect(firstRow).toHaveTextContent('1 crédito');

    const secondRow = screen.getByTestId('ai-activity-row-act-2');
    expect(secondRow).toHaveTextContent('Crear tarea desde selección');
    expect(secondRow).toHaveTextContent('Hace 1 h');
    expect(secondRow).toHaveTextContent('Local');
    expect(secondRow).toHaveTextContent('0 créditos');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders a quiet empty state when no activity entries exist', () => {
    render(<AiActivityPanel entries={[]} credits={null} locale="es" now={FIXED_NOW} />);

    expect(screen.getByTestId('ai-activity-empty')).toBeInTheDocument();
    expect(screen.getByText('Aún no hay actividad registrada')).toBeInTheDocument();
    expect(screen.queryByTestId('ai-activity-credit-meter')).not.toBeInTheDocument();
  });

  it('renders refunded status and clear-history action cleanly in English locale', () => {
    const onClearLocalHistory = vi.fn();
    const refundedEntry: AiActivityDisplayEntry = {
      id: 'act-refund-1',
      noteId: 'note-2',
      userId: 'user-ada',
      actionType: 'reconcile',
      status: 'refunded',
      creditsCharged: 1,
      modelId: 'cedar/reconcile-v1',
      itemsCreated: 0,
      itemsUpdated: 0,
      itemsDismissed: 0,
      summary: 'Upstream validation failed; credit returned',
      errorCode: 'INTERNAL_ERROR',
      createdAt: '2026-12-06T09:00:00.000Z',
      completedAt: '2026-12-06T09:00:03.000Z',
      mode: 'remote',
    };

    render(
      <AiActivityPanel
        entries={[refundedEntry]}
        locale="en"
        now={FIXED_NOW}
        onClearLocalHistory={onClearLocalHistory}
      />,
    );

    const row = screen.getByTestId('ai-activity-row-act-refund-1');
    expect(row).toHaveTextContent('Note reconciliation');
    expect(row).toHaveTextContent('Yesterday');
    expect(row).toHaveTextContent('Refunded');

    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    expect(onClearLocalHistory).toHaveBeenCalledTimes(1);
  });
});
