import { useCallback } from 'react';
import type { WorkspaceTaskItem } from './useWorkspaceTasks';

export interface UndoableTaskNotice {
  readonly title: string;
  readonly tone?: 'neutral' | 'success' | 'warning' | 'danger';
  readonly action?: { readonly label: string; readonly onClick: () => void };
}

interface UndoableTaskActionsInput {
  readonly locale: 'es' | 'en';
  readonly allTasks: readonly WorkspaceTaskItem[];
  readonly deleteTask: (taskId: string) => void;
  readonly reinsertTask: (snapshot: WorkspaceTaskItem) => void;
  readonly archiveTask: (taskId: string) => void;
  readonly restoreTask: (taskId: string) => void;
  readonly notify?: (notice: UndoableTaskNotice) => void;
}

/** Delete / archive that confirm with an undoable notice ("Tarea eliminada · Deshacer"). */
export function useUndoableTaskActions({
  locale,
  allTasks,
  deleteTask,
  reinsertTask,
  archiveTask,
  restoreTask,
  notify,
}: UndoableTaskActionsInput): {
  readonly deleteTask: (taskId: string) => void;
  readonly archiveTask: (taskId: string) => void;
} {
  const undoLabel = locale === 'en' ? 'Undo' : 'Deshacer';

  const deleteWithUndo = useCallback(
    (taskId: string) => {
      const snapshot = allTasks.find((task) => task.id === taskId);
      deleteTask(taskId);
      if (snapshot) {
        notify?.({
          title: locale === 'en' ? 'Task deleted' : 'Tarea eliminada',
          action: { label: undoLabel, onClick: () => reinsertTask(snapshot) },
        });
      }
    },
    [allTasks, deleteTask, locale, notify, reinsertTask, undoLabel],
  );

  const archiveWithUndo = useCallback(
    (taskId: string) => {
      archiveTask(taskId);
      notify?.({
        title: locale === 'en' ? 'Task archived' : 'Tarea archivada',
        action: { label: undoLabel, onClick: () => restoreTask(taskId) },
      });
    },
    [archiveTask, locale, notify, restoreTask, undoLabel],
  );

  return { deleteTask: deleteWithUndo, archiveTask: archiveWithUndo };
}
