import type { SupportedLocale } from '@cedar/i18n';
import { Button, Checkbox, ModalDialog } from '@cedar/ui';
import { AlertCircle } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useAuthState } from '../../lib/auth-context';
import { useApiClient } from '../../lib/clients';
import { useI18n } from '../../lib/i18n';
import { mapApiErrorMessage } from './settings-shared';

interface DeleteDialogCopy {
  readonly modalTitle: string;
  readonly modalDescription: string;
  readonly checkboxLabel: string;
  readonly confirmButton: string;
}

const DELETE_DIALOG_COPY: Readonly<Record<SupportedLocale, DeleteDialogCopy>> = {
  es: {
    modalTitle: 'Eliminar cuenta',
    modalDescription:
      'Esta acción elimina permanentemente tu cuenta, notas, tareas, eventos, adjuntos y conexiones de calendario. No se puede deshacer.',
    checkboxLabel: 'Entiendo que esta acción es permanente y eliminará todos mis datos',
    confirmButton: 'Eliminar cuenta permanentemente',
  },
  en: {
    modalTitle: 'Delete account',
    modalDescription:
      'This permanently removes your account, notes, tasks, events, attachments, and calendar connections. This cannot be undone.',
    checkboxLabel: 'I understand this action is permanent and will delete all my data',
    confirmButton: 'Delete account permanently',
  },
};

export interface SettingsDeleteAccountDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onDeleted: () => void;
}

export function SettingsDeleteAccountDialog({
  open,
  onOpenChange,
  onDeleted,
}: SettingsDeleteAccountDialogProps): ReactNode {
  const { locale, t } = useI18n();
  const { signOut } = useAuthState();
  const apiClient = useApiClient();
  const copy = DELETE_DIALOG_COPY[locale];

  const [deleteConfirmed, setDeleteConfirmed] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const tRef = useRef(t);
  tRef.current = t;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      setDeleteConfirmed(false);
      setDeleteError(null);
    }
  }, [open]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (isDeletingAccount) {
        return;
      }
      onOpenChange(nextOpen);
    },
    [isDeletingAccount, onOpenChange],
  );

  const handleConfirmDeleteAccount = useCallback(async () => {
    if (!deleteConfirmed || isDeletingAccount) {
      return;
    }
    setIsDeletingAccount(true);
    setDeleteError(null);
    try {
      await apiClient.account.deleteAccount({ confirm: true });
      await signOut();
      if (mountedRef.current) {
        setDeleteConfirmed(false);
        onOpenChange(false);
      }
      onDeleted();
    } catch (error) {
      if (mountedRef.current) {
        setDeleteError(mapApiErrorMessage(error, tRef.current));
      }
    } finally {
      if (mountedRef.current) {
        setIsDeletingAccount(false);
      }
    }
  }, [apiClient, deleteConfirmed, isDeletingAccount, onDeleted, onOpenChange, signOut]);

  return (
    <ModalDialog
      open={open}
      onOpenChange={handleOpenChange}
      title={copy.modalTitle}
      description={copy.modalDescription}
      size="sm"
      closeLabel={t('common.close')}
      dismissible={!isDeletingAccount}
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            pill
            autoFocus
            disabled={isDeletingAccount}
            onClick={() => handleOpenChange(false)}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            variant="danger"
            size="sm"
            pill
            disabled={!deleteConfirmed || isDeletingAccount}
            loading={isDeletingAccount}
            loadingLabel={t('common.loading')}
            onClick={() => void handleConfirmDeleteAccount()}
          >
            {copy.confirmButton}
          </Button>
        </>
      }
    >
      <div className="cedar-settings__delete-modal-body">
        <Checkbox
          checked={deleteConfirmed}
          onCheckedChange={setDeleteConfirmed}
          disabled={isDeletingAccount}
          label={copy.checkboxLabel}
        />

        {deleteError !== null ? (
          <div role="alert" className="cedar-settings__error-box">
            <span className="cedar-settings__error-copy">
              <AlertCircle size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>{deleteError}</span>
            </span>
          </div>
        ) : null}
      </div>
    </ModalDialog>
  );
}

export default SettingsDeleteAccountDialog;
