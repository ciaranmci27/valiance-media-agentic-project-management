import type { ReactNode } from 'react';
import { Mail, MessagesSquare, MessageSquareText, UserRound } from 'lucide-react';
import { Card, CardRow } from '@/components/ui/Card';
import { Bone, Skeleton } from '@/components/ui/Skeleton';

/** Both the waiting and editable states use the same columns, titles and descriptions. */
export function ProfileRows({ identity, personality, email, preview }: {
  identity: ReactNode; personality?: ReactNode; email?: ReactNode; preview?: ReactNode;
}) {
  return <>
    <CardRow className={personality ? 'lg:grid-cols-2' : ''}>
      {identity}
      {personality}
    </CardRow>
    {preview && (
      <CardRow className={email ? 'lg:grid-cols-2' : ''}>
        {email}
        {preview}
      </CardRow>
    )}
  </>;
}

export const profileCards = {
  identity: { title: 'Identity', icon: <UserRound /> },
  personality: {
    title: 'Personality and chat', icon: <MessagesSquare />,
    description: 'A preset sets your tone, length and approach. Permissions and approvals stay the same.',
  },
  email: {
    title: 'External email', icon: <Mail />,
    description: 'Choose how email drafts sound when writing to other people.',
  },
  preview: { title: 'Try the voice', icon: <MessageSquareText /> },
};

export const initialColors = ['Teal', 'Purple', 'Green', 'Orange', 'Blue', 'Pink', 'Olive', 'Red'];

export function identityDescription(demo: boolean, disabled: boolean) {
  return demo ? 'Try changes here. Saving is off in the demo.'
    : disabled ? 'You can view this profile. Only an editor can change it.'
    : 'Your team can see the name and title. Anyone with the photo link can view it.';
}

export function ProfilePrivacy({ personal }: { personal: boolean }) {
  return <p className="text-xs leading-relaxed text-zinc-400">
    {personal ? 'Workspace Owners can see your preferences. Memory and chats are private in the app. Whoever runs the AI server can read both.'
      : 'The team can see the purpose. Managers can see the writing preferences. Leave out secrets.'}
  </p>;
}

function Field({ rows = 1 }: { rows?: 1 | 2 | 3 }) {
  return <div className="space-y-1.5" aria-hidden>
    <span className="flex h-5 items-center"><Bone className="h-3 w-20 max-w-full" /></span>
    <Bone className={`w-full rounded-input! ${rows === 3 ? 'h-[76px]' : rows === 2 ? 'h-14' : 'h-9'}`} />
  </div>;
}

function Pair() {
  return <div className="grid gap-3 sm:grid-cols-2"><Field /><Field /></div>;
}

export type ProfileShape = { personal?: boolean; allowEmail?: boolean; canEdit?: boolean; canEditStyle?: boolean; isDemo?: boolean };

export function ProfileSkeleton({ personal = false, canEditStyle: style = true, canEdit = style, allowEmail, isDemo = false }: ProfileShape) {
  const email = !personal || !!allowEmail;
  return (
    <Skeleton label="Loading profile" className="space-y-6">
      <ProfileRows
        identity={
          <Card {...profileCards.identity} fill description={identityDescription(isDemo, !canEdit)}>
            <div className={style ? 'space-y-3' : 'grid gap-3 lg:grid-cols-2'}>
              <div className="flex flex-wrap items-center gap-2">
                <Bone className={`rounded-full! ${canEdit ? 'size-16' : 'size-12'}`} />
                {canEdit && <Bone className="h-7 w-24 rounded-lg" />}
              </div>
              {style && <div className="space-y-2">
                <Bone className="h-4 w-20" />
                <div className="flex flex-wrap gap-2">
                  {initialColors.map(color => <Bone key={color} className="size-8 rounded-full!" />)}
                  <Bone className="h-7 w-16 rounded-lg" />
                </div>
              </div>}
              <Pair />
              {personal ? <div className="space-y-1.5"><Field />{style && <Bone className="h-4 w-2/3" />}</div> : <Pair />}
              {style && <><ProfilePrivacy personal={personal} /><Field rows={3} /></>}
            </div>
          </Card>
        }
        personality={style && <Card {...profileCards.personality} fill>
          <div className="space-y-3">
            <Field /><Pair /><Field rows={3} /><Bone className="h-7 w-44 max-w-full" />
          </div>
        </Card>}
        email={style && email && <Card {...profileCards.email} fill>
          <div className="space-y-3">
            <Pair />
            <div className="space-y-1.5"><Field rows={2} /><Bone className="h-4 w-3/4" /></div>
            <Bone className="h-7 w-44 max-w-full" />
          </div>
        </Card>}
        preview={style && <Card {...profileCards.preview} fill action={<Bone className="h-7 w-24" />}>
          <div className="space-y-3">
            {email && <div className="space-y-2"><Bone className="h-5 w-28" /><Bone className="h-5 w-36" /></div>}
            <Field rows={3} /><Bone className="h-5 w-2/3" /><Bone className="h-7 w-32" />
          </div>
        </Card>}
      />
    </Skeleton>
  );
}
