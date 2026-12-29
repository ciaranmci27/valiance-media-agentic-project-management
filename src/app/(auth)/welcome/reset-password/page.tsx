'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { AuthCard, AuthError } from '@/components/auth/AuthCard';
import { Button } from '@/components/ui/Button';
import { PasswordInput } from '@/components/ui/inputs/PasswordInput';
import { MAX_PASSWORD, MIN_PASSWORD } from '@/lib/setup/first-owner';
import { RESET_MANAGED_ELSEWHERE, RESET_TIMED_OUT, resetPageOutcome, resetSaveRefusal, SIGN_IN_ERRORS, type AccountSignInView } from '@/lib/sign-in';

type View =
  | { kind: 'checking' }
  | { kind: 'form' }
  | { kind: 'expired' }
  | { kind: 'timed_out' }
  | { kind: 'managed_elsewhere' }
  | { kind: 'no_access' };

/**
 * Where a password reset email lands. The link's tokens (after the #) sign
 * the person in on this device; the server then says what to show. Someone on
 * the team with a login PM made chooses a new password here. A login another
 * app made is told to use Google or that app's reset, and signed out again:
 * the link proved the inbox is theirs, so saying so reveals nothing, and PM
 * never sets that login's password. An expired or used link says so, and so
 * does one whose window passed before the person saved (never "enter your
 * current password": they forgot it).
 */
export default function ResetPasswordPage() {
  const router = useRouter();
  const [view, setView] = useState<View>({ kind: 'checking' });
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<{ password?: string; confirm?: string; form?: string }>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const start = async () => {
      const params = new URLSearchParams(window.location.hash.slice(1));
      // The tokens leave the address bar at once, so they are not kept in history.
      window.history.replaceState(null, '', window.location.pathname);
      const accessToken = params.get('access_token');
      const refreshToken = params.get('refresh_token');
      const supabase = createClient();
      if (!accessToken || !refreshToken || params.has('error')) {
        await Promise.resolve();
        setView({ kind: 'expired' });
        return;
      }
      const { error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
      if (error) {
        setView({ kind: 'expired' });
        return;
      }
      const response = await fetch('/api/workspace/me/sign-in', { cache: 'no-store' }).catch(() => null);
      const payload = response?.ok ? await response.json().catch(() => null) : null;
      const outcome = resetPageOutcome((payload?.data as AccountSignInView | undefined) ?? null);
      if (outcome !== 'form') await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
      setView({ kind: outcome });
    };
    void start();
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const next: typeof errors = {};
    if (password.length < MIN_PASSWORD) next.password = `Use at least ${MIN_PASSWORD} characters.`;
    else if (password.length > MAX_PASSWORD) next.password = `Use at most ${MAX_PASSWORD} characters.`;
    else if (confirm !== password) next.confirm = 'The two passwords do not match.';
    setErrors(next);
    if (Object.keys(next).length) return;
    setSaving(true);
    try {
      const response = await fetch('/api/workspace/me/sign-in/password', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setSaving(false);
        if (resetSaveRefusal(payload.error?.details?.reason) === 'timed_out') {
          await createClient().auth.signOut({ scope: 'local' }).catch(() => undefined);
          setView({ kind: 'timed_out' });
          return;
        }
        setErrors({ password: payload.error?.message || 'Could not save the password. Try again.' });
        return;
      }
    } catch {
      setSaving(false);
      setErrors({ form: 'Could not reach the server. Check your connection and try again.' });
      return;
    }
    router.replace('/dashboard');
    router.refresh();
  };

  const heading = view.kind === 'form' ? 'Choose a new password'
    : view.kind === 'expired' ? 'This link has expired'
      : view.kind === 'timed_out' ? 'This link has timed out'
      : view.kind === 'managed_elsewhere' ? 'Your password is managed elsewhere'
        : view.kind === 'no_access' ? 'No access here' : '';
  const lead = view.kind === 'form' ? 'You will sign in with your email and this password.'
    : view.kind === 'expired' ? 'Reset links work once and only for a short time. Ask for a new one.'
      : view.kind === 'timed_out' ? RESET_TIMED_OUT
      : view.kind === 'managed_elsewhere' ? RESET_MANAGED_ELSEWHERE
        : view.kind === 'no_access' ? SIGN_IN_ERRORS.no_access : '';

  return (
    <AuthCard
      title={view.kind === 'checking' ? undefined : heading}
      lead={view.kind === 'checking' ? (
        <span role="status" className="flex items-center justify-center gap-2">
          <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          Opening your link
        </span>
      ) : lead}
    >
      {(view.kind === 'expired' || view.kind === 'timed_out') && <Button href="/login/forgot" className="w-full">Send a new link</Button>}
      {(view.kind === 'managed_elsewhere' || view.kind === 'no_access') && <Button href="/login" className="w-full">Go to sign in</Button>}

      {view.kind === 'form' && (
        <form onSubmit={(event) => void submit(event)} className="space-y-4" noValidate>
          {errors.form && <AuthError>{errors.form}</AuthError>}
          <PasswordInput
            label="New password"
            value={password}
            onChange={setPassword}
            placeholder={`At least ${MIN_PASSWORD} characters`}
            autoComplete="new-password"
            autoFocus
            showIcon={false}
            error={errors.password}
            disabled={saving}
          />
          <PasswordInput
            label="Confirm password"
            value={confirm}
            onChange={setConfirm}
            placeholder="Type it again"
            autoComplete="new-password"
            showIcon={false}
            error={errors.confirm}
            disabled={saving}
          />
          <Button type="submit" disabled={saving} className="w-full" icon={saving ? <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : undefined}>
            {saving ? 'Signing you in' : 'Save and sign in'}
          </Button>
        </form>
      )}
    </AuthCard>
  );
}
