'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PortalFileLinks } from '@/lib/portal-file-links';
import { createPortalAccess, filesWithFreshLinks, portalRefusal, PORTAL_LINK_REFRESH_MS, withFreshLinks } from './portal-links';
import type { PortalData } from '@/lib/types';
import type { PinInputRef } from '@/components/ui/PinInput';
import { toast } from '@/components/ui/Toast';
export interface PortalBranding {
  logo_url: string;
  accent_color: string;
  project_name: string;
  welcome_message: string;
}

export type TrackFn = (eventType: string, metadata?: Record<string, unknown>) => void;

const HEARTBEAT_MS = 30_000;

/** The PIN a visitor already validated in this tab, or ''. */
export function getStoredPin(token: string): string {
  try {
    return sessionStorage.getItem(`portal-pin-${token}`) || '';
  } catch {
    return '';
  }
}

function forgetStoredPin(token: string) {
  try { sessionStorage.removeItem(`portal-pin-${token}`); } catch { /* Private browsing. */ }
}

/** `?demo=true` when the app is in demo mode, otherwise ''. */
export function portalDemoQuery(): string {
  if (process.env.NEXT_PUBLIC_DEMO_MODE === 'true') return '?demo=true';
  try {
    return localStorage.getItem('valiance-demo-mode') === 'true' ? '?demo=true' : '';
  } catch {
    return '';
  }
}

/** One session id per portal-token per tab. Regenerated each new tab so the
 *  admin dashboard can tell separate visits apart even from the same client. */
function getOrCreateClientSessionId(token: string): string {
  const key = `portal-session-${token}`;
  try {
    const existing = sessionStorage.getItem(key);
    if (existing && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(existing)) {
      return existing;
    }
    const fresh = crypto.randomUUID();
    sessionStorage.setItem(key, fresh);
    return fresh;
  } catch {
    // sessionStorage can throw in privacy modes; fall back to in-memory.
    return crypto.randomUUID();
  }
}

/** Snapshot of client-reported context. Sent with every event the portal
 *  page emits so the dashboard can break sessions down by device/timezone. */
function getClientContext() {
  if (typeof window === 'undefined') return undefined;
  const conn = (navigator as unknown as { connection?: { effectiveType?: string } }).connection;
  return {
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    language: navigator.language,
    screen_width: window.screen?.width ?? null,
    screen_height: window.screen?.height ?? null,
    viewport_width: window.innerWidth,
    viewport_height: window.innerHeight,
    connection_type: conn?.effectiveType ?? null,
    color_scheme: window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    reduced_motion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  };
}

/**
 * Everything the portal page needs from the network: the single portal
 * fetch, the PIN flow and its sessionStorage memory, analytics tracking
 * (heartbeat while visible, section views via IntersectionObserver on
 * `[data-portal-section]`), and client file uploads.
 */
