'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { AuthCard } from '@/components/auth/AuthCard';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { RESET_SENT } from '@/lib/sign-in';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Forgot password: the email in, one answer out. The answer is the same
 * whether or not the email can sign in here, so this page never says who has
 * an account. The link in the email opens the reset page.
 */
export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!EMAIL.test(email.trim())) {
      setError('Enter a valid email address.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const response = await fetch('/api/auth/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) setError(payload.error || 'Something went wrong. Try again.');
      else setSent(payload.data?.message ?? RESET_SENT);
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard
      title={sent ? 'Check your email' : 'Reset your password'}
      lead={sent ?? 'Enter the email you sign in with and we will send a link to choose a new password.'}
      leadRole="status"
      footer={(
        <Link href="/login" className="inline-flex items-center gap-1.5 rounded py-1 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
          <ArrowLeft size={14} aria-hidden="true" />
          Back to sign in
        </Link>
      )}
    >
      {!sent && (
        <form onSubmit={(event) => void submit(event)} className="space-y-4" noValidate>
          <TextInput
            label="Email"
            type="email"
            value={email}
            onChange={setEmail}
            placeholder="you@example.com"
            autoComplete="email"
            autoFocus
            error={error || undefined}
            disabled={busy}
          />
          <Button type="submit" disabled={busy} className="w-full" icon={busy ? <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : undefined}>
            {busy ? 'Sending the link' : 'Send reset link'}
          </Button>
        </form>
      )}
    </AuthCard>
  );
}
