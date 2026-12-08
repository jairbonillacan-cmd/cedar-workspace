import { createCedarApiClient } from '@cedar/api-client';
import {
  type AiExtractionOutput,
  AiExtractionOutputSchema,
  type CreditSummary,
  type Note,
} from '@cedar/domain';
import { InMemorySyncStorage, type SyncSnapshot } from '@cedar/sync-core';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type AiActivityDisplayEntry,
  AiActivityPanel,
} from '../src/features/notes/AiActivityPanel';
import { AiProposalTray } from '../src/features/notes/AiProposalTray';
import { AiSelectionBar } from '../src/features/notes/AiSelectionBar';
import { AI_EXTRACT_DEBOUNCE_MS, TasksSidePanel } from '../src/features/notes/TasksSidePanel';
import {
  AiQuotaError,
  AiRemoteError,
  appendLocalAiActivity,
  extractLocalHeuristic,
  extractProposalsForNote,
  isAiQuotaError,
  isAiRemoteError,
  readLocalAiActivity,
  runSelectionQuickAction,
} from '../src/features/notes/aiLocalExtractor';
import {
  AI_SYNC_MODE_STORAGE_KEY,
  readAiSyncMode,
  writeAiSyncMode,
} from '../src/features/notes/aiNoteScheduler';
import {
  buildNoteContentFingerprint,
  hasNoteExtractableContent,
  mergeAiActivityEntries,
} from '../src/features/notes/useNoteAiOrchestrator';
import type { WorkspaceAttachment } from '../src/features/notes/useNotesWorkspace';
import type { WorkspaceTaskItem } from '../src/features/notes/useWorkspaceTasks';
import { AuthProvider } from '../src/lib/auth-context';
import { ClientsProvider, createWebSyncEngine, resetWebClients } from '../src/lib/clients';
import { I18nProvider } from '../src/lib/i18n';
import { RouterProvider, useRouter } from '../src/lib/router';
import { ThemeProvider } from '../src/lib/theme';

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

  it('calls same-origin /v1/ai/extract when apiBaseUrl is empty string (single-origin production)', async () => {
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
          modelId: 'deepseek/deepseek-v4.1-flash',
          creditsCharged: 1,
        },
        creditsRemaining: 99,
        actionType: 'text_extract',
      }),
    );

    const result = await extractProposalsForNote({
      note,
      existingTasks: [],
      apiBaseUrl: '',
      isAuthenticated: true,
      isOnline: true,
      locale: 'es',
      fetchImpl: fetchSpy,
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      '/v1/ai/extract',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
      }),
    );
    expect(result.source).toBe('remote');
    expect(result.modelId).toBe('deepseek/deepseek-v4.1-flash');
  });

  it('propagates AiRemoteError instead of silently falling back to local-heuristic when authenticated and online', async () => {
    const note = createSampleNote();

    // Server 500 error
    const serverErrorFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Upstream failure' } }, 500),
      );
    await expect(
      extractProposalsForNote({
        note,
        apiBaseUrl: '',
        isAuthenticated: true,
        isOnline: true,
        locale: 'es',
        fetchImpl: serverErrorFetch,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AiRemoteError);
      expect(isAiRemoteError(error)).toBe(true);
      expect((error as AiRemoteError).status).toBe(500);
      return true;
    });

    // Server 404 (unsynced note)
    const notFoundFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse({ error: { code: 'NOT_FOUND', message: 'Note not found' } }, 404),
      );
    await expect(
      extractProposalsForNote({
        note,
        apiBaseUrl: '',
        isAuthenticated: true,
        isOnline: true,
        locale: 'es',
        fetchImpl: notFoundFetch,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AiRemoteError);
      expect((error as AiRemoteError).code).toBe('NOT_FOUND');
      expect((error as AiRemoteError).message).toContain('sincronizando');
      return true;
    });

    // Network failure
    const networkFailFetch = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed fetch'));
    await expect(
      extractProposalsForNote({
        note,
        apiBaseUrl: '',
        isAuthenticated: true,
        isOnline: true,
        locale: 'es',
        fetchImpl: networkFailFetch,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AiRemoteError);
      expect((error as AiRemoteError).status).toBe(0);
      return true;
    });
  });

  it('uses a 2000ms automatic extraction debounce to avoid burning credits while typing', () => {
    expect(AI_EXTRACT_DEBOUNCE_MS).toBe(2000);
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

  it('calls same-origin /v1/ai/quick-action when apiBaseUrl is empty string and throws AiRemoteError on server failure', async () => {
    const fetchSpy = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          action: 'make_task',
          output: {
            action: 'make_task',
            summary: 'Enviar contrato',
            clarifiedText: null,
            task: {
              type: 'task',
              title: 'Enviar contrato al cliente',
              description: null,
              priority: 'high',
              dueAt: null,
              estimatedMinutes: 15,
              sourceQuote: 'Enviar contrato al cliente',
              confidence: 0.94,
              reconciliationAction: 'create',
            },
            subtasks: [],
          },
          modelId: 'deepseek/deepseek-v4.1-flash',
          creditsCharged: 1,
          creditsRemaining: 79,
          extraction: null,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Upstream failure' } }, 502),
      );

    const sameOriginRes = await runSelectionQuickAction({
      action: 'make_task',
      selectedText: 'Enviar contrato al cliente',
      noteId: 'note-1',
      apiBaseUrl: '',
      isAuthenticated: true,
      isOnline: true,
      locale: 'es',
      fetchImpl: fetchSpy,
    });

    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      '/v1/ai/quick-action',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
      }),
    );
    expect(sameOriginRes.source).toBe('remote');
    expect(sameOriginRes.modelId).toBe('deepseek/deepseek-v4.1-flash');

    await expect(
      runSelectionQuickAction({
        action: 'make_task',
        selectedText: 'Enviar contrato al cliente',
        noteId: 'note-1',
        apiBaseUrl: '',
        isAuthenticated: true,
        isOnline: true,
        locale: 'es',
        fetchImpl: fetchSpy,
      }),
    ).rejects.toBeInstanceOf(AiRemoteError);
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

  it('displays accessible error banner with Retry action when remote AI fails', () => {
    const onReanalyze = vi.fn();
    render(
      <AiProposalTray
        extraction={null}
        errorMessage="No se pudo completar el análisis con IA en el servidor. Intenta de nuevo."
        locale="es"
        onReanalyze={onReanalyze}
      />,
    );

    const banner = screen.getByTestId('ai-error-banner');
    expect(banner).toHaveAttribute('role', 'alert');
    expect(banner).toHaveTextContent(
      'No se pudo completar el análisis con IA en el servidor. Intenta de nuevo.',
    );
    fireEvent.click(within(banner).getByRole('button', { name: 'Reintentar' }));
    expect(onReanalyze).toHaveBeenCalledTimes(1);
  });

  it('resolves schedule conflicts in 1 click via suggestedAlternativeSlot and cycles task priority before accepting', () => {
    const startBase = new Date(2026, 11, 8, 10, 0, 0, 0);
    const endBase = new Date(2026, 11, 8, 11, 0, 0, 0);
    const altStart = new Date(2026, 11, 8, 13, 30, 0, 0);
    const altEnd = new Date(2026, 11, 8, 14, 30, 0, 0);

    const extraction: AiExtractionOutput = {
      suggestedTitle: 'Revisión trimestral',
      summary: '1 tarea y 1 evento',
      detectedLanguage: 'es',
      tags: [],
      tasks: [
        {
          type: 'task',
          title: 'Preparar diapositivas',
          description: null,
          priority: 'low',
          dueAt: null,
          estimatedMinutes: 30,
          sourceQuote: 'Preparar diapositivas',
          confidence: 0.9,
          reconciliationAction: 'create',
        },
      ],
      events: [
        {
          type: 'event',
          title: 'Sync con diseño',
          description: null,
          startAt: startBase.toISOString(),
          endAt: endBase.toISOString(),
          allDay: false,
          location: 'Sala 2',
          conflictDetected: true,
          suggestedAlternativeSlot: {
            startAt: altStart.toISOString(),
            endAt: altEnd.toISOString(),
            source: 'internal',
          },
          sourceQuote: 'Sync con diseño mañana a las 10:00',
          confidence: 0.92,
          reconciliationAction: 'create',
        },
      ],
      inMindItems: [],
    };

    const onAcceptTask = vi.fn();
    const onAcceptEvent = vi.fn();

    render(
      <AiProposalTray
        extraction={extraction}
        locale="es"
        now={FIXED_NOW}
        onAcceptTask={onAcceptTask}
        onAcceptEvent={onAcceptEvent}
      />,
    );

    // 1. Cycle task priority: low -> medium -> high -> low -> medium
    const priorityBtn = screen.getByTestId('proposal-task-priority-0');
    expect(priorityBtn).toHaveAttribute('data-priority', 'low');
    expect(priorityBtn).toHaveAttribute('aria-label', 'Prioridad: Baja. Cambiar prioridad');

    fireEvent.click(priorityBtn);
    expect(priorityBtn).toHaveAttribute('data-priority', 'medium');
    expect(priorityBtn).toHaveAttribute('aria-label', 'Prioridad: Media. Cambiar prioridad');

    fireEvent.click(priorityBtn);
    expect(priorityBtn).toHaveAttribute('data-priority', 'high');
    expect(priorityBtn).toHaveAttribute('aria-label', 'Prioridad: Alta. Cambiar prioridad');

    fireEvent.click(priorityBtn);
    expect(priorityBtn).toHaveAttribute('data-priority', 'low');

    fireEvent.click(priorityBtn);
    expect(priorityBtn).toHaveAttribute('data-priority', 'medium');

    const taskRow = screen.getByTestId('proposal-task-0');
    fireEvent.click(within(taskRow).getByRole('button', { name: /^Aceptar:/ }));
    expect(onAcceptTask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Preparar diapositivas',
        priority: 'medium',
      }),
      0,
    );

    // 2. Click 1-click conflict resolution pill -> patches startAt/endAt and clears warning
    const eventRow = screen.getByTestId('proposal-event-0');
    expect(within(eventRow).getByText('Conflicto de horario')).toBeInTheDocument();

    const altSlotPill = screen.getByTestId('proposal-event-alt-slot-0');
    expect(altSlotPill).toHaveTextContent('Usar 13:30–14:30');
    fireEvent.click(altSlotPill);

    expect(within(eventRow).queryByText('Conflicto de horario')).not.toBeInTheDocument();
    expect(screen.queryByTestId('proposal-event-alt-slot-0')).not.toBeInTheDocument();
    expect(eventRow).toHaveTextContent('13:30–14:30');

    fireEvent.click(within(eventRow).getByRole('button', { name: /^Aceptar:/ }));
    expect(onAcceptEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Sync con diseño',
        startAt: altStart.toISOString(),
        endAt: altEnd.toISOString(),
        conflictDetected: false,
      }),
      0,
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