export function usePortalData(token: string) {
  const [data, setData] = useState<PortalData | null>(null);
  const [loading, setLoading] = useState(true);
  const [retryable, setRetryable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pinRequired, setPinRequired] = useState(false);
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState(false);
  // The server's lockout copy while too many wrong PINs are cooling off.
  const [pinLockMessage, setPinLockMessage] = useState<string | null>(null);
  const [pinSubmitting, setPinSubmitting] = useState(false);
  const pinRef = useRef<PinInputRef>(null);
  const [branding, setBranding] = useState<PortalBranding | null>(null);

  // Stable session id for the lifetime of this tab. Sent on every portal API
  // call so the server can group events into one "visit" in the analytics view.
  const sessionId = useRef<string>('');
  /** When the page's file links were signed (see refreshLinks). */
  const linksAtRef = useRef(0);
  if (typeof window !== 'undefined' && !sessionId.current) {
    sessionId.current = getOrCreateClientSessionId(token);
  }

  const [localFiles, setLocalFiles] = useState<PortalData['files']>([]);
  const [fileUploading, setFileUploading] = useState(false);
  const [access, setAccess] = useState<ReturnType<typeof createPortalAccess> | null>(null);
  useEffect(() => () => access?.abort(), [access]);

  // A stale response cannot lock a visitor out of a newer session.
  const checkAccess = useCallback(async (response: Response) => {
    if (!access || access.signal.aborted) return false;
    if (response.ok) return true;
    const refusal = await portalRefusal(response);
    if (access.signal.aborted) return false;
    if (!refusal) return true;

    access.abort();
    setAccess(null);
    setData(null);
    setLocalFiles([]);
    setFileUploading(false);
    setPin('');
    setBranding(null);
    if (refusal.kind === 'pin') {
      if (!refusal.lock) forgetStoredPin(token);
      setPinRequired(true);
      setPinLockMessage(refusal.lock);
      setPinError(Boolean(refusal.lock));
    } else {
      setRetryable(true);
      setError('This portal is not available.');
    }
    return false;
  }, [access, token]);

  /** Tracking checks the same PIN as the portal. Only explicit access
   * refusals end the session. Network errors and event quotas do not. */
  const track = useCallback<TrackFn>((eventType, metadata = {}) => {
    if (!sessionId.current || !access || access.signal.aborted) return;
    try {
      const storedPin = access.pin;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'x-portal-session-id': sessionId.current,
      };
      if (storedPin) headers['x-portal-pin'] = storedPin;
      fetch(`/api/portal/${token}/track${portalDemoQuery()}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          event_type: eventType,
          session_id: sessionId.current,
          metadata,
          client: getClientContext(),
        }),
        keepalive: true,
      }).then(checkAccess).catch(() => { /* silent */ });
    } catch {
      /* silent */
    }
  }, [token, access, checkAccess]);

  const fetchPortal = useCallback(async (pinValue?: string, signal?: AbortSignal) => {
    if (pinValue) setPinSubmitting(true);
    else setLoading(true);
    setRetryable(false);
    setError(null);
    setPinError(false);

    // Reuse a previously validated PIN so a reload doesn't force re-entry
    const effectivePin = pinValue || getStoredPin(token) || undefined;

    try {
      const headers: Record<string, string> = {};
      if (effectivePin) headers['x-portal-pin'] = effectivePin;
      if (sessionId.current) headers['x-portal-session-id'] = sessionId.current;
      const res = await fetch(`/api/portal/${token}${portalDemoQuery()}`, { headers, signal, cache: 'no-store' });

      if (res.status === 401 || res.status === 429) {
        const body = await res.json();
        if (body.pin_required) {
          // A stored PIN that no longer works is stale; drop it silently.
          // A lockout says nothing about the stored PIN, so it stays.
          if (!pinValue && effectivePin && !body.locked) forgetStoredPin(token);
          setPinRequired(true);
          if (body.branding) setBranding(body.branding);
          if (pinValue || body.locked) {
            setPinError(true);
            setPinLockMessage(body.locked ? body.error : null);
            setPin('');
            setTimeout(() => pinRef.current?.focus(), 300);
          }
          return;
        }
      }

      if (res.status === 404) {
        setError('This portal is not available.');
        return;
      }

      if (!res.ok) {
        setRetryable(true);
        setError('Something went wrong. Please try again later.');
        return;
      }

      const portalData: PortalData = await res.json();
      if (signal?.aborted) return;
      setAccess(createPortalAccess(effectivePin));
      setPin('');
      setLocalFiles(portalData.files);
      setData(portalData);
      linksAtRef.current = Date.now();
      setPinRequired(false);
      setPinLockMessage(null);

      if (effectivePin) {
        try { sessionStorage.setItem(`portal-pin-${token}`, effectivePin); } catch { /* Private browsing. */ }
      }
    } catch {
      if (signal?.aborted) return;
      setRetryable(true);
      setError('Failed to load portal. Please check your connection.');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setPinSubmitting(false);
      }
    }
  }, [token]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPortal(undefined, controller.signal);
    return () => controller.abort();
  }, [fetchPortal]);

  const submitPin = useCallback((value: string) => {
    if (pinSubmitting) return;
    fetchPortal(value);
  }, [pinSubmitting, fetchPortal]);

  const changePin = useCallback((value: string) => {
    setPin(value);
    setPinError(false);
  }, []);

  // Heartbeat: ping while the tab is focused so the dashboard can show
  // "spent 4 minutes here" rather than just "opened it". Skipped on the PIN
  // screen because there's no session to attribute the ping to yet.
  useEffect(() => {
    if (!data || pinRequired) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer != null) return;
      timer = setInterval(() => {
        if (document.visibilityState === 'visible') track('heartbeat');
      }, HEARTBEAT_MS);
    };
    const stop = () => {
      if (timer != null) {
        clearInterval(timer);
        timer = null;
      }
    };
    if (document.visibilityState === 'visible') start();
    const onVis = () => {
      if (document.visibilityState !== 'visible') return stop();
      track('heartbeat');
      start();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      stop();
    };
  }, [data, pinRequired, track]);

  // Files live in private buckets and their links last an hour: an open page
  // asks for fresh ones before they run out (checked each minute and when the
  // tab comes back), and when a picture fails to load. Not a visit, so no
  // analytics event.
  const refreshLinks = useCallback(async () => {
    if (!access || access.signal.aborted || portalDemoQuery()) return;
    return access.refresh(async () => {
      try {
        const storedPin = access.pin;
        const headers: Record<string, string> = {};
        if (storedPin) headers['x-portal-pin'] = storedPin;
        const res = await fetch(`/api/portal/${token}/links`, { headers, signal: access.signal, cache: 'no-store' });
        if (!await checkAccess(res) || !res.ok) return;
        const links: PortalFileLinks = await res.json();
        if (access.signal.aborted) return;
        setData((prev) => (prev ? withFreshLinks(prev, links) : prev));
        setLocalFiles((prev) => filesWithFreshLinks(prev, links));
        linksAtRef.current = Date.now();
        return links;
      } catch {
        /* the next check tries again */
      }
    });
  }, [token, access, checkAccess]);
  const hasData = data !== null;
  useEffect(() => {
    if (!hasData || pinRequired) return;
    const check = () => {
      if (document.visibilityState === 'visible' && Date.now() - linksAtRef.current > PORTAL_LINK_REFRESH_MS) void refreshLinks();
    };
    const timer = setInterval(check, 60_000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [hasData, pinRequired, refreshLinks]);

  const firedSectionsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!data || pinRequired) return;
    const els = document.querySelectorAll<HTMLElement>('[data-portal-section]');
    if (els.length === 0) return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const key = entry.target.getAttribute('data-portal-section');
        if (!key || firedSectionsRef.current.has(key)) continue;
        firedSectionsRef.current.add(key);
        track('section_view', { section: key });
      }
    }, { threshold: 0.4 });
    els.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [data, pinRequired, track]);

  const uploadFile = useCallback(async (file: File) => {
    if (!access || access.signal.aborted) return;
    setFileUploading(true);
    try {
      const storedPin = access.pin;
      const body = new FormData();
      body.append('file', file);
      const headers: Record<string, string> = {};
      if (storedPin) headers['x-portal-pin'] = storedPin;
      const res = await fetch(`/api/portal/${token}/files`, { method: 'POST', body, headers });
      if (!await checkAccess(res)) return;
      if (!res.ok) {
        const json = await res.json().catch(() => ({ error: 'Upload failed' }));
        toast('error', json.error || 'Upload failed');
        return;
      }
      const newFile = await res.json();
      if (access?.signal.aborted) return;
      setLocalFiles(prev => [newFile, ...prev]);
      toast('success', `"${file.name}" uploaded successfully`);
    } catch {
      if (!access?.signal.aborted) toast('error', 'Upload failed. Please check your connection.');
    } finally {
      if (!access?.signal.aborted) setFileUploading(false);
    }
  }, [token, access, checkAccess]);

  return {
    data,
    loading,
    checkAccess,
    signal: access?.signal,
    accessPin: access?.pin,
    retry: retryable ? () => void fetchPortal() : undefined,
    error,
    branding,
    pinRequired,
    pin,
    pinError,
    pinLockMessage,
    pinSubmitting,
    pinRef,
    changePin,
    submitPin,
    track,
    localFiles,
    fileUploading,
    uploadFile,
    refreshLinks,
  };
}
