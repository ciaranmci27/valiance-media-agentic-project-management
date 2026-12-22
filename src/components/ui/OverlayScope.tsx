'use client';

import { useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { PopupHost } from './inputs/_shared';

/** Most overlays belong to the document. A page with a permission check
 * can detach its overlays with the rest of its React Activity. */
export function useOverlayHost() {
  return useContext(PopupHost);
}

// Mount before child layout effects try to focus a field or open a popover.
function Mount({ target }: { target: HTMLElement | null }) {
  useLayoutEffect(() => {
    if (!target) return;
    document.body.appendChild(target);
    return () => target.remove();
  }, [target]);
  return null;
}

export function OverlayScope({ children, visible = true }: { children: ReactNode; visible?: boolean }) {
  const [target] = useState(() => {
    if (typeof document === 'undefined') return null;
    const element = document.createElement('div');
    element.className = 'contents';
    return element;
  });
  return <PopupHost.Provider value={target}><Mount target={visible ? target : null} />{children}</PopupHost.Provider>;
}
