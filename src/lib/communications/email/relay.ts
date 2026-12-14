// Fresh installations and sample inboxes use a documentation domain until setup.
export function isExampleDomain(domain: string): boolean {
  return /(?:^|\.)example\.(?:com|net|org)\.?$/i.test(domain.trim());
}

export function configuredRelay(domain: string): string {
  return isExampleDomain(domain) ? '' : domain.trim().toLowerCase().replace(/\.$/, '');
}

export function forwardingAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const at = address.lastIndexOf('@');
  return at > 0 && configuredRelay(address.slice(at + 1)) ? address : null;
}

export const RELAY_REQUIRED = 'An Owner must set up the relay domain in Settings under Email, Receiving. Then return here for your forwarding address.';
export const EXAMPLE_RELAY_ERROR = 'Example domains cannot receive mail. Use your own subdomain or the receiving address from your Resend account.';
