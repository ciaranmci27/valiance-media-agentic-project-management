'use client';

import { useState } from 'react';
import { CopyButton } from '@/components/agent/ConnectPanel';
import { Button } from '@/components/ui/Button';
import Modal from '@/components/ui/Modal';
import { Pill } from '@/components/ui/Pill';
import {
  agentRuntimeImage, AGENT_RUNTIME_IMAGE_DEFAULT, AI_SERVER_DOCS_URL, serverUpdateStatus, type AiServerView, type ServerUpdate,
} from '@/lib/ai-server';
import { COMPANY_AI_SETUP_PATH } from '@/lib/setup/gate';
import { AiServerLine } from './AiServerLine';

const GUIDE = {
  link: 'Link updates',
  manage: 'Manage link',
  recover: 'Recovery steps',
  existing: 'Check version',
  connection: 'Check setup',
} as const;

const install = [
  'docker compose cp runtime:/opt/runtime/ai-server-updates.py ./ai-server-updates.py',
  'python3 -IB ai-server-updates.py install',
  'python3 -IB ai-server-updates.py check',
].join('\n');

function Command({ text }: { text: string }) {
  return (
    <div className="flex flex-wrap items-start gap-2 rounded-lg bg-white/[0.06] px-3 py-2">
      <code className="min-w-0 flex-auto basis-52 select-all whitespace-pre-wrap wrap-anywhere py-1 font-mono text-xs text-white">{text}</code>
      <CopyButton text={text} what="Command" />
    </div>
  );
}

/** Both the install wizard and Updates use the same host-side opt-in. */
export function ServerUpdateGuide({ guide, version }: { guide: ServerUpdate['guide']; version: string }) {
  const [open, setOpen] = useState(false);
  if (guide === 'connection') return <Button size="sm" variant="secondary" href={COMPANY_AI_SETUP_PATH}>Check setup</Button>;
  const custom = agentRuntimeImage() !== AGENT_RUNTIME_IMAGE_DEFAULT;
  const linking = guide === 'link' || guide === 'existing';
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>{custom ? 'Update guide' : GUIDE[guide]}</Button>
      <Modal isOpen={open} onClose={() => setOpen(false)} title="AI server updates">
        <div className="space-y-4 text-sm text-zinc-300">
          <p>PM is on <strong className="text-white">{version}</strong>. Linked servers check every five minutes and update between jobs.</p>
          {custom ? (
            <p>This workspace uses a custom image. Have your installer update the AI server using your existing deployment process.</p>
          ) : linking ? (
            <>
              {guide === 'existing' && <>
                <h3 className="font-medium text-white">Check the installed version</h3>
                <p>Older servers reported an internal version. In the original installation folder, check the image tag. Follow the server guide to upgrade older installations once before linking.</p>
                <Command text="docker compose images runtime" />
              </>}
              <h3 className="font-medium text-white">Link this server once</h3>
              <p>Requires Linux, Docker Compose v2, Python 3.9+ and cron. The updater has Docker access. Use only the official AI server image.</p>
              <p>After connecting, run these in the installation folder as the Docker user.</p>
              <Command text={install} />
              <p>Look for “Scheduled every 5 minutes”. Allow a minute for PM to show Linked.</p>
            </>
          ) : <>
            <p>In the installation folder, check the running version and the update schedule.</p>
            <Command text="python3 -IB ai-server-updates.py check" />
            {guide === 'recover' && <>
              <p>The updater tries to restore the previous version if startup fails. Verify the running image and connection, fix the issue, then retry this release.</p>
              <Command text="python3 -IB ai-server-updates.py retry" />
            </>}
            <p>To return to manual updates, remove only the schedule. The server keeps running.</p>
            <Command text="python3 -IB ai-server-updates.py uninstall" />
          </>}
          <Button size="sm" variant="secondary" href={AI_SERVER_DOCS_URL + (linking ? '#existing-ai-server' : '#if-versions-stay-different')} target="_blank" rel="noreferrer">Server guide</Button>
        </div>
      </Modal>
    </>
  );
}

export function ServerUpdateLine({ view, connection, summary = false }: {
  view: AiServerView; connection: AiServerView['keys'][number]; summary?: boolean;
}) {
  const status = serverUpdateStatus(connection, view.app_version);
  return (
    <AiServerLine title={summary ? 'Software updates' : view.keys.length > 1 ? connection.name : 'AI server'}
      headingId={summary ? 'ai-server-software' : 'server-update-' + connection.id} status={null}
      badge={<Pill dot tone={status.tone}>{status.label}</Pill>}
      line={status.line}
      action={summary
        ? <Button size="sm" variant="secondary" href="/settings/updates#updates-ai-server">View updates</Button>
        : <ServerUpdateGuide guide={status.guide} version={view.app_version} />}
    />
  );
}
