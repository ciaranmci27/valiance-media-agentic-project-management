'use client';

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, ReactNode } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useRouter } from 'next/navigation';
import type { User } from '@supabase/supabase-js';
import { useDemo } from '@/lib/demo-context';
import { DEMO_USER_ID, DEMO_ADMIN_TEAM_MEMBER_ID } from '@/lib/demo-data';
import type { AccessContext } from '@/lib/access-control';
import { MODULE_IDS, type ModuleId } from '@/lib/modules/registry';
import { PM_SCHEMA } from '@/lib/supabase/schema';
import { invalidateAccessReads } from '@/lib/query-cache';
import { changedAccessTables, createWorkspaceIdentity } from '@/lib/workspace-identity';

interface AuthContextType {
  user: User | null;
  teamMemberId: string | null;
  access: AccessContext | null;
  accessError: string | null;
  loading: boolean;
  refreshAccess: () => Promise<void>;
  /**
   * Demo mode only: switch modules on the sample workspace (lasts until a
   * reload, like every other demo change). Outside demo mode, modules change
   * through Settings > Features and arrive here through realtime.
   */
  setDemoModules: (modules: ModuleId[]) => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const { isDemoMode, isEnvForcedDemo } = useDemo();
  const [user, setUser] = useState<User | null>(() => isEnvForcedDemo
    ? { id: DEMO_USER_ID, email: 'demo@example.com' } as User : null);
  const [teamMemberId, setTeamMemberId] = useState<string | null>(null);
  const [access, setAccess] = useState<AccessContext | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!isEnvForcedDemo);
  const [demoModules, setDemoModules] = useState<ModuleId[]>(() => [...MODULE_IDS]);
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [identity] = useState(() => createWorkspaceIdentity(
    () => fetch('/api/workspace/me', { cache: 'no-store' }),
    (next, error) => {
      setTeamMemberId(next?.member_id ?? null);
      setAccess(next);
      setAccessError(error);
      setLoading(false);
    },
  ));
  const loadWorkspaceIdentity = identity.apply;
  const sessionUser = useRef<string | null>(null);

  useEffect(() => {
    if (isEnvForcedDemo) return;

    const getUser = async () => {
      // /me checks the session on the server itself, so it starts alongside
      // the browser's own check instead of after it. Its answer is only used
      // once that check confirms a user.
      const read = identity.start();
      read.catch(() => {});
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (!identity.current(read)) return;
        sessionUser.current = user?.id ?? null;
        setUser(user);
        if (user) await identity.apply(read).catch(() => {});
        else identity.reset();
      } catch {
        if (!identity.current(read)) return;
        sessionUser.current = null;
        setUser(null);
        identity.reset();
      }
    };

    getUser();

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        const nextUser = session?.user ?? null;
        if (!nextUser || (sessionUser.current && sessionUser.current !== nextUser.id)) identity.reset();
        sessionUser.current = nextUser?.id ?? null;
        // Dedupe by id+updated_at so a no-op TOKEN_REFRESHED (Supabase
        // auto-refreshes the JWT every tab focus) doesn't propagate a new
        // user reference. Without this, every focus cascades through
        // AppProvider's loadData effect and replaces every state array,
        // causing visible re-renders downstream (e.g. the invoice PDF
        // preview regenerating its blob on every tab switch).
        setUser((prev) => {
          if (
            prev?.id === nextUser?.id &&
            prev?.updated_at === nextUser?.updated_at
          ) {
            return prev;
          }
          return nextUser;
        });
        if (nextUser && (_event === 'SIGNED_IN' || _event === 'USER_UPDATED')) {
          // Supabase holds the auth lock while this callback runs.
          void loadWorkspaceIdentity().catch(() => {});
        }
      }
    );

    return () => subscription.unsubscribe();
  }, [identity, isEnvForcedDemo, loadWorkspaceIdentity, supabase]);

  useEffect(() => {
    if (!user || isEnvForcedDemo) return;
    const refreshOnFocus = () => { void loadWorkspaceIdentity().catch(() => {}); };
    window.addEventListener('focus', refreshOnFocus);
    return () => window.removeEventListener('focus', refreshOnFocus);
  }, [isEnvForcedDemo, loadWorkspaceIdentity, user]);

  // An Owner switching a module changes what everyone may do: every open tab
  // re-reads its access at once, and the app reshapes around the new set.
  useEffect(() => {
    if (!user || isEnvForcedDemo) return;
    const channel = supabase
      .channel('workspace-modules')
      .on('postgres_changes', { event: '*', schema: PM_SCHEMA, table: 'workspace_modules' }, () => {
        void identity.refresh().catch(() => {});
      })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [identity, isEnvForcedDemo, supabase, user]);

  const signOut = async () => {
    await supabase.auth.signOut();
    setUser(null);
    sessionUser.current = null;
    identity.reset();
    router.push('/login');
  };

  // When demo mode is admin-toggled (not env-forced), the real user session
  // stays active but we override teamMemberId so task filters, dashboard
  // widgets, etc. reference a demo team member instead of the real one.
  const effectiveTeamMemberId = isDemoMode ? DEMO_ADMIN_TEAM_MEMBER_ID : teamMemberId;

  const effectiveAccess = useMemo<AccessContext | null>(() => {
    if (isDemoMode) {
      return {
        member_id: DEMO_ADMIN_TEAM_MEMBER_ID,
        role: 'owner',
        status: 'active',
        app_permissions: ['*'],
        api_permissions: ['*'],
        project_ids: [],
        modules: demoModules,
      };
    }
    return access;
  }, [access, demoModules, isDemoMode]);

  // A focus refresh can reveal a permission change without a realtime
  // event. Drop private answers before paint. Sign-out and suspension
  // unmount AppProvider, which already clears the complete cache.
  const previousAccess = useRef<AccessContext | null>(null);
  useLayoutEffect(() => {
    const previous = previousAccess.current;
    previousAccess.current = isDemoMode ? null : access;
    if (!isDemoMode && previous && access && previous !== access) invalidateAccessReads(changedAccessTables(previous, access));
  }, [access, isDemoMode]);

  return (
    <AuthContext.Provider value={{ user, teamMemberId: effectiveTeamMemberId, access: effectiveAccess, accessError, loading, refreshAccess: identity.refresh, setDemoModules, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
