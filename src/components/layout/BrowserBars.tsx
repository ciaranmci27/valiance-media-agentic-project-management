'use client';

import { useEffect } from 'react';
import { paintBrowserBars } from '@/lib/browser-bars';

/** Keeps the browser's bars on the page's colour as the theme changes. The menu repaints them itself (Sidebar). */
export function BrowserBars() {
  useEffect(() => {
    paintBrowserBars();
    const themed = new MutationObserver(paintBrowserBars);
    themed.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
    // The page's colour differs a touch between the phone and desktop layouts.
    const phone = window.matchMedia('(width < 64rem)');
    phone.addEventListener('change', paintBrowserBars);
    return () => {
      themed.disconnect();
      phone.removeEventListener('change', paintBrowserBars);
    };
  }, []);
  return null;
}