describe('TasksSidePanel remote sync & single-origin AI extraction', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetWebClients();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('flushes note save and syncs to D1 before calling same-origin /v1/ai/extract, and surfaces remote errors without local fallback', async () => {
    const events: string[] = [];
    const note = createSampleNote({
      id: 'note-sync-before-ai',
      userId: 'user-auth-1',
      aiEnabled: false,
    });

    const authSessionPayload = {
      user: {
        id: 'user-auth-1',
        name: 'Ada Lovelace',
        email: 'ada@example.com',
        emailVerified: true,
        image: null,
        locale: 'es',
        timezone: 'America/Mexico_City',
        themeMode: 'light',
        paletteId: 'graphite',
        reduceMotion: false,
        defaultAiEnabled: false,
        createdAt: FIXED_NOW.toISOString(),
        updatedAt: FIXED_NOW.toISOString(),
      },
      session: {
        id: 'sess-1',
        userId: 'user-auth-1',
        expiresAt: '2027-01-01T00:00:00.000Z',
        createdAt: FIXED_NOW.toISOString(),
        updatedAt: FIXED_NOW.toISOString(),
      },
    };

    const apiClient = createCedarApiClient({
      baseUrl: '',
      fetchImpl: async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('/api/auth/get-session')) {
          return jsonResponse(authSessionPayload);
        }
        if (url.includes('/v1/credits/summary')) {
          return jsonResponse(createSampleCredits());
        }
        if (
          url.includes('/v1/tasks') ||
          url.includes('/v1/calendar') ||
          url.includes('/v1/in-mind')
        ) {
          return jsonResponse({ items: [] });
        }
        return jsonResponse(null);
      },
    });
    const syncEngine = createWebSyncEngine(apiClient, new InMemorySyncStorage(), {
      syncHintDebounceMs: 0,
    });

    const onFlushNoteSave = vi.fn(async (noteId?: string) => {
      events.push(`flush:${noteId ?? ''}`);
    });
    let syncCallCount = 0;
    const onSyncNow = vi.fn(async (): Promise<SyncSnapshot> => {
      syncCallCount += 1;
      events.push(`sync:${syncCallCount}`);
      return {
        state: 'idle',
        cursor: syncCallCount,
        pendingMutationsCount: syncCallCount === 1 ? 1 : 0,
        pendingAttachmentsCount: 0,
        lastSyncedAt: FIXED_NOW.toISOString(),
        lastErrorCode: null,
        lastErrorMessage: null,
      };
    });

    let extractCallCount = 0;
    const globalFetchSpy = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === '/v1/ai/extract') {
        extractCallCount += 1;
        events.push(`extract:${extractCallCount}`);
        if (extractCallCount === 1) {
          return jsonResponse({
            output: {
              suggestedTitle: 'Planificación semanal',
              summary: '1 tarea',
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
                  sourceQuote: 'Enviar presupuesto al cliente hoy a las 15:00 (urgente) #finanzas',
                  confidence: 0.95,
                  reconciliationAction: 'create',
                },
              ],
              events: [],
              inMindItems: [],
            },
            extraction: {
              modelId: 'deepseek/deepseek-v4.1-flash',
              creditsCharged: 1,
            },
            creditsRemaining: 81,
            actionType: 'text_extract',
          });
        }
        return jsonResponse(
          { error: { code: 'INTERNAL_ERROR', message: 'OpenRouter timeout' } },
          502,
        );
      }
      return jsonResponse({ items: [] });
    });
    vi.stubGlobal('fetch', globalFetchSpy);

    const renderPanel = (activeNote: Note) => (
      <ThemeProvider initialMode="light">
        <I18nProvider initialLocale="es">
          <ClientsProvider apiClient={apiClient} syncEngine={syncEngine}>
            <AuthProvider syncWebSocket={false}>
              <RouterProvider initialUrl="/notes">
                <TasksSidePanel
                  activeNote={activeNote}
                  isOnline={true}
                  onFlushNoteSave={onFlushNoteSave}
                  onSyncNow={onSyncNow}
                />
              </RouterProvider>
            </AuthProvider>
          </ClientsProvider>
        </I18nProvider>
      </ThemeProvider>
    );

    const { rerender } = render(renderPanel(note));

    // Wait for AuthProvider to resolve authenticated user
    await waitFor(() => {
      expect(screen.getByText('82')).toBeInTheDocument();
    });

    // Enable AI -> triggers immediate flush + sync (including follow-up drain) -> same-origin /v1/ai/extract
    rerender(renderPanel({ ...note, aiEnabled: true }));

    const tray = await screen.findByTestId('ai-proposal-tray');
    expect(within(tray).getByDisplayValue('Enviar presupuesto al cliente')).toBeInTheDocument();
    expect(events).toEqual(['flush:note-sync-before-ai', 'sync:1', 'sync:2', 'extract:1']);

    // Activity log must record the real OpenRouter model, NOT local-heuristic
    const activity = readLocalAiActivity('user-auth-1');
    expect(activity[0]?.modelId).toBe('deepseek/deepseek-v4.1-flash');
    expect(activity[0]?.mode).toBe('remote');

    // Re-analyze fails with 502 -> must surface ai-error-banner instead of falling back to local-heuristic
    fireEvent.click(within(tray).getByRole('button', { name: 'Re-analizar' }));

    const errorBanner = await screen.findByTestId('ai-error-banner');
    expect(errorBanner).toHaveAttribute('role', 'alert');
    expect(errorBanner).toHaveTextContent('No se pudo completar el análisis con IA en el servidor');
    const latestActivity = readLocalAiActivity('user-auth-1');
    expect(latestActivity[0]?.status).toBe('failed');
    expect(latestActivity[0]?.modelId).toBeNull();
  });

  it('defaults readAiSyncMode() to review (PRD RF-09) and respects explicit auto selection', () => {
    window.localStorage.removeItem(AI_SYNC_MODE_STORAGE_KEY);
    expect(readAiSyncMode()).toBe('review');

    window.localStorage.setItem(AI_SYNC_MODE_STORAGE_KEY, 'unknown-value');
    expect(readAiSyncMode()).toBe('review');

    writeAiSyncMode('auto');
    expect(readAiSyncMode()).toBe('auto');

    writeAiSyncMode('review');
    expect(readAiSyncMode()).toBe('review');
  });

  it('treats media-only notes with confirmed attachments as extractable and fingerprints attachment state', () => {
    const emptyNote = createSampleNote({ title: null, body: '', transcript: null });
    expect(hasNoteExtractableContent(emptyNote, [])).toBe(false);

    const queuedAudio: WorkspaceAttachment = {
      id: 'att-audio-queued',
      noteId: emptyNote.id,
      kind: 'audio',
      fileName: 'nota-voz.webm',
      mimeType: 'audio/webm',
      sizeBytes: 2048,
      status: 'pending',
      source: 'queued',
      durationSeconds: 12,
      widthPx: null,
      heightPx: null,
      pageCount: null,
      createdAt: FIXED_NOW.toISOString(),
    };
    expect(hasNoteExtractableContent(emptyNote, [queuedAudio])).toBe(false);

    const uploadedAudio: WorkspaceAttachment = {
      ...queuedAudio,
      id: 'att-audio-1',
      status: 'uploaded',
      source: 'uploaded',
    };
    expect(hasNoteExtractableContent(emptyNote, [uploadedAudio])).toBe(true);
    expect(buildNoteContentFingerprint(emptyNote, [uploadedAudio])).toContain(
      'att-audio-1:uploaded',
    );
  });

  it('merges and deduplicates server and local AI activity entries by ID in descending order', () => {
    const merged = mergeAiActivityEntries(
      [
        {
          id: 'act-shared',
          noteId: 'note-1',
          userId: 'user-1',
          actionType: 'voice_stt',
          status: 'completed',
          creditsCharged: 2,
          modelId: 'whisper-large-v3-turbo',
          inputTokens: 0,
          outputTokens: 0,
          itemsCreated: 1,
          itemsUpdated: 0,
          itemsDismissed: 0,
          summary: 'Canonical server record',
          errorCode: null,
          createdAt: '2026-12-07T10:00:00.000Z',
          completedAt: '2026-12-07T10:00:02.000Z',
        },
      ],
      [
        {
          id: 'act-shared',
          noteId: 'note-1',
          userId: 'user-1',
          actionType: 'text_extract',
          status: 'completed',
          creditsCharged: 1,
          modelId: 'local-heuristic',
          inputTokens: null,
          outputTokens: null,
          itemsCreated: 1,
          itemsUpdated: 0,
          itemsDismissed: 0,
          summary: 'Duplicate local record',
          errorCode: null,
          createdAt: '2026-12-07T10:00:00.000Z',
          completedAt: '2026-12-07T10:00:01.000Z',
          mode: 'local',
        },
        {
          id: 'act-local-newer',
          noteId: 'note-1',
          userId: 'user-1',
          actionType: 'text_extract',
          status: 'completed',
          creditsCharged: 0,
          modelId: 'local-heuristic',
          inputTokens: null,
          outputTokens: null,
          itemsCreated: 2,
          itemsUpdated: 0,
          itemsDismissed: 0,
          summary: 'Fresh local action',
          errorCode: null,
          createdAt: '2026-12-07T11:00:00.000Z',
          completedAt: '2026-12-07T11:00:01.000Z',
          mode: 'local',
        },
      ],
    );

    expect(merged).toHaveLength(2);
    expect(merged[0]?.id).toBe('act-local-newer');
    expect(merged[1]?.id).toBe('act-shared');
    expect(merged[1]?.summary).toBe('Canonical server record');
    expect(merged[1]?.mode).toBe('remote');
  });

  it('renders a View credits CTA with reset hint in AiProposalTray quota banner and navigates to /settings?tab=credits', () => {
    function RouteProbe() {
      const router = useRouter();
      return (
        <span data-testid="quota-router-location">
          {router.pathname}
          {router.search}
        </span>
      );
    }

    render(
      <RouterProvider initialUrl="/notes">
        <AiProposalTray
          extraction={null}
          quotaError="INSUFFICIENT_CREDITS"
          creditsResetAt="2027-01-01T12:00:00.000Z"
          aiEnabled
          locale="es"
        />
        <RouteProbe />
      </RouterProvider>,
    );

    const quotaBanner = screen.getByTestId('ai-quota-banner');
    expect(quotaBanner).toBeInTheDocument();
    expect(within(quotaBanner).getByTestId('ai-quota-reset-hint')).toHaveTextContent(
      /Se renuevan el/i,
    );

    fireEvent.click(within(quotaBanner).getByTestId('ai-quota-view-credits-btn'));
    expect(screen.getByTestId('quota-router-location')).toHaveTextContent('/settings?tab=credits');
  });
});
