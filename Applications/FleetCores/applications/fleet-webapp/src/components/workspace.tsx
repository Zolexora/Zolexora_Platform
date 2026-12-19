import { useEffect, useState, type ReactNode } from 'react';
import {
  Check,
  CreditCard,
  LockKeyhole,
  Loader2,
  ShieldAlert,
  WalletCards,
} from 'lucide-react';
import type { WorkspaceType } from '../types';
import { useAuth } from '../features/auth/useAuth';
import { ApiError, apiClient } from '../lib/api';
import { clearBootstrapCache, setActiveOrgId } from '../lib/session';
import { PLANS } from './PricingGrid';

const PRODUCTS = [
  { id: 'SP_PASSENGER', title: 'Passenger' },
  { id: 'SP_CARGO', title: 'Cargo' },
  { id: 'CLIENT', title: 'Service Recipient workspace' },
] as const;

const ADD_ONS = [
  { id: 'client_portal', name: 'Branded client portals' },
  { id: 'settlements', name: 'Driver settlements & FASTag' },
  { id: 'advanced_rates', name: 'Advanced rate cards' },
  { id: 'branches_rbac', name: 'Multi-branch & custom access' },
  { id: 'api_integrations', name: 'API & ERP integrations' },
] as const;

const PAYMENT_METHODS = [
  { id: 'upi', name: 'UPI' },
  { id: 'card', name: 'Credit or debit card' },
  { id: 'bank', name: 'Bank transfer' },
] as const;

function mapBusinessKindToFleetCoresType(kind?: string | null): string {
  switch ((kind || '').toLowerCase()) {
    case 'individual': return 'Freelancer / Individual';
    case 'proprietor':
    case 'sole_proprietorship': return 'Sole Proprietorship / Proprietor';
    case 'llp': return 'Limited Liability Partnership (LLP)';
    case 'partnership': return 'Partnership Firm';
    case 'huf': return 'Hindu Undivided Family (HUF)';
    case 'trust': return 'Trust';
    case 'society':
    case 'association': return 'Society';
    case 'government':
    case 'public_body': return 'Government Organisation';
    default: return 'Private Limited Company';
  }
}

function BrandMark() {
  return <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent)] text-sm font-black text-[var(--accent-ink)]">Z</div>;
}

const formatINR = (amount: number) => new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
}).format(amount);

function redirectToWorkspace(organisationId: string) {
  setActiveOrgId(organisationId);
  clearBootstrapCache();
  window.location.replace('/dashboard');
}

function ErrorBox({ message }: { message: string | null }) {
  if (!message) return null;
  return <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3.5 text-sm text-[var(--danger)]"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{message}</div>;
}

function ChoiceCard({ selected, onClick, children, className = '', role = 'checkbox' }: { selected: boolean; onClick: () => void; children: ReactNode; className?: string; role?: 'checkbox' | 'radio' }) {
  return <button type="button" role={role} aria-checked={selected} onClick={onClick} className={`rounded-2xl border p-4 text-left transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)] ${selected ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]' : 'border-[var(--border)] bg-[var(--surface-solid)] hover:border-[var(--accent)]/50'} ${className}`}>{children}</button>;
}

