import { describe, expect, it } from 'vitest';
import {
  AiActivityEntrySchema,
  AiExtractionOutputSchema,
  type ProposedItem,
  ProposedItemSchema,
} from '../src/index';

describe('AI extraction and activity schemas', () => {
  it('parses every ProposedItem discriminated union variant', () => {
    const items: ProposedItem[] = [
      ProposedItemSchema.parse({
        type: 'task',
        title: 'Pagar recibo de luz',
        description: 'Revisar monto en el portal',
        priority: 'high',
        dueAt: '2026-12-08T18:00:00-06:00',
        estimatedMinutes: 15,
        subtasks: ['Entrar al portal', 'Guardar comprobante'],
        sourceQuote: 'pagar la luz antes del martes',
        confidence: 0.94,
        reconciliationAction: 'create',
      }),
      ProposedItemSchema.parse({
        type: 'event',
        title: 'Consulta con Dr. Morales',
        startAt: '2026-12-10T10:00:00-06:00',
        endAt: '2026-12-10T11:00:00-06:00',
        conflictDetected: true,
        suggestedAlternativeSlot: {
          startAt: '2026-12-10T11:30:00-06:00',
          endAt: '2026-12-10T12:30:00-06:00',
          source: 'internal',
        },
        sourceQuote: 'el jueves a las 10 tengo cita con el Dr. Morales',
        confidence: 0.89,
        reconciliationAction: 'create',
      }),
      ProposedItemSchema.parse({
        type: 'in_mind',
        title: 'Investigar seguro del coche',
        context: 'Comparar al menos tres cotizaciones',
        suggestedNudgeDays: 3,
        sourceQuote: 'investigar seguro del coche en estos días',
        confidence: 0.82,
        reconciliationAction: 'create',
      }),
      ProposedItemSchema.parse({
        type: 'tag',
        name: 'Salud',
        slug: 'salud',
        sourceQuote: 'cita con el Dr. Morales',
        confidence: 0.95,
        reconciliationAction: 'noop',
        targetEntityId: 'tag_salud',
      }),
    ];

    expect(items.map((item) => item.type)).toEqual(['task', 'event', 'in_mind', 'tag']);
  });

  it('rejects out-of-range confidence scores', () => {
    expect(
      ProposedItemSchema.safeParse({
        type: 'in_mind',
        title: 'Comprar regalo',
        suggestedNudgeDays: 2,
        sourceQuote: 'pensar regalo',
        confidence: 1.2,
        reconciliationAction: 'create',
      }).success,
    ).toBe(false);

    expect(
      ProposedItemSchema.safeParse({
        type: 'in_mind',
        title: 'Comprar regalo',
        suggestedNudgeDays: 2,
        sourceQuote: 'pensar regalo',
        confidence: -0.1,
        reconciliationAction: 'create',
      }).success,
    ).toBe(false);
  });

  it('validates a complete AiExtractionOutputSchema payload and incremental reconciliation', () => {
    const extraction = AiExtractionOutputSchema.parse({
      suggestedTitle: 'Pendientes de la semana',
      summary: 'Pago de luz, cita médica y cotización de seguro.',
      extractedTextFromMedia: null,
      detectedLanguage: 'es',
      tags: [
        {
          type: 'tag',
          name: 'Finanzas',
          slug: 'finanzas',
          sourceQuote: 'pagar la luz',
          confidence: 0.91,
          reconciliationAction: 'create',
        },
      ],
      tasks: [
        {
          type: 'task',
          title: 'Pagar recibo de luz',
          priority: 'high',
          dueAt: '2026-12-08T18:00:00-06:00',
          sourceQuote: 'pagar la luz antes del martes',
          confidence: 0.96,
          reconciliationAction: 'update',
          targetEntityId: 'task_existing_01',
        },
      ],
      events: [
        {
          type: 'event',
          title: 'Dentista',
          startAt: '2026-12-10T10:00:00-06:00',
          endAt: '2026-12-10T10:45:00-06:00',
          conflictDetected: false,
          sourceQuote: 'dentista jueves 10am',
          confidence: 0.92,
          reconciliationAction: 'create',
        },
      ],
      inMindItems: [
        {
          type: 'in_mind',
          title: 'Cotizar seguro del coche',
          suggestedNudgeDays: 3,
          sourceQuote: 'ver lo del seguro del coche',
          confidence: 0.8,
          reconciliationAction: 'create',
        },
      ],
    });

    expect(extraction.tasks[0]?.targetEntityId).toBe('task_existing_01');
  });

  it('rejects inverted event timestamps and update reconciliation without targetEntityId', () => {
    const invertedEvent = AiExtractionOutputSchema.safeParse({
      suggestedTitle: 'Cita',
      summary: null,
      tags: [],
      tasks: [],
      events: [
        {
          type: 'event',
          title: 'Reunión',
          startAt: '2026-12-10T12:00:00Z',
          endAt: '2026-12-10T11:00:00Z',
          conflictDetected: false,
          sourceQuote: 'reunión a mediodía',
          confidence: 0.85,
          reconciliationAction: 'create',
        },
      ],
      inMindItems: [],
    });
    expect(invertedEvent.success).toBe(false);

    const missingTarget = AiExtractionOutputSchema.safeParse({
      suggestedTitle: 'Reconciliación',
      summary: null,
      tags: [],
      tasks: [
        {
          type: 'task',
          title: 'Enviar factura',
          priority: 'medium',
          sourceQuote: 'enviar factura',
          confidence: 0.9,
          reconciliationAction: 'update',
        },
      ],
      events: [],
      inMindItems: [],
    });
    expect(missingTarget.success).toBe(false);
  });

  it('validates AiActivityEntrySchema', () => {
    const entry = AiActivityEntrySchema.parse({
      id: 'act_01',
      noteId: 'note_01',
      userId: 'user_01',
      actionType: 'reconcile',
      status: 'completed',
      creditsCharged: 1,
      modelId: 'deepseek/deepseek-v4.1-flash',
      itemsCreated: 1,
      itemsUpdated: 2,
      itemsDismissed: 0,
      summary: 'Actualizó 2 tareas existentes y creó 1 evento.',
      errorCode: null,
      createdAt: '2026-12-06T16:10:00Z',
      completedAt: '2026-12-06T16:10:02Z',
    });
    expect(entry.creditsCharged).toBe(1);
  });
});
