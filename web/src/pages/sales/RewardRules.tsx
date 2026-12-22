import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Plus, X } from 'lucide-react';
import { salesApi, type DiscountTier, type RewardRule, type RewardSettings, type RewardTier } from '../../api/sales';
import { Card, CardHead, ErrorState, Field, FormError, ICON, Loading, PageHeader, Segmented, SipId, toast } from '../../components/ui';
import { PersonPicker } from '../payroll/shared';

const newRule = (): RewardRule => ({
  id: `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
  name: '',
  enabled: true,
  client: '',
  role: 'all',
  sipIds: [],
  daysLimit: null,
  rewardPct: 0,
  grossTiers: [],
  discountTiers: [],
  discountOn: 'last',
  dpPctTiers: [],
  dpTargetTiers: [],
  deductCancelled: true,
});

/** A number field that may be empty. */
function Num({ value, onChange, className = 'w-28', label }: { value: number | null; onChange: (v: number | null) => void; className?: string; label: string }) {
  const [text, setText] = useState(value?.toString() ?? '');
  useEffect(() => {
    if ((text.trim() === '' ? null : Number(text)) !== value) setText(value?.toString() ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      className={`input num ${className}`}
      inputMode="decimal"
      aria-label={label}
      value={text}
      onChange={(e) => {
        const t = e.target.value.replace(/[^\d.]/g, '');
        setText(t);
        onChange(t.trim() === '' || Number.isNaN(Number(t)) ? null : Number(t));
      }}
    />
  );
}

/** The Perks page: what sales earn on top of the incentive slabs. */
export function Perks() {
  return (
    <div>
      <PageHeader eyebrow="Sales" title="Perks" subtitle="What sales earn on top of the incentive slabs: by client, by role, for named people or for everyone" />
      <RewardRules />
    </div>
  );
}

/** Perks on top of the normal incentive: who and which client a rule is for, and what it pays. */
function RewardRules() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['sales', 'rewards'], queryFn: salesApi.rewards });
  const clients = useQuery({ queryKey: ['sales', 'clients'], queryFn: salesApi.clients });
  const [state, setState] = useState<RewardSettings | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    if (q.data) setState(structuredClone(q.data));
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => salesApi.saveRewards(state!),
    onSuccess: (r) => {
      qc.setQueryData(['sales', 'rewards'], r);
      toast('Perks saved');
    },
  });

  if (q.isLoading || (!state && !q.error)) return <Loading />;
  if (q.error) return <ErrorState message={q.error.message} onRetry={() => q.refetch()} />;
  const rules = state!.rules;
  const setRule = (id: string, next: RewardRule) => setState({ rules: rules.map((r) => (r.id === id ? next : r)) });
  const dirty = JSON.stringify(state) !== JSON.stringify(q.data);
  const unnamed = rules.some((r) => !r.name.trim());

  return (
    <Card>
      <CardHead
        title="Perk rules"
        meta="Paid on top of the incentive slabs. A rule can be for one client or all, one role or both, and named people or everyone"
        actions={
          <button className="btn-primary btn-sm" disabled={!dirty || unnamed || save.isPending} onClick={() => save.mutate()}>
            Save rules
          </button>
        }
      />
      <div className="space-y-3 px-5 pb-5">
        <p className="text-xs text-ink-3">
          Each sale follows one rule: a rule for named people comes before a rule for everyone, and a rule for one client before a rule for all clients. A sale no rule covers
          earns the normal incentive only, also when it is cancelled. Payroll uses the rules when a draft run is computed
        </p>
        {rules.length === 0 && <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-sm text-ink-3">No perks yet, so sales earn the normal incentive only</p>}
        {rules.map((r) => (
          <div key={r.id} className="rounded-lg border border-line">
            <div className="flex items-center gap-3 px-4 py-3">
              <button className="btn-ghost btn-sm" aria-label={open === r.id ? 'Close rule' : 'Open rule'} onClick={() => setOpen(open === r.id ? null : r.id)}>
                {open === r.id ? <ChevronDown {...ICON} /> : <ChevronRight {...ICON} />}
              </button>
              <div className="min-w-0 flex-1">
                <p className={`truncate text-sm ${r.enabled ? '' : 'text-ink-3 line-through'}`}>{r.name.trim() || 'New perk'}</p>
                <p className="truncate text-xs text-ink-3">
                  {r.client.trim() || 'All clients'}, {r.role === 'all' ? 'closers and fronters' : `${r.role}s`}, {r.sipIds.length ? `${r.sipIds.length} named` : 'everyone'}
                </p>
              </div>
              <label className="flex items-center gap-2 text-xs text-ink-2">
                <input type="checkbox" checked={r.enabled} onChange={(e) => setRule(r.id, { ...r, enabled: e.target.checked })} />
                In use
              </label>
              <button className="btn-ghost btn-sm" aria-label="Remove rule" onClick={() => setState({ rules: rules.filter((x) => x.id !== r.id) })}>
                <X {...ICON} />
              </button>
            </div>
            {open === r.id && <RuleForm rule={r} clients={clients.data?.data ?? []} onChange={(next) => setRule(r.id, next)} />}
          </div>
        ))}
        <button
          className="btn-secondary btn-sm"
          disabled={rules.length >= 200}
          onClick={() => {
            const r = newRule();
            setState({ rules: [...rules, r] });
            setOpen(r.id);
          }}
        >
          <Plus {...ICON} className="text-ink-3" /> Add perk
        </button>
        {unnamed && <FormError message="Every rule needs a name" />}
        <FormError message={save.error?.message} />
      </div>
    </Card>
  );
}

function RuleForm({ rule: r, clients, onChange }: { rule: RewardRule; clients: string[]; onChange: (r: RewardRule) => void }) {
  const set = <K extends keyof RewardRule>(key: K, value: RewardRule[K]) => onChange({ ...r, [key]: value });
  return (
    <div className="space-y-5 border-t border-line px-4 py-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Rule name" required>
          <input className="input" value={r.name} maxLength={80} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label="Client" hint={clients.length ? 'The clients the CRM sent' : 'The CRM has sent no clients yet, so type the name as the sales carry it. Empty = every client'}>
          {clients.length ? (
            <select className="input" value={r.client} onChange={(e) => set('client', e.target.value)}>
              <option value="">All clients</option>
              {/* a client the rule was saved with stays choosable after the CRM drops it */}
              {r.client && !clients.some((c) => c.toLowerCase() === r.client.trim().toLowerCase()) && <option value={r.client}>{r.client} (not in the CRM list)</option>}
              {clients.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          ) : (
            <input className="input" value={r.client} maxLength={120} onChange={(e) => set('client', e.target.value)} />
          )}
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="For">
          <Segmented
            options={[
              { value: 'all', label: 'Closers and fronters' },
              { value: 'closer', label: 'Closers' },
              { value: 'fronter', label: 'Fronters' },
            ]}
            value={r.role}
            onChange={(v) => set('role', v)}
          />
        </Field>
        <Field label="People" hint={r.sipIds.length ? 'Only these people' : 'Everyone. Pick people to make it a rule for them only'}>
          <PersonPicker value={null} onChange={(p) => p && !r.sipIds.includes(p.sipId) && set('sipIds', [...r.sipIds, p.sipId])} />
          {r.sipIds.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {r.sipIds.map((id) => (
                <span key={id} className="flex items-center gap-1">
                  <SipId id={id} />
                  <button className="text-ink-3 hover:text-ink" aria-label={`Remove ${id}`} onClick={() => set('sipIds', r.sipIds.filter((x) => x !== id))}>
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </Field>
      </div>

      <div>
        <p className="mb-3 text-xs font-medium text-ink-3">This month's sales</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Reward, % of the incentive" hint="Paid on top, on the incentive these sales earned. 0 = none">
            <Num label="Reward percent" value={r.rewardPct} onChange={(v) => set('rewardPct', v ?? 0)} />
          </Field>
          <Field label="Cancelled within, days" hint="A sale cancelled within this many days earns nothing. Empty = whenever it is cancelled">
            <Num label="Days limit" value={r.daysLimit} onChange={(v) => set('daysLimit', v === null ? null : Math.round(v))} />
          </Field>
        </div>
        <Tiers
          className="mt-4"
          title="Gross sales reward"
          hint="By the number of sales made in the month, cancelled ones included. The highest step reached pays"
          first="From sales"
          rows={r.grossTiers}
          onChange={(t) => set('grossTiers', t)}
        />
      </div>

      <div>
        <p className="mb-3 text-xs font-medium text-ink-3">Discount</p>
        <DiscountTiers rows={r.discountTiers} onChange={(t) => set('discountTiers', t)} />
        <div className="mt-3">
          <Segmented
            options={[
              { value: 'last', label: "Paid on last month's sales" },
              { value: 'current', label: "Paid on this month's sales" },
            ]}
            value={r.discountOn}
            onChange={(v) => set('discountOn', v)}
          />
        </div>
      </div>

      <div>
        <p className="mb-3 text-xs font-medium text-ink-3">Last month and earlier</p>
        <Tiers
          title="Down payment % reward"
          hint="Per sale, by its down payment as a % of the sale value. Paid in the month the first monthly payment is received"
          first="From DP %"
          rows={r.dpPctTiers}
          onChange={(t) => set('dpPctTiers', t)}
        />
        <Tiers
          className="mt-4"
          title="Down payment target reward"
          hint="By the total down payment of last month's sales. The highest step reached pays"
          first="From total DP"
          rows={r.dpTargetTiers}
          onChange={(t) => set('dpTargetTiers', t)}
        />
        <label className="mt-4 flex items-start gap-3">
          <input type="checkbox" className="mt-0.5" checked={r.deductCancelled} onChange={(e) => set('deductCancelled', e.target.checked)} />
          <span>
            <span className="block text-sm">Take back the incentive of cancelled sales</span>
            <span className="mt-0.5 block text-xs text-ink-3">
              A sale of an earlier month cancelled within the days limit: the incentive it earned is deducted on the payslip of the month it is cancelled in
            </span>
          </span>
        </label>
      </div>
    </div>
  );
}

function Tiers({ title, hint, first, rows, onChange, className = '' }: { title: string; hint: string; first: string; rows: RewardTier[]; onChange: (t: RewardTier[]) => void; className?: string }) {
  return (
    <div className={className}>
      <p className="text-sm">{title}</p>
      <p className="mb-2 text-xs text-ink-3">{hint}</p>
      {rows.map((t, i) => (
        <div key={i} className="mb-2 flex items-center gap-2 text-sm text-ink-2">
          <span className="w-24 text-xs text-ink-3">{first}</span>
          <Num label={first} value={t.from} onChange={(v) => onChange(rows.map((x, k) => (k === i ? { ...x, from: v ?? 0 } : x)))} />
          <span className="text-xs text-ink-3">pays PKR</span>
          <Num label="Amount" value={t.amount} onChange={(v) => onChange(rows.map((x, k) => (k === i ? { ...x, amount: Math.round(v ?? 0) } : x)))} />
          <button className="btn-ghost btn-sm" aria-label="Remove step" onClick={() => onChange(rows.filter((_, k) => k !== i))}>
            <X {...ICON} />
          </button>
        </div>
      ))}
      <button className="btn-secondary btn-sm" disabled={rows.length >= 20} onClick={() => onChange([...rows, { from: (rows[rows.length - 1]?.from ?? 0) + 1, amount: 0 }])}>
        <Plus {...ICON} className="text-ink-3" /> Add step
      </button>
    </div>
  );
}

function DiscountTiers({ rows, onChange }: { rows: DiscountTier[]; onChange: (t: DiscountTier[]) => void }) {
  return (
    <div>
      <p className="text-sm">Discount reward</p>
      <p className="mb-2 text-xs text-ink-3">
        Per sale, by the discount given: the less discount, the more reward. A discount above the last step earns nothing, and so does a sale whose discount is not known
      </p>
      {rows.map((t, i) => (
        <div key={i} className="mb-2 flex items-center gap-2 text-sm text-ink-2">
          <span className="w-24 text-xs text-ink-3">Discount up to</span>
          <Num label="Discount up to" value={t.upTo} onChange={(v) => onChange(rows.map((x, k) => (k === i ? { ...x, upTo: v ?? 0 } : x)))} />
          <span className="text-xs text-ink-3">pays PKR</span>
          <Num label="Amount" value={t.amount} onChange={(v) => onChange(rows.map((x, k) => (k === i ? { ...x, amount: Math.round(v ?? 0) } : x)))} />
          <button className="btn-ghost btn-sm" aria-label="Remove step" onClick={() => onChange(rows.filter((_, k) => k !== i))}>
            <X {...ICON} />
          </button>
        </div>
      ))}
      <button className="btn-secondary btn-sm" disabled={rows.length >= 20} onClick={() => onChange([...rows, { upTo: rows.length ? rows[rows.length - 1].upTo + 5 : 0, amount: 0 }])}>
        <Plus {...ICON} className="text-ink-3" /> Add step
      </button>
    </div>
  );
}
