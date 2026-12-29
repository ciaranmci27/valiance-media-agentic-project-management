'use client';

import { useState, useEffect } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useBrand } from '@/lib/brand/context';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { PasswordInput } from '@/components/ui/inputs/PasswordInput';
import { AuthCard, AuthError } from '@/components/auth/AuthCard';
import { GoogleButton, OrDivider } from '@/components/auth/GoogleButton';
import { continueWithGoogle } from '@/lib/google-sign-in';
import { SIGN_IN_ERRORS, signInErrorMessage } from '@/lib/sign-in';
import { safeNextPath } from '@/lib/supabase/next-path';

const ENV_DEMO = process.env.NEXT_PUBLIC_DEMO_MODE === 'true';

/** Where "Forgot password?" goes. */
export const FORGOT_PASSWORD_PATH = '/login/forgot';

export interface LoginViewProps {
  /** Show the email and password form. */
  password: boolean;
  /** Show "Continue with Google". */
  google: boolean;
  error: string;
  email: string;
  passwordValue: string;
  loading: boolean;
  googleBusy: boolean;
  onEmail: (value: string) => void;
  onPassword: (value: string) => void;
  onSubmit: (event: React.FormEvent) => void;
  onGoogle: () => void;
}

/**
 * The sign-in screen, drawn from what is really available: Google, "or",
 * then the email form; Google alone (one clear button, no fields); or the
 * email form alone. "Forgot password?" shows whenever passwords are
 * offered. No state of its own, so every shape can be checked as it renders.
 */
export function LoginView({
  password: showPassword, google: showGoogle, error, email, passwordValue, loading, googleBusy,
  onEmail, onPassword, onSubmit, onGoogle,
}: LoginViewProps) {
  const brand = useBrand();
  const googleOnly = showGoogle && !showPassword;
  return (
    <AuthCard
      title="Welcome back"
      lead={googleOnly ? `Sign in to ${brand.name} with your Google account.` : undefined}
      logoName={brand.showNameUnderLogo && brand.logos.light ? brand.name : undefined}
      footer="No account? Ask your administrator for access."
    >
      {error && <AuthError>{error}</AuthError>}

      {showGoogle && <GoogleButton onClick={onGoogle} busy={googleBusy} disabled={loading} />}

      {showGoogle && showPassword && <OrDivider />}

      {showPassword && (
        <form onSubmit={onSubmit} className="space-y-4">
          <TextInput
            label="Email"
            type="email"
            value={email}
            onChange={onEmail}
            placeholder="you@example.com"
            disabled={loading || googleBusy}
            autoComplete="email"
            autoFocus={!showGoogle}
            required
          />

          {/* On the label's line, and after the field in tab order: email, password, then this. */}
          <div className="relative">
            <PasswordInput
              label="Password"
              value={passwordValue}
              onChange={onPassword}
              placeholder="Your password"
              disabled={loading || googleBusy}
              autoComplete="current-password"
              required
              showIcon={false}
            />
            <a href={FORGOT_PASSWORD_PATH} className="absolute -top-1.5 right-0 rounded py-1.5 text-xs leading-5 text-zinc-400 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Forgot password?</a>
          </div>

          <Button type="submit" disabled={loading || googleBusy} className="w-full" icon={loading ? <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : undefined}>
            Sign in
          </Button>
        </form>
      )}
    </AuthCard>
  );
}

/**
 * The sign-in form: what LoginView shows, plus what happens. Either way only
 * a team member gets in: a login with no active member row is signed out
 * again with one plain line.
 */
export function LoginForm({ password: showPassword, google: showGoogle, returnedError = null }: { password: boolean; google: boolean; returnedError?: string | null }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // Sent back from Google with an outcome (a code, never free text).
  const [error, setError] = useState(signInErrorMessage(returnedError) ?? '');
  const [loading, setLoading] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const router = useRouter();

  useEffect(() => {
    // Skip the demo auto-redirect when the middleware just bounced us here
    // (auth=required): the public demo flag is set but the server-side
    // DEMO_MODE latch is not, so redirecting again would loop forever.
    const bouncedByAuth = new URLSearchParams(window.location.search).has('auth');
    if (ENV_DEMO && !bouncedByAuth) {
      router.replace('/dashboard');
    }
  }, [router]);

  const nextPath = () => safeNextPath(new URLSearchParams(window.location.search).get('next'));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    const supabase = createClient();

    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      setError(error.message);
      setLoading(false);
      return;
    }

    // The same gate as Google: a login that is not on the team is signed out
    // here, with one plain line, instead of landing on a page it cannot use.
    // Anything but a clear refusal (a busy server) carries on as before.
    const me = await fetch('/api/workspace/me', { cache: 'no-store' }).catch(() => null);
    if (me?.status === 403) {
      await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
      setError(SIGN_IN_ERRORS.no_access);
      setLoading(false);
      return;
    }

    // Back to the link that sent them here (a task, an email), else the dashboard.
    router.push(nextPath() ?? '/dashboard');
  };

  const handleGoogle = async () => {
    setError('');
    setGoogleBusy(true);
    const problem = await continueWithGoogle('sign-in', { next: nextPath() ?? undefined });
    // On success the browser is already leaving for Google.
    if (problem) {
      setError(problem.error);
      setGoogleBusy(false);
    }
  };

  return (
    <LoginView
      password={showPassword}
      google={showGoogle}
      error={error}
      email={email}
      passwordValue={password}
      loading={loading}
      googleBusy={googleBusy}
      onEmail={setEmail}
      onPassword={setPassword}
      onSubmit={(event) => void handleSubmit(event)}
      onGoogle={() => void handleGoogle()}
    />
  );
}
