/**
 * The hosts a local preview may be served on (npm run local:dev -- --public-host
 * <host>): a private or Tailscale IPv4 address (10/8, 172.16/12, 192.168/16,
 * 100.64/10) or a Tailscale MagicDNS name (*.ts.net). Never a public address,
 * so the local stack is only ever reached from this machine or its own network.
 */
'use strict';

function isPreviewHost(value) {
  const host = String(value || '').trim().toLowerCase();
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b, c, d] = ipv4.slice(1).map(Number);
    if ([a, b, c, d].some((part) => part > 255)) return false;
    return a === 10
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127);
  }
  return /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net$/.test(host);
}

module.exports = { isPreviewHost };