/** Signup and plan selection flow. Payment is a visual preview until subscription checkout is connected. */
export function WorkspaceSetup() {
  const { businessSession, authMe, signOut } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const workspaceName = businessSession?.org?.name || authMe?.org_name || authMe?.full_name || '';
  const [selectedPlan, setSelectedPlan] = useState(1);
  const [billing, setBilling] = useState<'monthly' | 'yearly'>('yearly');
  const [products, setProducts] = useState<string[]>(['SP_PASSENGER']);
  const [addOns, setAddOns] = useState<string[]>([]);
  const [paymentMethod, setPaymentMethod] = useState('upi');

  const isOwner = !authMe?.zolexora_org_id || authMe?.is_commander || businessSession?.org?.role === 'owner' || authMe?.role_code === 'owner';
  const businessName = businessSession?.org?.name || authMe?.org_name || 'Your organisation';
  const organisationId = businessSession?.org?.zolexora_org_id || authMe?.zolexora_org_id;
  const plan = PLANS[selectedPlan];
  const spSelected = products.some((product) => product.startsWith('SP_'));
  const workspaceType: WorkspaceType = products.includes('CLIENT') && !spSelected ? 'SERVICE_RECIPIENT' : 'SERVICE_PROVIDER';
  const planPrice = billing === 'yearly' ? plan.yearlyMonthlyPrice : plan.monthlyPrice;
  const finalPlanAmount = billing === 'yearly' ? plan.yearlyTotalAmount : plan.monthlyPriceAmount;
  const toggle = (items: string[], id: string, update: (next: string[]) => void) => update(items.includes(id) ? items.filter((item) => item !== id) : [...items, id]);
  const recoverExistingWorkspace = async () => {
    const me = await apiClient<{ organisation_id: string | null }>('/api/v1/auth/me');
    if (!me.organisation_id) return false;
    redirectToWorkspace(me.organisation_id);
    return true;
  };

  useEffect(() => {
    if (!businessSession || authMe?.organisation_id) return;
    let cancelled = false;
    void apiClient<{ organisation_id: string | null }>('/api/v1/auth/me')
      .then((me) => {
        if (!cancelled && me.organisation_id) redirectToWorkspace(me.organisation_id);
      })
      .catch(() => {
        // Keep onboarding available when the workspace lookup is temporarily unavailable.
      });
    return () => { cancelled = true; };
  }, [authMe?.organisation_id, businessSession?.session_id]);

  if (!isOwner) {
    return (
      <main className="w-full max-w-2xl rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-7 shadow-xl sm:p-10">
        <BrandMark />
        <div className="mt-7 inline-flex rounded-full border border-[var(--warning-border)] bg-[var(--warning-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--warning)]">Owner setup required</div>
        <h1 className="mt-4 text-3xl font-bold tracking-tight text-[var(--ink)]">Your workspace is not ready yet</h1>
        <p className="mt-2 text-sm leading-6 text-[var(--muted)]">{businessName}&apos;s owner needs to complete FleetCores setup before team members can continue.</p>
        {organisationId && <p className="mt-5 break-all rounded-xl bg-[var(--surface-soft)] p-3 font-mono text-xs text-[var(--muted)]">Organisation: {organisationId}</p>}
        <button type="button" onClick={() => void signOut()} className="mt-5 min-h-11 w-full rounded-xl border border-[var(--border)] text-sm font-semibold text-[var(--ink)]">Sign out</button>
      </main>
    );
  }

  return (
    <main className="w-full max-w-7xl">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border)] pb-4">
        <div className="flex items-center gap-3"><BrandMark /><div><p className="text-sm font-bold text-[var(--ink)]">FleetCores</p><p className="text-[11px] text-[var(--muted)]">Workspace setup</p></div></div>
        <button type="button" onClick={() => void signOut()} className="rounded-lg px-3 py-2 text-sm font-medium text-[var(--muted)] hover:bg-[var(--surface-soft)] hover:text-[var(--ink)]">Sign out</button>
      </header>

      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-xl font-bold tracking-tight text-[var(--ink)] sm:text-2xl">Set up your workspace</h1><p className="mt-1 text-xs text-[var(--muted)]">Choose a plan, products, and optional features.</p></div>
        <span className="rounded-full bg-[var(--surface-soft)] px-3 py-1.5 text-[11px] font-medium text-[var(--muted)]">Setup · 1 of 1</span>
      </div>

      <div className="grid grid-cols-1 items-stretch gap-5 md:grid-cols-2">
      <section aria-labelledby="selection-heading" className="flex h-full min-w-0 flex-col">
        <div className="mb-2 min-h-10"><p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--accent)]">Section 1</p><h2 id="selection-heading" className="text-base font-bold text-[var(--ink)]">Plan & products</h2></div>
        <div className="min-w-0 flex-1 divide-y divide-[var(--border)] rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 sm:px-5">
          <section aria-labelledby="plan-heading" className="py-4">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <div><h3 id="plan-heading" className="text-sm font-bold text-[var(--ink)]">Choose a base plan</h3></div>
              <div className="inline-flex rounded-xl border border-[var(--border)] bg-[var(--surface-soft)] p-1" role="group" aria-label="Billing period">
                <button type="button" onClick={() => setBilling('monthly')} aria-pressed={billing === 'monthly'} className={`rounded-lg px-3 py-2 text-xs font-semibold ${billing === 'monthly' ? 'bg-[var(--surface)] text-[var(--ink)] shadow-sm' : 'text-[var(--muted)]'}`}>Monthly</button>
                <button type="button" onClick={() => setBilling('yearly')} aria-pressed={billing === 'yearly'} className={`rounded-lg px-3 py-2 text-xs font-semibold ${billing === 'yearly' ? 'bg-[var(--surface)] text-[var(--ink)] shadow-sm' : 'text-[var(--muted)]'}`}>Yearly · Save 10%</button>
              </div>
            </div>
            <div role="radiogroup" aria-label="Base plan" className="grid grid-cols-1 gap-2">
              {PLANS.map((item, index) => <ChoiceCard key={item.name} role="radio" selected={selectedPlan === index} onClick={() => setSelectedPlan(index)} className="p-3">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                  <div className="flex items-center gap-2"><h3 className="text-sm font-bold text-[var(--ink)]">{item.name}</h3>{item.badge && <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]">{item.badge}</span>}</div>
                  <p className="text-sm font-bold tabular-nums text-[var(--ink)]">{billing === 'yearly' ? item.yearlyMonthlyPrice : item.monthlyPrice}<span className="ml-1 text-[10px] font-normal text-[var(--muted)]">/ month</span></p>
                </div>
                <p className="mt-0.5 text-[10px] text-[var(--muted)]">{billing === 'yearly' ? item.yearlyTotalNote : 'Billed monthly'}</p>
                <ul className="mt-2 grid gap-x-4 gap-y-1 border-t border-[var(--border)] pt-2 sm:grid-cols-2">{item.features.map((feature) => <li key={feature} className="flex gap-1.5 text-[10px] leading-4 text-[var(--muted)]"><Check className="mt-0.5 h-3 w-3 shrink-0 text-[var(--accent)]" />{feature}</li>)}</ul>
              </ChoiceCard>)}
            </div>
          </section>

          <section aria-labelledby="products-heading" className="py-4">
            <h3 id="products-heading" className="mb-2 text-sm font-bold text-[var(--ink)]">Select products</h3>
            <fieldset aria-labelledby="products-heading" className="grid gap-x-5 gap-y-2 sm:grid-cols-3">{PRODUCTS.map(({ id, title }) => <label key={id} className="flex cursor-pointer items-center gap-2 py-1 text-xs text-[var(--ink)]"><input type="checkbox" checked={products.includes(id)} onChange={() => toggle(products, id, setProducts)} className="h-4 w-4 accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" />{title}</label>)}</fieldset>
          </section>

          <section aria-labelledby="addons-heading" className="py-4">
            <h3 id="addons-heading" className="mb-2 text-sm font-bold text-[var(--ink)]">Feature add-ons</h3>
            <fieldset aria-labelledby="addons-heading" className="grid gap-x-5 gap-y-2 sm:grid-cols-2">{ADD_ONS.map((item) => <label key={item.id} className="flex cursor-pointer items-center gap-2 py-1 text-xs text-[var(--ink)]"><input type="checkbox" checked={addOns.includes(item.id)} onChange={() => toggle(addOns, item.id, setAddOns)} className="h-4 w-4 accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" />{item.name}</label>)}</fieldset>
          </section>

        </div>
      </section>

      <section aria-labelledby="payment-heading" className="flex h-full min-w-0 flex-col">
        <div className="mb-2 min-h-10"><p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--accent)]">Section 2</p><h2 id="payment-heading" className="text-base font-bold text-[var(--ink)]">Payment & order review</h2></div>
        <div className="flex-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
          <div className="space-y-3">
          <div className="border-b border-[var(--border)] pb-4">
            <h3 className="text-sm font-bold text-[var(--ink)]">Payment preference</h3>
            <div role="radiogroup" aria-label="Preferred payment method" className="mt-3 grid gap-2 sm:grid-cols-3">{PAYMENT_METHODS.map((method) => <ChoiceCard key={method.id} role="radio" selected={paymentMethod === method.id} onClick={() => setPaymentMethod(method.id)} className="flex items-center gap-2 p-2.5"><CreditCard className="h-4 w-4 text-[var(--accent)]" /><span className="text-xs font-semibold text-[var(--ink)]">{method.name}</span></ChoiceCard>)}</div>
            <div className="mt-3 flex items-center gap-2 text-[10px] text-[var(--muted)]"><LockKeyhole className="h-3.5 w-3.5" /><span>Preview only. No payment or plan activation.</span></div>
          </div>

          <aside className="pt-1">
            <h3 className="text-sm font-bold text-[var(--ink)]">Order summary</h3>
            <p className="mt-1 truncate text-[11px] text-[var(--muted)]">{workspaceName || businessName}</p>
            <div className="my-3 h-px bg-[var(--border)]" />
            <div className="flex items-start justify-between gap-3"><div><p className="text-sm font-semibold text-[var(--ink)]">{plan.name}</p><p className="mt-1 text-xs text-[var(--muted)]">{billing === 'yearly' ? 'Annual billing' : 'Monthly billing'}</p></div><p className="text-right text-sm font-bold text-[var(--ink)]">{planPrice}<span className="font-normal text-[var(--muted)]">/mo</span></p></div>
            <div className="my-3 h-px bg-[var(--border)]" />
            <p className="text-xs font-semibold text-[var(--ink)]">Selected products</p>
            <ul className="mt-2 space-y-1.5">{products.map((id) => <li key={id} className="flex items-center gap-2 text-xs text-[var(--muted)]"><Check className="h-3.5 w-3.5 text-[var(--success)]" />{PRODUCTS.find((product) => product.id === id)?.title}</li>)}{products.length === 0 && <li className="text-xs text-[var(--muted)]">Choose at least one product</li>}</ul>
            {addOns.length > 0 && <div className="mt-3"><p className="text-xs font-semibold text-[var(--ink)]">Selected add-ons</p><ul className="mt-1 space-y-1">{addOns.map((id) => <li key={id} className="text-[11px] text-[var(--muted)]">{ADD_ONS.find((item) => item.id === id)?.name}</li>)}</ul></div>}
            <div className="my-3 h-px bg-[var(--border)]" />
            <p className="text-xs font-semibold text-[var(--ink)]">Price breakdown</p>
            <dl className="mt-2 space-y-2 text-[11px]">
              <div className="flex justify-between gap-3 text-[var(--muted)]"><dt>{billing === 'yearly' ? `Base plan (${formatINR(plan.monthlyPriceAmount)} × 12)` : 'Base plan / month'}</dt><dd className="shrink-0 font-medium text-[var(--ink)]">{billing === 'yearly' ? formatINR(plan.monthlyPriceAmount * 12) : formatINR(plan.monthlyPriceAmount)}</dd></div>
              {billing === 'yearly' && <div className="flex justify-between gap-3 text-[var(--muted)]"><dt>Annual discount</dt><dd className="shrink-0 font-medium text-[var(--success)]">−{formatINR(plan.yearlyDiscountAmount)}</dd></div>}
              <div className="flex justify-between gap-3 text-[var(--muted)]"><dt>Add-ons ({addOns.length})</dt><dd className="shrink-0">{addOns.length ? 'Quoted separately' : formatINR(0)}</dd></div>
              <div className="flex justify-between gap-3 text-[var(--muted)]"><dt>GST</dt><dd className="shrink-0">To be confirmed</dd></div>
            </dl>
            <div className="my-3 h-px bg-[var(--border)]" />
            <div className="flex items-end justify-between gap-3"><span className="text-xs font-semibold text-[var(--ink)]">Final payable<br /><span className="text-[10px] font-normal text-[var(--muted)]">Plan only, before add-ons & GST</span></span><span className="text-right text-lg font-bold text-[var(--ink)]">{formatINR(finalPlanAmount)}<span className="block text-[10px] font-normal text-[var(--muted)]">{billing === 'yearly' ? 'per year' : 'per month'}</span></span></div>
            <div className="mt-3 flex justify-between text-[11px] text-[var(--muted)]"><span>Payment preference</span><span>{PAYMENT_METHODS.find((method) => method.id === paymentMethod)?.name}</span></div>
            <ErrorBox message={error} />
            <button type="button" disabled={busy || workspaceName.trim().length < 2 || products.length === 0} onClick={async () => {
              setError(null);
              setBusy(true);
              try {
                const created = await apiClient<{ organisation: { id: string } }>('/api/v1/onboarding', {
                  method: 'POST',
                  body: JSON.stringify({
                    name: workspaceName.trim(),
                    organisation_type: mapBusinessKindToFleetCoresType(authMe?.business_kind),
                    workspace_type: workspaceType,
                    zolexora_org_id: businessSession?.org?.zolexora_org_id || authMe?.zolexora_org_id || undefined,
                  }),
                });
                redirectToWorkspace(created.organisation.id);
              } catch (err) {
                if (err instanceof ApiError && err.status === 409 && err.message.includes('already has a FleetCores workspace')) {
                  try {
                    if (await recoverExistingWorkspace()) return;
                  } catch {
                    // Keep the original conflict message if membership recovery is unavailable.
                  }
                }
                setError(err instanceof Error ? err.message : 'Unable to initialize FleetCores workspace.');
              } finally {
                setBusy(false);
              }
            }} className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-ink)] disabled:cursor-not-allowed disabled:opacity-50">{busy ? <><Loader2 className="h-4 w-4 animate-spin" />Creating workspace…</> : <><WalletCards className="h-4 w-4" />Create workspace</>}</button>
          </aside>
          </div>
        </div>
      </section>
      </div>
    </main>
  );
}
