'use client';

import { useEffect, useState } from 'react';
import { User } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { createClient } from '@/lib/supabase/client';
import { useDemo } from '@/lib/demo-context';
import { Button } from '@/components/ui/Button';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { AutoSaveInput } from '@/components/ui/AutoSaveFields';
import { AutoSave } from '@/components/ui/AutoSave';
import { Input } from '@/components/ui/Input';
import { AvatarUpload } from '@/components/ui/AvatarUpload';
import Modal from '@/components/ui/Modal';
import { PasswordInput } from '@/components/ui/inputs/PasswordInput';
import { EmptyState } from '@/components/ui/EmptyState';
import { toast } from '@/components/ui/Toast';
import { pmStorage } from '@/lib/supabase/storage';
import { BUCKETS } from '@/lib/supabase/schema';
import { checkMemberName } from '@/lib/member-profile';
import { useRead } from '@/lib/query-cache';
import { mySignInRead } from '@/lib/reads';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Avatar, display name and login email. The email is shown as it is saved;
 * Change email opens a dialog for the new address and your password, so a
 * half-typed address never shows as yours or gets saved automatically.
 */
export function ProfileSection() {
  const { team, updateTeamMember } = useApp();
  const { user, teamMemberId, signOut } = useAuth();
  const { isDemoMode } = useDemo();
  const supabase = createClient();

  const currentMember = team.find((m) => m.id === teamMemberId);

  const [draft, setDraft] = useState<{ id: string; name: string } | null>(null);
  const [savingName, setSavingName] = useState(false);
  const savedName = currentMember?.name ?? user?.user_metadata?.display_name ?? '';
  const userName = draft && draft.id === teamMemberId ? draft.name : savedName;
  const checked = checkMemberName(userName);
  const dirty = !!draft && draft.id === teamMemberId && (!checked.ok || checked.name !== savedName);
  const nameError = dirty && !checked.ok ? checked.error : undefined;
  /** The new address typed in the Change email dialog. */
  const [userEmail, setUserEmail] = useState('');
  const [originalEmail, setOriginalEmail] = useState('');
  const [emailError, setEmailError] = useState('');
  const [showEmailConfirm, setShowEmailConfirm] = useState(false);
  // Your own sign-in email needs your current password, or a recent sign-in without one (account-security.ts).
  const [currentPassword, setCurrentPassword] = useState('');
  const [proofError, setProofError] = useState<{ message: string; signInAgain: boolean } | null>(null);
  const signInRead = useRead(mySignInRead(isDemoMode));
  const signIn = signInRead.data;
  const hasPassword = signIn?.has_password !== false;
  const [profileLoading, setProfileLoading] = useState(false);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const currentAvatarSrc =
    (currentMember?.avatar &&
    (currentMember.avatar.startsWith('http') || currentMember.avatar.startsWith('blob:'))
      ? currentMember.avatar
      : undefined);

  // The email dialog updates the displayed address only after confirmation.
  useEffect(() => {
    if (currentMember) {
      setOriginalEmail(currentMember.email || '');
    } else if (user) {
      setOriginalEmail(user.email || '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentMember?.id, user?.id]);

  const handleAvatarCropped = async (blob: Blob) => {
    if (!teamMemberId) return;
    setAvatarUploading(true);
    try {
      if (isDemoMode) {
        const blobUrl = URL.createObjectURL(blob);
        if (!await updateTeamMember(teamMemberId, { avatar: blobUrl })) {
          URL.revokeObjectURL(blobUrl);
          return;
        }
        toast('success', 'Avatar updated');
      } else {
        // Fixed path per member ; upsert replaces previous file, no storage bloat
        const path = `team/${teamMemberId}.jpg`;
        const { error: uploadError } = await pmStorage(supabase)
          .from(BUCKETS.avatars)
          .upload(path, blob, { upsert: true, contentType: 'image/jpeg' });
        if (uploadError) throw uploadError;

        const {
          data: { publicUrl },
        } = pmStorage(supabase).from(BUCKETS.avatars).getPublicUrl(path);
        const url = `${publicUrl}?t=${Date.now()}`;
        if (!await updateTeamMember(teamMemberId, { avatar: url })) return;
        toast('success', 'Avatar updated');
      }
    } catch {
      toast('error', 'Failed to upload avatar');
    } finally {
      setAvatarUploading(false);
    }
  };

  const handleRemoveAvatar = async () => {
    if (!teamMemberId || avatarUploading) return;
    setAvatarUploading(true);
    try {
      if (await updateTeamMember(teamMemberId, { avatar: '' })) toast('success', 'Avatar removed');
    } finally {
      setAvatarUploading(false);
    }
  };

  const handleSaveProfile = async () => {
    if (!teamMemberId || !checked.ok || !dirty) return false;
    setSavingName(true);
    try {
      const saved = await updateTeamMember(teamMemberId, { name: checked.name });
      if (saved) setDraft((current) => current === draft ? null : current);
      return saved;
    } finally {
      setSavingName(false);
    }
  };

  const discard = () => setDraft(null);
  const openEmailChange = () => {
    setUserEmail('');
    setEmailError('');
    setCurrentPassword('');
    setProofError(null);
    setShowEmailConfirm(true);
  };
  const closeEmailChange = () => {
    if (profileLoading) return;
    setShowEmailConfirm(false);
    setCurrentPassword('');
    setProofError(null);
    setEmailError('');
  };
  const guard = useDiscardGuard(dirty || savingName, discard, undefined, { links: true, autoSave: true });

  const handleConfirmEmailChange = async () => {
    if (!teamMemberId || !signIn) return;
    const next = userEmail.trim().toLowerCase();
    if (!EMAIL.test(next)) {
      setEmailError('Enter a full email address, like name@company.com.');
      return;
    }
    if (next === originalEmail.toLowerCase()) {
      setEmailError('That is already your email.');
      return;
    }
    if (hasPassword && !currentPassword) {
      setProofError({ message: 'Enter your current password.', signInAgain: false });
      return;
    }
    setProfileLoading(true);
    setEmailError('');
    setProofError(null);

    try {
      const res = await fetch('/api/team-members/update-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          team_member_id: teamMemberId,
          new_email: next,
          ...(hasPassword ? { current_password: currentPassword } : {}),
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const reason = data?.details?.reason as string | undefined;
        if (reason === 'wrong_password' || reason === 'current_password_required' || reason === 'fresh_sign_in_required') {
          // Stay in the dialog: the person fixes the password or signs in again.
          setProofError({ message: data.error, signInAgain: reason === 'fresh_sign_in_required' });
          setProfileLoading(false);
          return;
        }
        // Stay in the dialog: the address is what needs fixing.
        setEmailError(data.error || 'Could not change your email. Try again.');
        setProfileLoading(false);
        return;
      }

      setShowEmailConfirm(false);
      setCurrentPassword('');
      setOriginalEmail(next);
      setUserEmail('');
      await updateTeamMember(teamMemberId, { email: next });
      toast('success', 'Email changed');
    } catch {
      toast('error', 'Failed to update email');
    } finally {
      setProfileLoading(false);
    }
  };

  return (
    <>
      <section id="profile" className="glass-card rounded-xl p-4 lg:p-5 scroll-mt-6">
        <SettingsSectionHeader icon={User} title="Profile" description="Your photo, name and the email you sign in with." />

        <div className="flex items-center gap-4 mb-6">
          <div inert={savingName || profileLoading}>
            <AvatarUpload
              name={userName || 'User'}
              currentSrc={currentAvatarSrc}
              size="lg"
              onCropped={handleAvatarCropped}
              uploading={avatarUploading}
              onRemove={currentAvatarSrc ? handleRemoveAvatar : undefined}
            />
          </div>
          <div className="min-w-0 flex-1">
            <p className="font-medium text-white truncate">{userName || 'Your name'}</p>
            <p className="text-sm text-zinc-400 truncate">{originalEmail}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <AutoSaveInput
            key={teamMemberId}
            id="profile-display-name"
            label="Display name"
            value={userName}
            disabled={!currentMember}
            onChange={(e) => {
              if (!teamMemberId) return;
              const name = e.target.value;
              const normalized = checkMemberName(name);
              setDraft(!savingName && normalized.ok && normalized.name === savedName ? null : { id: teamMemberId, name });
            }}
            placeholder="Your name"
            error={nameError}
            required
            maxLength={100}
          />
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1">
              <Input id="profile-email" label="Email" type="email" value={originalEmail} readOnly className="cursor-default text-input-text-label" />
            </div>
            {!isDemoMode && <Button type="button" variant="secondary" disabled={!signIn || savingName} onClick={openEmailChange}>{signInRead.loading ? 'Checking sign-in' : 'Change email'}</Button>}
          </div>
        </div>

        <AutoSave
          dirty={dirty}
          saving={savingName}
          value={draft}
          disabled={!currentMember || !checked.ok}
          paused={profileLoading || showEmailConfirm || avatarUploading}
          onDiscard={discard}
          onSave={handleSaveProfile}
        />
        {!isDemoMode && !signIn && signInRead.failed && (
          <EmptyState compact variant="error" title="Could not check how you sign in" onRetry={signInRead.reload} />
        )}
        {guard.dialog}
      </section>

      <Modal
        isOpen={showEmailConfirm}
        onClose={closeEmailChange}
        title="Change your email"
        size="sm"
        primaryAction={{ label: 'Change email', form: 'profile-email-confirm', busy: profileLoading }}
      >
        <form
          id="profile-email-confirm"
          className="space-y-4"
          noValidate
          onSubmit={(event) => { event.preventDefault(); void handleConfirmEmailChange(); }}
        >
          <p className="text-sm text-zinc-300">
            You will sign in with the new address. We will let <span className="break-words">{originalEmail}</span> know.
          </p>
          <Input
            id="profile-new-email"
            label="New email"
            type="email"
            value={userEmail}
            onChange={(e) => { setUserEmail(e.target.value); setEmailError(''); }}
            placeholder="name@company.com"
            autoComplete="email"
            autoFocus
            error={emailError}
            disabled={profileLoading}
          />
          {hasPassword ? (
            <PasswordInput
              label="Current password"
              value={currentPassword}
              onChange={(value) => { setCurrentPassword(value); setProofError(null); }}
              placeholder="Your password now"
              autoComplete="current-password"
              showIcon={false}
              error={proofError && !proofError.signInAgain ? proofError.message : undefined}
              disabled={profileLoading}
            />
          ) : !proofError ? (
            <p className="text-xs text-zinc-400">You signed in with Google, so this works for 10 minutes after you sign in.</p>
          ) : null}
          {proofError?.signInAgain && (
            <div role="alert" className="flex flex-col gap-2 rounded-lg bg-amber-500/[0.14] px-3 py-2.5 text-sm text-amber-300">
              <span>{proofError.message}</span>
              <Button type="button" variant="secondary" size="sm" onClick={() => void signOut()} className="self-start">Sign in again</Button>
            </div>
          )}
        </form>
      </Modal>
    </>
  );
}
