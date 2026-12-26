import type { Brand } from '@/lib/brand';
import type { Contact, Project, ProjectInvoice } from '@/lib/types';
import { invoiceOutstanding, invoicePaidTotal, invoiceTaxRate, invoiceTotal, isPartiallyPaid } from '@/lib/invoice-payments';

/** The demo's answer to the invoice email preview the server renders: same template, same rules, no request. */
export async function demoInvoiceEmail({ invoice, project, client, brand, region, overrides, recipients }: {
  invoice: ProjectInvoice | undefined;
  project: Project | undefined;
  client: Contact | undefined;
  brand: Brand;
  region: { currency: string; locale: string };
  overrides: Record<string, string>;
  recipients: { to?: string[]; cc: string[]; bcc: string[] };
}) {
  if (!invoice || !project) return { error: 'Invoice not found' };
  if (!client) return { error: 'This project has no primary client yet', code: 'NO_CLIENT' };
  const email = project.billing_email?.trim() || client.email?.trim();
  if (!email) return { error: 'This project has no client email address yet', code: 'NO_CLIENT_EMAIL' };

  const { buildInvoiceEmail, invoiceEmailDefaults } = await import('@/lib/email/templates/client/invoice');
  const sent: ProjectInvoice = invoice.status === 'draft' ? { ...invoice, status: 'sent' } : invoice;
  const rate = invoiceTaxRate(sent, project.tax_rate);
  const partPaid = isPartiallyPaid(sent, rate);
  const shared = {
    projectName: project.name,
    invoiceNumber: sent.invoice_number,
    paidSoFar: partPaid ? invoicePaidTotal(sent) : 0,
    dueDate: sent.due_date,
    paidDate: sent.paid_date,
    status: sent.status,
    currency: (sent.currency || region.currency).toUpperCase(),
    locale: region.locale,
  };
  const amount = partPaid ? invoiceOutstanding(sent, rate) : invoiceTotal(sent, rate);
  const defaults = invoiceEmailDefaults({ ...shared, amount });
  const typed = Object.fromEntries(Object.entries(overrides).filter(([, value]) => value.trim()));
  const mail = buildInvoiceEmail({
    ...shared,
    brand,
    clientName: client.name || 'there',
    portalUrl: null,
    invoiceAmount: amount,
    issueDate: sent.date,
    slots: { ...defaults, ...typed },
  });
  return {
    ...mail,
    to: recipients.to?.length ? recipients.to : [email],
    cc: recipients.cc,
    bcc: recipients.bcc,
    defaults: { ...defaults } as Record<string, string>,
    metadata: {},
    attachments: [],
  };
}
