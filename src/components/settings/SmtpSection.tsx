'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Mail,
  Plus,
  Copy,
  Check,
  Pencil,
  Trash2,
  Send,
  RefreshCw,
  BookOpen,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { toast } from '@/components/ui/Toast';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { Pill } from '@/components/ui/Pill';
import { EmailEditPanel } from './email/EmailEditPanel';
import type { SmtpAccountSafe } from '@/lib/email/types';

const DESCRIPTION = 'The email accounts the app sends invoices, portal and notification email from.';

interface AccountStatus {
  online: boolean | null; // null = checking
  reason?: string;
}

export function SmtpSection() {
  const [loading, setLoading] = useState(true);
  const [encryptionConfigured, setEncryptionConfigured] = useState<boolean | null>(null);
  const generation = useRef(0);
  const invalidate = useCallback(() => { generation.current++; }, []);
  const checks = useRef(new Map<string, number>());
  const [accounts, setAccounts] = useState<SmtpAccountSafe[]>([]);
  const [statuses, setStatuses] = useState<Record<string, AccountStatus>>({});

  // Encryption setup state
  const [generatedKey, setGeneratedKey] = useState('');
  const [keyCopied, setKeyCopied] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [generating, setGenerating] = useState(false);

  // Form state
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formSaving, setFormSaving] = useState(false);
  const [form, setForm] = useState({
    label: '',
    host: '',
    port: 465,
    secure: true,
    username: '',
    password: '',
    from_name: '',
    from_email: '',
    reply_to: '',
    is_default: false,
  });

  // Test email state
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testTo, setTestTo] = useState('');
  const [testSending, setTestSending] = useState(false);

  // Delete state
  const [deleteTarget, setDeleteTarget] = useState<SmtpAccountSafe | null>(null);

  // ─── Fetch ──────────────────────────────────────────────────────────────────

  const verifyAccount = useCallback(async (id: string) => {
    const request = (checks.current.get(id) ?? 0) + 1;
    checks.current.set(id, request);
    setStatuses((s) => ({ ...s, [id]: { online: null } }));
    let status: AccountStatus;
    try {
      const res = await fetch('/api/smtp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await res.json();
      if (!res.ok || typeof data.online !== 'boolean') throw new Error();
      status = { online: data.online, reason: data.reason };
    } catch {
      status = { online: null, reason: 'Could not check the connection. Refresh to try again.' };
    }
    if (checks.current.get(id) === request) setStatuses((s) => ({ ...s, [id]: status }));
  }, []);

  const fetchAccounts = useCallback(async (initial = false) => {
    const request = ++generation.current;
    if (initial) setLoading(true);
    try {
      const res = await fetch('/api/smtp');
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (typeof data.encryptionConfigured !== 'boolean' || !Array.isArray(data.accounts)) throw new Error();
      if (request !== generation.current) return;
      setAccounts(data.accounts);
      setEncryptionConfigured(data.encryptionConfigured);
      if (data.encryptionConfigured) data.accounts.forEach((a: SmtpAccountSafe) => void verifyAccount(a.id));
    } catch {
      if (request === generation.current) setEncryptionConfigured(null);
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [verifyAccount]);

  useEffect(() => {
    void fetchAccounts(true);
    return invalidate;
  }, [invalidate, fetchAccounts]);

  // ─── Encryption setup ───────────────────────────────────────────────────────

  const handleGenerateKey = async () => {
    setGenerating(true);
    try {
      const res = await fetch('/api/smtp/generate-key', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.key) throw new Error();
      setGeneratedKey(data.key);
    } catch {
      toast('error', 'Failed to generate key');
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyKey = () => {
    navigator.clipboard.writeText(`APP_ENCRYPTION_KEY=${generatedKey}`);
    setKeyCopied(true);
    toast('success', 'Copied to clipboard');
    setTimeout(() => setKeyCopied(false), 2000);
  };

  const handleVerifySetup = async () => {
    setVerifying(true);
    try {
      const res = await fetch('/api/smtp/status');
      const data = await res.json();
      if (!res.ok || typeof data.configured !== 'boolean') throw new Error();
      if (data.configured) {
        setEncryptionConfigured(true);
        toast('success', 'SMTP encryption verified');
      } else {
        toast(
          'error',
          'APP_ENCRYPTION_KEY not detected. Add it in your host (or .env.local), then redeploy or restart the app.',
        );
      }
    } catch {
      toast('error', 'Failed to check status');
    } finally {
      setVerifying(false);
    }
  };

  // ─── Form handlers ─────────────────────────────────────────────────────────

  const resetForm = () => {
    setForm({
      label: '',
      host: '',
      port: 465,
      secure: true,
      username: '',
      password: '',
      from_name: '',
      from_email: '',
      reply_to: '',
      is_default: false,
    });
    setShowForm(false);
    setEditingId(null);
  };

  const handleEdit = (account: SmtpAccountSafe) => {
    setForm({
      label: account.label,
      host: account.host,
      port: account.port,
      secure: account.secure,
      username: account.username,
      password: '',
      from_name: account.from_name,
      from_email: account.from_email,
      reply_to: account.reply_to,
      is_default: account.is_default,
    });
    setEditingId(account.id);
    setShowForm(true);
  };

  const handleSave = async () => {
    if (!form.label || !form.host || !form.username || !form.from_name || !form.from_email) {
      toast('error', 'Please fill in all required fields');
      return;
    }
    if (!editingId && !form.password) {
      toast('error', 'Password is required');
      return;
    }
    if (!form.port || form.port < 1 || form.port > 65535) {
      toast('error', 'Please enter a valid port number');
      return;
    }

    setFormSaving(true);
    try {
      const url = editingId ? `/api/smtp/${editingId}` : '/api/smtp';
      const method = editingId ? 'PUT' : 'POST';
      const body = { ...form };

      // First account is always the default
      if (accounts.length === 0 && !editingId) {
        body.is_default = true;
      }

      // Don't send empty password on edit (means "keep existing")
      if (editingId && !body.password) {
        delete (body as Record<string, unknown>).password;
      }

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      const data = await res.json();

      if (!res.ok) {
        toast('error', data.error || 'Failed to save');
        return;
      }

      toast('success', editingId ? 'Account updated' : 'Account created');
      resetForm();
      await fetchAccounts();
    } catch {
      toast('error', 'Failed to save account');
    } finally {
      setFormSaving(false);
    }
  };

  // ─── Test ───────────────────────────────────────────────────────────────────

  const handleSendTest = async (id: string) => {
    if (testSending) return;
    if (!testTo.trim()) {
      toast('error', 'Enter a recipient email');
      return;
    }

    setTestSending(true);
    try {
      const res = await fetch('/api/smtp/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, to: testTo.trim() }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        toast('success', 'Test email sent');
        setTestingId(null);
        setTestTo('');
      } else {
        toast('error', data.error || 'Failed to send test');
      }
    } catch {
      toast('error', 'Failed to send test email');
    } finally {
      setTestSending(false);
    }
  };

  // ─── Delete ─────────────────────────────────────────────────────────────────

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      const res = await fetch(`/api/smtp/${deleteTarget.id}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json();
        toast('error', data.error || 'Failed to delete');
        return;
      }
      toast('success', 'Account deleted');
      setDeleteTarget(null);
      fetchAccounts();
    } catch {
      toast('error', 'Failed to delete account');
    }
  };

  // ─── Loading state ──────────────────────────────────────────────────────────

  if (loading || encryptionConfigured === null) {
    return (
      <section className="glass-card rounded-xl p-4 lg:p-5">
        <SettingsSectionHeader icon={Mail} title="Sending" description={DESCRIPTION} />
        {loading ? <SkeletonRows label="Loading sending" action /> : (
          <EmptyState compact variant="error" title="Couldn’t check sending setup"
            description="Check your connection and try again." onRetry={() => void fetchAccounts(true)} />
        )}
      </section>
    );
  }

  // ─── Encryption not configured ──────────────────────────────────────────────

  if (!encryptionConfigured) {
    return (
      <section className="glass-card rounded-xl p-4 lg:p-5">
        <SettingsSectionHeader icon={Mail} title="Sending" description="Set the app's encryption key first. It keeps the sending passwords safe." />

        {!generatedKey ? (
          <Button onClick={handleGenerateKey} disabled={generating}>
            {generating ? 'Generating' : 'Generate key'}
          </Button>
        ) : (
          <div className="space-y-4">
            <div>
              <p className="text-sm font-medium text-zinc-300 mb-2">
                Add this in your host&apos;s environment variables (running locally, in{' '}
                <code className="px-1.5 py-0.5 bg-white/[0.06] rounded text-xs">.env.local</code>):
              </p>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 bg-white/[0.03] border border-white/[0.08] rounded-lg text-sm font-mono text-zinc-100 break-all select-all">
                  APP_ENCRYPTION_KEY={generatedKey}
                </code>
                <IconButton icon={keyCopied ? <Check /> : <Copy />} label={keyCopied ? 'Copied' : 'Copy the key'} onClick={handleCopyKey} className="flex-shrink-0" />
              </div>
            </div>

            <p className="text-xs text-zinc-400">
              64 hex characters. Keep it safe: if it&apos;s lost, saved passwords and keys can&apos;t be
              recovered. After adding it, redeploy or restart the app, then click &ldquo;Check setup&rdquo;.
            </p>

            <Button onClick={handleVerifySetup} disabled={verifying}>
              {verifying ? 'Checking' : 'Check setup'}
            </Button>
          </div>
        )}
      </section>
    );
  }

  // ─── Configured ; Account management ────────────────────────────────────────

  return (
    <>
      <section className="glass-card rounded-xl p-4 lg:p-5">
        <SettingsSectionHeader
          icon={Mail}
          title="Sending"
          description={DESCRIPTION}
          action={!showForm && (
            <div className="flex items-center gap-2">
              <Button href="/smtp/docs" size="sm" variant="secondary" icon={<BookOpen size={14} />}>Docs</Button>
              <Button
                size="sm"
                onClick={() => {
                  resetForm();
                  setShowForm(true);
                }}
                disabled={formSaving}
                icon={<Plus size={14} />}
              >
                <span className="sm:hidden">Add</span>
                <span className="hidden sm:inline">Add account</span>
              </Button>
            </div>
          )}
        />

        {/* Add / Edit form */}
        {showForm && (
          <EmailEditPanel form={form} saving={formSaving} title={editingId ? 'Edit account' : 'New sending account'}
            saveLabel={editingId ? 'Save account' : 'Add account'} onCancel={resetForm} onSave={handleSave}>
            <div className="grid grid-cols-1 gap-4">
              {/* Row 1: Label | Host */}
              <Input
                label="Account name"
                value={form.label}
                onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
                placeholder="No reply"
              />
              <Input
                label="Host"
                value={form.host}
                onChange={(e) => setForm((f) => ({ ...f, host: e.target.value }))}
                placeholder="mail.yourdomain.com"
              />

              {/* Row 2: Username | Password */}
              <Input
                label="Username"
                value={form.username}
                onChange={(e) => {
                  const val = e.target.value;
                  setForm((f) => {
                    const updated = { ...f, username: val };
                    if (val.includes('@') && (!f.from_email || f.from_email === f.username)) {
                      updated.from_email = val;
                    }
                    return updated;
                  });
                }}
                placeholder="noreply@yourdomain.com"
                autoComplete="off"
              />
              <Input
                label={editingId ? 'Password (blank = keep existing)' : 'Password'}
                value={form.password}
                onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                placeholder={editingId ? '••••••••' : 'SMTP password'}
                autoComplete="new-password"
                style={
                  { WebkitTextSecurity: form.password ? 'disc' : undefined } as React.CSSProperties
                }
              />

              {/* Row 3: From Name | From Email */}
              <Input
                label="From name"
                value={form.from_name}
                onChange={(e) => setForm((f) => ({ ...f, from_name: e.target.value }))}
                placeholder="Your Company"
              />
              <Input
                label="From email"
                type="email"
                value={form.from_email}
                onChange={(e) => setForm((f) => ({ ...f, from_email: e.target.value }))}
                placeholder="noreply@yourdomain.com"
              />

              {/* Row 4: Port | Reply-To */}
              <div>
                <Select
                  label="Port"
                  value={form.port === 465 ? '465' : form.port === 587 ? '587' : 'custom'}
                  onChange={(v) => {
                    if (v === 'custom') {
                      setForm((f) => ({ ...f, port: 0, secure: false }));
                    } else {
                      const port = parseInt(v);
                      setForm((f) => ({ ...f, port, secure: port === 465 }));
                    }
                  }}
                  options={[
                    { value: '465', label: '465 (SSL)' },
                    { value: '587', label: '587 (STARTTLS)' },
                    { value: 'custom', label: 'Custom' },
                  ]}
                />
                {form.port !== 465 && form.port !== 587 && (
                  <div className="mt-2">
                    <NumberInput
                      placeholder="Custom port"
                      value={form.port || ''}
                      onChange={(v) => {
                        const port = typeof v === 'number' ? v : 0;
                        setForm((f) => ({ ...f, port, secure: false }));
                      }}
                      autoFocus
                      min={0}
                      max={65535}
                    />
                  </div>
                )}
              </div>
              <Input
                label="Reply-To (optional)"
                type="email"
                value={form.reply_to}
                onChange={(e) => setForm((f) => ({ ...f, reply_to: e.target.value }))}
                placeholder="hello@yourdomain.com"
              />

              <Toggle label="Primary account" checked={(accounts.length === 0 && !editingId) || form.is_default}
                disabled={accounts.length === 0 && !editingId}
                onChange={(checked) => setForm((f) => ({ ...f, is_default: checked }))} />
            </div>
          </EmailEditPanel>
        )}

        {/* Account list */}
        {accounts.length > 0 ? (
          <div className="border border-white/[0.08] rounded-lg divide-y divide-white/[0.06]">
            {accounts.map((account) => {
              const status = statuses[account.id];
              return (
                <div key={account.id}>
                  <div className="px-4 py-3">
                    <div className="flex items-start gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="break-all text-sm font-medium text-white">{account.label}</p>
                          {account.is_default && <Pill tone="info" dot>Primary</Pill>}
                          <Pill dot tone={status?.online == null ? 'neutral' : status.online ? 'good' : 'problem'}>
                            {status?.online == null ? status?.reason ? 'Unknown' : 'Checking' : status.online ? 'Connected' : 'Offline'}
                          </Pill>
                        </div>
                        <p className="text-xs text-zinc-400 break-all mt-0.5">{account.from_email}</p>
                        <p className="text-xs text-zinc-400 font-mono break-all mt-0.5">
                          {account.host}:{account.port} ({account.secure ? 'SSL' : 'STARTTLS'})
                        </p>
                        {status?.reason && !status.online && <p className="mt-1 text-xs text-red-300 break-words">{status.reason}</p>}
                      </div>
                      <div className="flex items-center gap-1 flex-shrink-0">
                        <IconButton icon={<RefreshCw />} label={`Refresh status for ${account.label}`}
                          disabled={status?.online === null && !status.reason} onClick={() => void verifyAccount(account.id)} />
                        <RowActionsMenu label={`Actions for ${account.label}`} actions={[
                          { label: testingId === account.id ? 'Close test' : 'Send test email', icon: <Send />, disabled: testSending,
                            onClick: () => { setTestingId(testingId === account.id ? null : account.id); setTestTo(''); } },
                          { label: 'Edit account', icon: <Pencil />, disabled: formSaving || testSending, onClick: () => handleEdit(account) },
                          { label: 'Delete account', icon: <Trash2 />, variant: 'danger', disabled: formSaving || testSending, onClick: () => setDeleteTarget(account) },
                        ]} />
                      </div>
                    </div>
                  </div>

                  {/* Inline test email */}
                  {testingId === account.id && (
                    <div className="px-4 pb-3 flex items-center gap-2">
                      <TextInput
                        type="email"
                        label="Recipient email"
                        disabled={testSending}
                        value={testTo}
                        onChange={setTestTo}
                        placeholder="Recipient email"
                        size="sm"
                        onKeyDown={(e) => e.key === 'Enter' && handleSendTest(account.id)}
                      />
                      <Button
                        size="sm"
                        onClick={() => handleSendTest(account.id)}
                        disabled={testSending || !testTo.trim()}
                      >
                        {testSending ? 'Sending' : 'Send'}
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : !showForm ? (
          <EmptyState
            compact
            icon={<Mail />}
            title="No sending account yet"
            description="Add the email account the app sends from, and invoices and notifications go out by email."
          />
        ) : null}
      </section>

      <ConfirmDialog
        isOpen={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="Delete this SMTP account?"
        message={`This will permanently delete "${deleteTarget?.label}". Any features using this account for email delivery will stop working.`}
        confirmLabel="Delete"
        variant="danger"
      />
    </>
  );
}
