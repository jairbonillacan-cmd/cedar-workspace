import type { ReactNode } from 'react';
import { appEnv } from '../lib/env';
import { useI18n } from '../lib/i18n';
import { Link } from '../lib/router';

export interface AuthPlaceholderRouteProps {
  readonly mode: 'login' | 'register';
}

export default function AuthPlaceholderRoute({ mode }: AuthPlaceholderRouteProps): ReactNode {
  const { t } = useI18n();
  const isLogin = mode === 'login';

  return (
    <section className="mx-auto flex w-full max-w-md flex-col gap-6 rounded-[20px] border border-border-subtle bg-surface p-6">
      <div className="flex flex-col gap-2">
        <p className="text-[0.8125rem] font-medium text-accent">{appEnv.appName}</p>
        <h1 className="text-[1.375rem] font-medium leading-[1.75rem] tracking-[-0.015em] text-ink">
          {isLogin ? t('auth.signIn') : t('auth.signUp')}
        </h1>
        <p className="text-[0.9375rem] text-ink-secondary">
          {t('auth.welcomeTitle', { appName: appEnv.appName })}
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4 text-[0.8125rem]">
        <Link
          to={isLogin ? '/register' : '/login'}
          className="font-medium text-ink-secondary transition-[color] duration-150 hover:text-ink"
        >
          {isLogin ? t('auth.switchToSignUp') : t('auth.switchToSignIn')}
        </Link>
        <Link
          to="/notes"
          className="inline-flex h-9 items-center rounded-[10px] bg-action-primary px-4 font-medium text-on-action-primary transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.97]"
        >
          {t('nav.notes')}
        </Link>
      </div>
    </section>
  );
}
