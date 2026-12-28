'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical, LayoutTemplate } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { isModuleEnabled } from '@/lib/access-control';
import { portalSchedule } from '@/lib/portal-schedule';
import { portalActions } from './portal-actions';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { GroupLabel, RailCard } from '@/components/projects/TabLayout';
import { isClientBillable } from '@/lib/time-entry-utils';
import { clientSeesInvoice } from '@/lib/portal-billing';
import { DEFAULT_SECTION_ORDER, PORTAL_SECTION_LABELS, type PortalSectionKey } from '@/lib/types';

// The portal is two columns on desktop: these fill the main column, the rest
// sit in its sidebar. Order applies within each column, top to bottom on phones.
const MAIN_COLUMN = new Set<PortalSectionKey>(['show_progress', 'show_invoices', 'show_hours', 'show_updates']);

// Swap adjacent visible rows without moving hidden sections or sidebar slots.
export function movePortalSection(order: PortalSectionKey[], key: PortalSectionKey, target: PortalSectionKey) {
  const from = order.indexOf(key);
  const to = order.indexOf(target);
  if (from < 0 || to < 0 || MAIN_COLUMN.has(key) !== MAIN_COLUMN.has(target)) return order;
  const next = [...order];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/**
 * The client's portal page in outline: its main column and sidebar, each
 * section with its switch and a plain line saying whether the client sees it
 * right now and why. Mirrors the portal's own rules (app/portal/[token]):
 * List sections need something in them. The schedule can be unknown.
 */
export function PortalSectionsCard({ projectId }: { projectId: string }) {
  const {
    getPortalSettings, upsertPortalSettings, getProject, getInvoicesByProject,
    getTimeEntriesByProject, getPortalUpdates, getEntityFiles,
  } = useApp();
  const { access } = useAuth();
  const { publish } = portalActions(access);
  const settings = getPortalSettings(projectId);
  const project = getProject(projectId);

  const savedOrder = settings?.section_order ?? DEFAULT_SECTION_ORDER;
  const [order, setOrder] = useState<PortalSectionKey[]>([...savedOrder]);
  // A saved order from elsewhere replaces the local one, adjusted during render.
  const [syncedOrder, setSyncedOrder] = useState(savedOrder);
  if (savedOrder !== syncedOrder) {
    setSyncedOrder(savedOrder);
    setOrder([...savedOrder]);
  }

  // Pointer-event drag to reorder. Order only matters within a column, so a
  // row can only be dropped among its own column's rows.
  const [draggedKey, setDraggedKey] = useState<PortalSectionKey | null>(null);
  const dragKeyRef = useRef<PortalSectionKey | null>(null);
  const lastTargetRef = useRef<PortalSectionKey | null>(null);
  const orderRef = useRef(order);
  useEffect(() => {
    orderRef.current = order;
  }, [order]);

  const startDrag = useCallback(
    (key: PortalSectionKey, e: React.PointerEvent) => {
      e.preventDefault();
      dragKeyRef.current = key;
      lastTargetRef.current = null;
      setDraggedKey(key);

      const handleMove = (moveEvent: PointerEvent) => {
        const el = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
        const targetKey = el?.closest('[data-section-key]')?.getAttribute('data-section-key') as PortalSectionKey | null;
        const dragged = dragKeyRef.current;
        if (!targetKey || !dragged || targetKey === dragged || targetKey === lastTargetRef.current) return;
        if (MAIN_COLUMN.has(targetKey) !== MAIN_COLUMN.has(dragged)) return;
        lastTargetRef.current = targetKey;
        setOrder((prev) => {
          const from = prev.indexOf(dragged);
          const to = prev.indexOf(targetKey);
          if (from === -1 || to === -1 || from === to) return prev;
          const next = [...prev];
          next.splice(from, 1);
          next.splice(to, 0, dragged);
          return next;
        });
      };
      const handleUp = () => {
        document.removeEventListener('pointermove', handleMove);
        document.removeEventListener('pointerup', handleUp);
        setDraggedKey(null);
        dragKeyRef.current = null;
        lastTargetRef.current = null;
        upsertPortalSettings(projectId, { section_order: orderRef.current });
      };
      document.addEventListener('pointermove', handleMove);
      document.addEventListener('pointerup', handleUp);
    },
    [projectId, upsertPortalSettings],
  );

  const [announcement, setAnnouncement] = useState('');
  const focusRow = useRef<HTMLLIElement | null>(null);
  useLayoutEffect(() => {
    focusRow.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.focus();
    focusRow.current = null;
  }, [order]);

  if (!settings || !project) return null;

  const sentInvoices = getInvoicesByProject(projectId).filter(clientSeesInvoice).length;
  const loggedHours = getTimeEntriesByProject(projectId).filter(isClientBillable).length;
  const updates = getPortalUpdates(projectId).length;
  const sharedFiles = getEntityFiles('project', projectId).filter((f) => f.visibility === 'external').length;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

  // What the client sees for a section that is switched on.
  const status = (key: PortalSectionKey): { text: string; showing: boolean } => {
    switch (key) {
      case 'show_progress':
        if (project.status === 'completed' || (project.status === 'archived' && project.status_before_archive === 'completed')) return { text: 'Shows the project as complete', showing: true };
        return portalSchedule(project, true).progress.percent !== null
          ? { text: 'Shows the percentage of the schedule elapsed', showing: true }
          : { text: 'Schedule elapsed shows as unknown', showing: true };
      case 'show_invoices':
        return sentInvoices > 0
          ? { text: `Showing ${plural(sentInvoices, 'invoice')}`, showing: true }
          : { text: 'Hidden until an invoice is sent', showing: false };
      case 'show_hours':
        return loggedHours > 0
          ? { text: `Showing ${plural(loggedHours, 'session')}`, showing: true }
          : { text: 'Hidden until billable hours are approved', showing: false };
      case 'show_updates':
        return updates > 0
          ? { text: `Showing ${plural(updates, 'update')}`, showing: true }
          : { text: 'Hidden until an update is posted', showing: false };
      case 'show_files':
        return sharedFiles > 0
          ? { text: `${plural(sharedFiles, 'shared file')}`, showing: true }
          : { text: 'Shows "No files shared yet"', showing: true };
      case 'show_credentials':
        return { text: 'Client can send you logins', showing: true };
    }
  };

  // A section whose module is off is left out (its switch and place in the
  // order are kept for when it comes back).
  const visible = order.filter((key) => {
    if (key === 'show_hours') return project.hourly_tracking && isModuleEnabled(access, 'time');
    if (key === 'show_invoices') return isModuleEnabled(access, 'billing');
    if (key === 'show_credentials') return isModuleEnabled(access, 'credentials');
    return true;
  });
  const column = (main: boolean) => visible.filter((key) => MAIN_COLUMN.has(key) === main);

  const renderRow = (key: PortalSectionKey, index: number, rows: PortalSectionKey[]) => {
    const move = (offset: number) => {
      const target = rows[index + offset];
      if (!publish || !target) return;
      const next = movePortalSection(order, key, target);
      focusRow.current = document.activeElement?.closest<HTMLLIElement>('li[data-section-key]') ?? null;
      setOrder(next);
      setAnnouncement(`${PORTAL_SECTION_LABELS[key]} moved to position ${index + offset + 1} of ${rows.length}.`);
      upsertPortalSettings(projectId, { section_order: next });
    };
    const on = !!settings[key];
    const { text, showing } = status(key);
    return (
      <li
        key={key}
        data-section-key={key}
        className={`flex items-center gap-2 rounded-lg border px-2 py-2.5 transition-all ${
          on ? 'border-white/[0.08] bg-white/[0.03]' : 'border-white/[0.05] bg-transparent'
        } ${draggedKey === key ? 'ring-2 ring-brand-500/30 opacity-70' : ''}`}
      >
        {publish && <span
          onPointerDown={(e) => startDrag(key, e)}
          className="px-1 py-1 cursor-grab active:cursor-grabbing touch-none select-none text-zinc-600 hover:text-zinc-400"
          aria-hidden="true"
        >
          <GripVertical size={14} />
        </span>}
        <div className="min-w-0 flex-1">
          <p className={`text-sm font-medium ${on ? 'text-zinc-100' : 'text-zinc-500'}`}>{PORTAL_SECTION_LABELS[key]}</p>
          <p className={`text-xs break-words ${!on ? 'text-zinc-600' : showing ? 'text-zinc-500' : 'text-amber-300/80'}`} title={on ? text : 'Off'}>
            {on ? text : 'Off'}
          </p>
        </div>
        {publish && <Toggle
          size="sm"
          checked={on}
          onChange={(next) => upsertPortalSettings(projectId, { [key]: next })}
          aria-label={`Show ${PORTAL_SECTION_LABELS[key]} on the portal`}
          className="flex-shrink-0"
        />}
        {publish && rows.length > 1 && (
          <RowActionsMenu
            label={`Move ${PORTAL_SECTION_LABELS[key]}`}
            actions={[
              { label: 'Move up', icon: <ArrowUp size={14} />, disabled: index === 0, onClick: () => move(-1) },
              { label: 'Move down', icon: <ArrowDown size={14} />, disabled: index === rows.length - 1, onClick: () => move(1) },
            ]}
          />
        )}
      </li>
    );
  };

  return (
    <RailCard
      title="Portal page"
      icon={<LayoutTemplate size={16} className="text-zinc-400" aria-hidden="true" />}
      description={publish ? "What your client sees and in what order. Drag or use the row menu to reorder each column." : "What your client sees and in what order."}
    >
      <span className="sr-only" role="status">{announcement}</span>
      <div className="grid grid-cols-1 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-5">
        <div>
          <GroupLabel as="h3" className="mb-2">Main column</GroupLabel>
          <ul className="space-y-2">{column(true).map(renderRow)}</ul>
        </div>
        <div>
          <GroupLabel as="h3" className="mb-2">Sidebar</GroupLabel>
          <ul className="space-y-2">{column(false).map(renderRow)}</ul>
        </div>
      </div>
    </RailCard>
  );
}
