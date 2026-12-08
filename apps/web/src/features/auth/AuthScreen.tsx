import { isCedarApiError } from '@cedar/api-client/lite';
import type { SupportedLocale, TranslateFn, TranslationKey } from '@cedar/i18n';
import { Button, Input } from '@cedar/ui';
import { AlertCircle, CheckCircle2, Eye, EyeOff, Globe, Moon, Sun, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { CedarMark } from '../../components/CedarMark';
import { useAuthState } from '../../lib/auth-context';
import { appEnv } from '../../lib/env';
import { useI18n } from '../../lib/i18n';
import { Link, useRouter } from '../../lib/router';
import { useResolvedTheme, useThemeActions } from '../../lib/theme';
import { TurnstileWidget } from './TurnstileWidget';
import './AuthScreen.css';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_REGISTER_PASSWORD_LENGTH = 8;

interface AuthLocalCopy {
  readonly dividerLabel: string;
  readonly namePlaceholder: string;
  readonly emailPlaceholder: string;
  readonly passwordPlaceholder: string;
  readonly passwordHintRegister: string;
  readonly showPassword: string;
  readonly hidePassword: string;
  readonly nameRequired: string;
  readonly emailInvalid: string;
  readonly passwordRequired: string;
  readonly passwordMinLength: string;
  readonly backToNotes: string;
  readonly verificationSentProd: string;
  readonly switchLanguage: string;
  readonly switchToLight: string;
  readonly switchToDark: string;
}

const AUTH_LOCAL_COPY: Readonly<Record<SupportedLocale, AuthLocalCopy>> = {
  es: {
    dividerLabel: 'o',
    namePlaceholder: 'Tu nombre',
    emailPlaceholder: 'nombre@example.com',
    passwordPlaceholder: '••••••••',
    passwordHintRegister: 'Usa al menos 8 caracteres',
    showPassword: 'Mostrar contraseña',
    hidePassword: 'Ocultar contraseña',
    nameRequired: 'Ingresa tu nombre para crear la cuenta',
    emailInvalid: 'Ingresa un correo electrónico válido con formato nombre@example.com',
    passwordRequired: 'Ingresa tu contraseña para continuar',
    passwordMinLength: 'La contraseña debe tener al menos 8 caracteres',
    backToNotes: 'Volver a notas',
    verificationSentProd:
      'Revisa tu correo electrónico y abre el enlace de verificación para continuar.',
    switchLanguage: 'Cambiar idioma',
    switchToLight: 'Cambiar a tema claro',
    switchToDark: 'Cambiar a tema oscuro',
  },
  en: {
    dividerLabel: 'or',
    namePlaceholder: 'Your name',
    emailPlaceholder: 'name@example.com',
    passwordPlaceholder: '••••••••',
    passwordHintRegister: 'Use at least 8 characters',
    showPassword: 'Show password',
    hidePassword: 'Hide password',
    nameRequired: 'Enter your name to create an account',
    emailInvalid: 'Enter a valid email address in the format name@example.com',
    passwordRequired: 'Enter your password to continue',
    passwordMinLength: 'Password must be at least 8 characters',
    backToNotes: 'Back to notes',
    verificationSentProd: 'Check your inbox and open the verification link to continue.',
    switchLanguage: 'Switch language',
    switchToLight: 'Switch to light theme',
    switchToDark: 'Switch to dark theme',
  },
};

function GoogleMark(): ReactNode {
  return (
    <svg
      viewBox="0 0 18 18"
      width="18"
      height="18"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M17.64 9.205c0-.639-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615Z"
        fill="#4285F4"
      />
      <path
        d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18Z"
        fill="#34A853"
      />
      <path
        d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332Z"
        fill="#FBBC05"
      />
      <path
        d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58Z"
        fill="#EA4335"
      />
    </svg>
  );
}

function mapApiErrorMessage(error: unknown, t: TranslateFn): string {
  if (isCedarApiError(error)) {
    const key: TranslationKey = `errors.${error.code}`;
    return t(key);
  }
  return t('errors.INTERNAL_ERROR');
}

export interface AuthScreenProps {
  readonly mode: 'login' | 'register';
  readonly appName?: string;
  readonly turnstileSiteKey?: string;
  readonly onSuccess?: () => void;
}

export function AuthScreen({
  mode,
  appName,
  turnstileSiteKey,
  onSuccess,
}: AuthScreenProps): ReactNode {
  const isLogin = mode === 'login';
  const resolvedAppName = appName?.trim() || appEnv.appName;
  const resolvedTurnstileSiteKey = (turnstileSiteKey ?? appEnv.turnstileSiteKey).trim();
  const isTurnstileRequired = resolvedTurnstileSiteKey.length > 0;

  const { locale, setLocale, t } = useI18n();
  const resolvedTheme = useResolvedTheme();
  const { setMode } = useThemeActions();
  const { signInEmail, signUpEmail, signInWithGoogle } = useAuthState();
  const { replace } = useRouter();

  const copy = AUTH_LOCAL_COPY[locale];

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [nameError, setNameError] = useState<string | undefined>(undefined);
  const [emailError, setEmailError] = useState<string | undefined>(undefined);
  const [passwordError, setPasswordError] = useState<string | undefined>(undefined);

  const [nameShakeKey, setNameShakeKey] = useState(0);
  const [emailShakeKey, setEmailShakeKey] = useState(0);
  const [passwordShakeKey, setPasswordShakeKey] = useState(0);

  const [formError, setFormError] = useState<string | null>(null);
  const [verificationSent, setVerificationSent] = useState(false);

  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGoogleSubmitting, setIsGoogleSubmitting] = useState(false);

  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  const prevModeRef = useRef(mode);

  useEffect(() => {
    if (prevModeRef.current === mode) {
      return;
    }
    prevModeRef.current = mode;
    setNameError(undefined);
    setEmailError(undefined);
    setPasswordError(undefined);
    setFormError(null);
    setVerificationSent(false);
  }, [mode]);

  const validateName = useCallback(
    (value: string): string | undefined => {
      if (!isLogin && value.trim().length === 0) {
        return copy.nameRequired;
      }
      return undefined;
    },
    [isLogin, copy.nameRequired],
  );

  const validateEmail = useCallback(
    (value: string): string | undefined => {
      const trimmed = value.trim();
      if (trimmed.length === 0 || !EMAIL_PATTERN.test(trimmed)) {
        return copy.emailInvalid;
      }
      return undefined;
    },
    [copy.emailInvalid],
  );

  const validatePassword = useCallback(
    (value: string): string | undefined => {
      if (value.length === 0) {
        return copy.passwordRequired;
      }
      if (!isLogin && value.length < MIN_REGISTER_PASSWORD_LENGTH) {
        return copy.passwordMinLength;
      }
      return undefined;
    },
    [isLogin, copy.passwordRequired, copy.passwordMinLength],
  );

  const handleTurnstileTokenChange = useCallback(
    (token: string | null) => {
      setTurnstileToken(token);
      if (token !== null) {
        setFormError((current) =>
          current === t('auth.turnstileRequired') || current === t('errors.TURNSTILE_FAILED')
            ? null
            : current,
        );
      }
    },
    [t],
  );

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (isSubmitting || isGoogleSubmitting) {
      return;
    }

    setFormError(null);
    setVerificationSent(false);

    const nextNameError = validateName(name);
    const nextEmailError = validateEmail(email);
    const nextPasswordError = validatePassword(password);

    setNameError(nextNameError);
    setEmailError(nextEmailError);
    setPasswordError(nextPasswordError);

    if (nextNameError) {
      setNameShakeKey((count) => count + 1);
    }
    if (nextEmailError) {
      setEmailShakeKey((count) => count + 1);
    }
    if (nextPasswordError) {
      setPasswordShakeKey((count) => count + 1);
    }

    if (nextNameError || nextEmailError || nextPasswordError) {
      if (nextNameError) {
        nameInputRef.current?.focus();
      } else if (nextEmailError) {
        emailInputRef.current?.focus();
      } else if (nextPasswordError) {
        passwordInputRef.current?.focus();
      }
      return;
    }

    if (isTurnstileRequired && (!turnstileToken || turnstileToken.trim().length === 0)) {
      setFormError(t('auth.turnstileRequired'));
      return;
    }

    setIsSubmitting(true);
    try {
      const normalizedEmail = email.trim();
      const tokenPayload =
        turnstileToken !== null && turnstileToken.trim().length > 0
          ? { turnstileToken }
          : undefined;

      if (isLogin) {
        await signInEmail({
          email: normalizedEmail,
          password,
          ...tokenPayload,
        });
        if (onSuccess) {
          onSuccess();
        } else {
          replace('/notes');
        }
      } else {
        const response = await signUpEmail({
          name: name.trim(),
          email: normalizedEmail,
          password,
          ...tokenPayload,
        });
        const hasActiveSession =
          response.session !== undefined ||
          (typeof response.token === 'string' && response.token.length > 0);

        if (hasActiveSession) {
          if (onSuccess) {
            onSuccess();
          } else {
            replace('/notes');
          }
        } else {
          setVerificationSent(true);
        }
      }
    } catch (error) {
      const message = mapApiErrorMessage(error, t);
      setFormError(message);

      // Turnstile tokens are single-use: reset the challenge on every failed submit
      // so the user can retry immediately after fixing credentials or form fields.
      if (isTurnstileRequired) {
        setTurnstileResetKey((count) => count + 1);
      }

      if (isCedarApiError(error)) {
        if (error.code === 'UNAUTHORIZED' || error.code === 'VALIDATION_ERROR') {
          setEmailShakeKey((count) => count + 1);
          setPasswordShakeKey((count) => count + 1);
        }
      } else {
        setEmailShakeKey((count) => count + 1);
        setPasswordShakeKey((count) => count + 1);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleGoogleSignIn = async (): Promise<void> => {
    if (isSubmitting || isGoogleSubmitting) {
      return;
    }
    setFormError(null);
    setIsGoogleSubmitting(true);
    try {
      await signInWithGoogle();
    } catch (error) {
      setFormError(mapApiErrorMessage(error, t));
    } finally {
      setIsGoogleSubmitting(false);
    }
  };

  const passwordToggle = (
    <button
      type="button"
      className="cedar-auth__password-toggle"
      aria-label={showPassword ? copy.hidePassword : copy.showPassword}
      aria-pressed={showPassword}
      onClick={() => setShowPassword((visible) => !visible)}
    >
      {showPassword ? (
        <EyeOff size={16} strokeWidth={1.5} aria-hidden="true" />
      ) : (
        <Eye size={16} strokeWidth={1.5} aria-hidden="true" />
      )}
    </button>
  );

  return (
    <main id="main-content" className="cedar-auth">
      <section className="cedar-auth__card cedar-spring-pop" aria-labelledby="cedar-auth-heading">
        <Link
          to="/notes"
          className="cedar-auth__close cedar-pressable"
          aria-label={copy.backToNotes}
          title={copy.backToNotes}
        >
          <X size={18} strokeWidth={1.5} aria-hidden="true" />
        </Link>

        <div className="cedar-auth__corner-controls">
          <button
            type="button"
            className="cedar-auth__corner-btn cedar-pressable"
            aria-label={copy.switchLanguage}
            onClick={() => setLocale(locale === 'es' ? 'en' : 'es')}
          >
            <Globe size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>{locale.toUpperCase()}</span>
          </button>
          <button
            type="button"
            className="cedar-auth__corner-btn cedar-pressable"
            aria-label={resolvedTheme === 'dark' ? copy.switchToLight : copy.switchToDark}
            onClick={() => setMode(resolvedTheme === 'dark' ? 'light' : 'dark')}
          >
            {resolvedTheme === 'dark' ? (
              <Sun size={14} strokeWidth={1.6} aria-hidden="true" />
            ) : (
              <Moon size={14} strokeWidth={1.6} aria-hidden="true" />
            )}
          </button>
        </div>

        <header className="cedar-auth__header">
          <div className="cedar-auth__logo" aria-hidden="true">
            <CedarMark size={26} />
          </div>
          <h1 id="cedar-auth-heading" className="cedar-auth__title">
            {isLogin ? t('auth.signIn') : t('auth.signUp')}
          </h1>
          <p className="cedar-auth__subtitle">
            {t('auth.welcomeTitle', { appName: resolvedAppName })}
          </p>
        </header>

        {formError !== null ? (
          <div role="alert" className="cedar-auth__alert">
            <AlertCircle
              size={16}
              strokeWidth={1.5}
              className="cedar-auth__alert-icon"
              aria-hidden="true"
            />
            <p className="cedar-auth__alert-text">{formError}</p>
          </div>
        ) : null}

        {verificationSent ? (
          <output className="cedar-auth__notice" data-tone="success">
            <CheckCircle2
              size={16}
              strokeWidth={1.5}
              className="cedar-auth__notice-icon"
              aria-hidden="true"
            />
            <p className="cedar-auth__notice-text">
              {import.meta.env.DEV ? t('auth.verifyNoticeLocal') : copy.verificationSentProd}
            </p>
          </output>
        ) : null}

        <form className="cedar-auth__form" noValidate onSubmit={(e) => void handleSubmit(e)}>
          {!isLogin ? (
            <Input
              ref={nameInputRef}
              variant="floating"
              id="auth-name"
              name="name"
              type="text"
              autoComplete="name"
              enterKeyHint="next"
              label={t('auth.name')}
              placeholder={copy.namePlaceholder}
              required
              value={name}
              error={nameError}
              errorShakeKey={nameShakeKey}
              disabled={isSubmitting || isGoogleSubmitting}
              onChange={(event) => {
                const nextValue = event.currentTarget.value;
                setName(nextValue);
                if (nameError !== undefined) {
                  setNameError(validateName(nextValue));
                }
              }}
              onBlur={() => {
                if (name.length > 0 || nameError !== undefined) {
                  setNameError(validateName(name));
                }
              }}
            />
          ) : null}

          <Input
            ref={emailInputRef}
            variant="floating"
            id="auth-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            label={t('auth.email')}
            placeholder={copy.emailPlaceholder}
            required
            value={email}
            error={emailError}
            errorShakeKey={emailShakeKey}
            disabled={isSubmitting || isGoogleSubmitting}
            onChange={(event) => {
              const nextValue = event.currentTarget.value;
              setEmail(nextValue);
              if (emailError !== undefined) {
                setEmailError(validateEmail(nextValue));
              }
            }}
            onBlur={() => {
              if (email.length > 0 || emailError !== undefined) {
                setEmailError(validateEmail(email));
              }
            }}
          />

          <Input
            ref={passwordInputRef}
            variant="floating"
            id="auth-password"
            name="password"
            type={showPassword ? 'text' : 'password'}
            autoComplete={isLogin ? 'current-password' : 'new-password'}
            enterKeyHint="done"
            label={t('auth.password')}
            placeholder={copy.passwordPlaceholder}
            hint={!isLogin ? copy.passwordHintRegister : undefined}
            required
            minLength={isLogin ? 1 : MIN_REGISTER_PASSWORD_LENGTH}
            rightElement={passwordToggle}
            value={password}
            error={passwordError}
            errorShakeKey={passwordShakeKey}
            disabled={isSubmitting || isGoogleSubmitting}
            onChange={(event) => {
              const nextValue = event.currentTarget.value;
              setPassword(nextValue);
              if (passwordError !== undefined) {
                setPasswordError(validatePassword(nextValue));
              }
            }}
            onBlur={() => {
              if (password.length > 0 || passwordError !== undefined) {
                setPasswordError(validatePassword(password));
              }
            }}
          />

          <TurnstileWidget
            siteKey={resolvedTurnstileSiteKey}
            resetKey={turnstileResetKey}
            onTokenChange={handleTurnstileTokenChange}
            className="cedar-auth__turnstile"
          />

          <Button
            type="submit"
            variant="primary"
            size="lg"
            fullWidth
            loading={isSubmitting}
            loadingLabel={t('common.loading')}
            disabled={isGoogleSubmitting}
          >
            {isLogin ? t('auth.signIn') : t('auth.signUp')}
          </Button>
        </form>

        <div className="cedar-auth__divider" aria-hidden="true">
          <span>{copy.dividerLabel}</span>
        </div>

        <Button
          type="button"
          variant="secondary"
          size="lg"
          fullWidth
          className="cedar-auth__google-btn"
          leftIcon={<GoogleMark />}
          loading={isGoogleSubmitting}
          loadingLabel={t('common.loading')}
          disabled={isSubmitting}
          onClick={() => void handleGoogleSignIn()}
        >
          {t('auth.continueWithGoogle')}
        </Button>

        <footer className="cedar-auth__footer">
          <Link to={isLogin ? '/register' : '/login'} className="cedar-auth__switch-link">
            {isLogin ? t('auth.switchToSignUp') : t('auth.switchToSignIn')}
          </Link>
        </footer>
      </section>
    </main>
  );
}

export default AuthScreen;
