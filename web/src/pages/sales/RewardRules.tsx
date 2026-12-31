import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Plus, X } from 'lucide-react';
import { currentMonth, salesApi, type AwardType, type DiscountTier, type ManagementPerk, type RewardRule, type RewardSettings, type RewardTier } from '../../api/sales';
import { money } from '../../lib/format';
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
  dailyTiers: [],
  discountCountTiers: [],
  firstPaymentPct: 0,
  dpCountTiers: [],
});

const newManagement = (): ManagementPerk => ({
  id: `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
  name: '',
  enabled: true,
  sipIds: [],
  role: 'closer',
  of: 'everyone',
  fromSipIds: [],
  mode: 'reached',
  slabs: [{ from: 1, rate: 0 }],
});

const newAward = (): AwardType => ({ id: `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: '', amounts: [0], minSales: null, every: 'month' });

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
      <GiveAwards />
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
      void qc.invalidateQueries({ queryKey: ['sales', 'awards'] });
      toast('Perks saved');
    },
  });

  if (q.isLoading || (!state && !q.error)) return <Loading />;
  if (q.error) return <ErrorState message={q.error.message} onRetry={() => q.refetch()} />;
  const rules = state!.rules;
  const awards = state!.awards ?? [];
  const setRule = (id: string, next: RewardRule) => setState({ ...state!, rules: rules.map((r) => (r.id === id ? next : r)) });
  const setAward = (id: string, next: AwardType) => setState({ ...state!, awards: awards.map((a) => (a.id === id ? next : a)) });
  const management = state!.management ?? [];
  const setManagement = (id: string, next: ManagementPerk) => setState({ ...state!, management: management.map((m) => (m.id === id ? next : m)) });
  const dirty = JSON.stringify(state) !== JSON.stringify(q.data);
  const unnamed = rules.some((r) => !r.name.trim()) || awards.some((a) => !a.name.trim()) || management.some((m) => !m.name.trim());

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
              <button className="btn-ghost btn-sm" aria-label="Remove rule" onClick={() => setState({ ...state!, rules: rules.filter((x) => x.id !== r.id) })}>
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
            setState({ ...state!, rules: [...rules, r] });
            setOpen(r.id);
          }}
        >
          <Plus {...ICON} className="text-ink-3" /> Add perk
        </button>

        <div className="border-t border-line pt-4">
          <p className="text-sm">Awards given by hand</p>
          <p className="mb-3 text-xs text-ink-3">
            A prize for named winners, like the best calls of the week or the top QA of the month. Set what each place wins here, then give it to people below. With a bench, a winner is paid only
            when their counted sales of the month reach it
          </p>
          {awards.map((a) => (
            <div key={a.id} className="mb-3 rounded-lg border border-line p-4">
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Award">
                  <input className="input w-56" placeholder="Top QA" value={a.name} maxLength={80} onChange={(e) => setAward(a.id, { ...a, name: e.target.value })} />
                </Field>
                <Field label="Given">
                  <Segmented options={[{ value: 'week', label: 'Every week' }, { value: 'month', label: 'Every month' }]} value={a.every} onChange={(v) => setAward(a.id, { ...a, every: v })} />
                </Field>
                <Field label="Bench, sales" hint="Empty = none">
                  <Num label="Bench" className="w-24" value={a.minSales} onChange={(v) => setAward(a.id, { ...a, minSales: v === null || v < 1 ? null : Math.round(v) })} />
                </Field>
                <button className="btn-ghost btn-sm ml-auto" aria-label="Remove award" onClick={() => setState({ ...state!, awards: awards.filter((x) => x.id !== a.id) })}>
                  <X {...ICON} />
                </button>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                {a.amounts.map((amt, i) => (
                  <span key={i} className="flex items-center gap-1.5 text-xs text-ink-3">
                    Place {i + 1}, PKR
                    <Num label={`Place ${i + 1} amount`} value={amt} onChange={(v) => setAward(a.id, { ...a, amounts: a.amounts.map((x, k) => (k === i ? Math.round(v ?? 0) : x)) })} />
                    {a.amounts.length > 1 && i === a.amounts.length - 1 && (
                      <button className="text-ink-3 hover:text-ink" aria-label="Remove the last place" onClick={() => setAward(a.id, { ...a, amounts: a.amounts.slice(0, -1) })}>
                        <X size={13} />
                      </button>
                    )}
                  </span>
                ))}
                <button className="btn-secondary btn-sm" disabled={a.amounts.length >= 10} onClick={() => setAward(a.id, { ...a, amounts: [...a.amounts, a.amounts[a.amounts.length - 1] ?? 0] })}>
                  <Plus {...ICON} className="text-ink-3" /> Add place
                </button>
              </div>
            </div>
          ))}
          <button className="btn-secondary btn-sm" disabled={awards.length >= 50} onClick={() => setState({ ...state!, awards: [...awards, newAward()] })}>
            <Plus {...ICON} className="text-ink-3" /> Add award
          </button>
        </div>
        <div className="border-t border-line pt-4">
          <p className="text-sm">Management perks</p>
          <p className="mb-3 text-xs text-ink-3">
            For chosen people such as a manager or a team lead: paid on the active sales of others. A sale is active while it is not cancelled by the end of the month. It is added to the
            person's payslip when the draft run is computed
          </p>
          {management.map((m) => (
            <ManagementForm key={m.id} perk={m} onChange={(next) => setManagement(m.id, next)} onRemove={() => setState({ ...state!, management: management.filter((x) => x.id !== m.id) })} />
          ))}
          <button className="btn-secondary btn-sm" disabled={management.length >= 50} onClick={() => setState({ ...state!, management: [...management, newManagement()] })}>
            <Plus {...ICON} className="text-ink-3" /> Add management perk
          </button>
        </div>
        {unnamed && <FormError message="Every rule, award and management perk needs a name" />}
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
        <Tiers
          className="mt-4"
          title="Daily sales perk"
          hint="For each day, by the sales made that day: 5 sales in a day pay 10,000. The days of the month are added"
          first="Sales in a day"
          rows={r.dailyTiers ?? []}
          onChange={(t) => set('dailyTiers', t)}
        />
      </div>

      <div>
        <p className="mb-3 text-xs font-medium text-ink-3">Discount</p>
        <DiscountTiers rows={r.discountTiers} onChange={(t) => set('discountTiers', t)} />
        <CountTiers
          title="Discount reward by number of sales"
          hint="Paid once for the month: enough sales, each within the discount limit. When several steps are met, the one that pays most is paid"
          middle="sales or more, each with a discount up to"
          rows={(r.discountCountTiers ?? []).map((t) => ({ sales: t.sales, value: t.upTo, amount: t.amount }))}
          onChange={(t) => set('discountCountTiers', t.map((x) => ({ sales: x.sales, upTo: x.value, amount: x.amount })))}
        />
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
        <p className="mb-3 text-xs font-medium text-ink-3">Down payment</p>
        <CountTiers
          title="Down payment reward by number of sales"
          hint="A sale counts when the down payment charged on it is the amount or more: with 150, a sale charged 150 or more counts. Paid once for this month's sales; when several steps are met, the one that pays most is paid"
          middle="sales or more, each with a down payment of at least"
          rows={(r.dpCountTiers ?? []).map((t) => ({ sales: t.sales, value: t.from, amount: t.amount }))}
          onChange={(t) => set('dpCountTiers', t.map((x) => ({ sales: x.sales, from: x.value, amount: x.amount })))}
        />
        {/* the older reward by DP as a % of the sale value: shown only on a rule that still uses it */}
        {r.dpPctTiers.length > 0 && (
          <Tiers
            className="mt-4"
            title="Down payment % reward"
            hint="Per sale, by its down payment as a % of the sale value. Paid in the month the first monthly payment is received"
            first="From DP %"
            rows={r.dpPctTiers}
            onChange={(t) => set('dpPctTiers', t)}
          />
        )}
        <p className="mb-3 mt-6 text-xs font-medium text-ink-3">Last month and earlier</p>
        <Tiers
          className="mt-0"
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

function People({ ids, onChange }: { ids: string[]; onChange: (ids: string[]) => void }) {
  return (
    <>
      <PersonPicker value={null} onChange={(p) => p && !ids.includes(p.sipId) && onChange([...ids, p.sipId])} />
      {ids.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {ids.map((id) => (
            <span key={id} className="flex items-center gap-1">
              <SipId id={id} />
              <button className="text-ink-3 hover:text-ink" aria-label={`Remove ${id}`} onClick={() => onChange(ids.filter((x) => x !== id))}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
    </>
  );
}

function ManagementForm({ perk: m, onChange, onRemove }: { perk: ManagementPerk; onChange: (m: ManagementPerk) => void; onRemove: () => void }) {
  const set = <K extends keyof ManagementPerk>(key: K, value: ManagementPerk[K]) => onChange({ ...m, [key]: value });
  const what = m.role === 'closer' ? 'sales' : 'transfers';
  return (
    <div className="mb-3 rounded-lg border border-line p-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Perk name" required>
          <input className="input w-64" placeholder="Floor manager perk" value={m.name} maxLength={80} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label="Counted">
          <Segmented options={[{ value: 'closer', label: 'Sales closed' }, { value: 'fronter', label: 'Transfers sold' }]} value={m.role} onChange={(v) => set('role', v)} />
        </Field>
        <label className="mb-2 flex items-center gap-2 text-xs text-ink-2">
          <input type="checkbox" checked={m.enabled} onChange={(e) => set('enabled', e.target.checked)} />
          In use
        </label>
        <button className="btn-ghost btn-sm mb-1 ml-auto" aria-label="Remove management perk" onClick={onRemove}>
          <X {...ICON} />
        </button>
      </div>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label="Paid to" hint={m.sipIds.length ? 'Each of these people is paid' : 'Pick the people who get this perk. With nobody picked it pays nothing'}>
          <People ids={m.sipIds} onChange={(ids) => set('sipIds', ids)} />
        </Field>
        <Field
          label={`On the active ${what} of`}
          hint={m.of === 'everyone' ? 'Every active sale of the company in the month' : m.of === 'team' ? 'The people whose team lead is the person paid' : 'Only the people picked here'}
        >
          <Segmented
            options={[
              { value: 'everyone', label: 'The company' },
              { value: 'team', label: 'Their own team' },
              { value: 'people', label: 'Chosen people' },
            ]}
            value={m.of}
            onChange={(v) => set('of', v)}
          />
          {m.of === 'people' && (
            <div className="mt-2">
              <People ids={m.fromSipIds} onChange={(ids) => set('fromSipIds', ids)} />
            </div>
          )}
        </Field>
      </div>
      <div className="mt-4">
        <p className="text-sm">Amount</p>
        <p className="mb-2 text-xs text-ink-3">PKR for each active sale. One line from 1 is a fixed amount a sale; more lines make slabs</p>
        {m.slabs.map((s, i) => (
          <div key={i} className="mb-2 flex items-center gap-2 text-xs text-ink-3">
            From
            <Num label="From sales" className="w-20" value={s.from} onChange={(v) => set('slabs', m.slabs.map((x, k) => (k === i ? { ...x, from: Math.max(1, Math.round(v ?? 1)) } : x)))} />
            active {what}, PKR
            <Num label="Amount a sale" value={s.rate} onChange={(v) => set('slabs', m.slabs.map((x, k) => (k === i ? { ...x, rate: Math.round(v ?? 0) } : x)))} />
            a sale
            {m.slabs.length > 1 && (
              <button className="btn-ghost btn-sm" aria-label="Remove slab" onClick={() => set('slabs', m.slabs.filter((_, k) => k !== i))}>
                <X {...ICON} />
              </button>
            )}
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn-secondary btn-sm" disabled={m.slabs.length >= 20} onClick={() => set('slabs', [...m.slabs, { from: (m.slabs[m.slabs.length - 1]?.from ?? 0) + 10, rate: 0 }])}>
            <Plus {...ICON} className="text-ink-3" /> Add slab
          </button>
          {m.slabs.length > 1 && (
            <Segmented
              options={[
                { value: 'reached', label: 'Every sale at the slab reached' },
                { value: 'stepped', label: 'Each sale at its own slab' },
              ]}
              value={m.mode}
              onChange={(v) => set('mode', v)}
            />
          )}
        </div>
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

interface CountRow {
  sales: number;
  value: number;
  amount: number;
}

/** Steps of "N sales or more, each within a limit, pay one amount for the month". */
function CountTiers({ title, hint, middle, rows, onChange }: { title: string; hint: string; middle: string; rows: CountRow[]; onChange: (t: CountRow[]) => void }) {
  const put = (i: number, patch: Partial<CountRow>) => onChange(rows.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  return (
    <div className="mt-4">
      <p className="text-sm">{title}</p>
      <p className="mb-2 text-xs text-ink-3">{hint}</p>
      {rows.map((t, i) => (
        <div key={i} className="mb-2 flex flex-wrap items-center gap-2 text-xs text-ink-3">
          <Num label="Number of sales" className="w-20" value={t.sales} onChange={(v) => put(i, { sales: Math.max(1, Math.round(v ?? 1)) })} />
          {middle}
          <Num label="Limit" value={t.value} onChange={(v) => put(i, { value: v ?? 0 })} />
          pay PKR
          <Num label="Amount" value={t.amount} onChange={(v) => put(i, { amount: Math.round(v ?? 0) })} />
          <button className="btn-ghost btn-sm" aria-label="Remove step" onClick={() => onChange(rows.filter((_, k) => k !== i))}>
            <X {...ICON} />
          </button>
        </div>
      ))}
      <button className="btn-secondary btn-sm" disabled={rows.length >= 20} onClick={() => onChange([...rows, { sales: 5, value: 0, amount: 0 }])}>
        <Plus {...ICON} className="text-ink-3" /> Add step
      </button>
    </div>
  );
}

/** Who won which award in a month: HR picks the award, the person and the place. */
function GiveAwards() {
  const qc = useQueryClient();
  const [ym, setYm] = useState(currentMonth());
  const types = useQuery({ queryKey: ['sales', 'rewards'], queryFn: salesApi.rewards });
  const given = useQuery({ queryKey: ['sales', 'awards', ym], queryFn: () => salesApi.awards(ym) });
  const [awardId, setAwardId] = useState('');
  const [person, setPerson] = useState<{ sipId: string; name: string } | null>(null);
  const [place, setPlace] = useState(1);
  const [note, setNote] = useState('');
  const awards = types.data?.awards ?? [];
  const type = awards.find((a) => a.id === awardId) ?? null;
  const done = () => void qc.invalidateQueries({ queryKey: ['sales', 'awards'] });
  const give = useMutation({
    mutationFn: () => salesApi.giveAward({ awardId, sipId: person!.sipId, month: ym, place, note: note.trim() || null }),
    onSuccess: () => {
      toast(`${type?.name ?? 'Award'} given to ${person!.name}`);
      setPerson(null);
      setNote('');
      done();
    },
  });
  const take = useMutation({ mutationFn: (id: number) => salesApi.takeAward(id), onSuccess: done, onError: (e: Error) => toast(e.message, 'bad') });
  const closed = given.data?.closed ?? false;

  return (
    <Card className="mt-4">
      <CardHead
        title="Award winners"
        meta="Who won an award in the month: sent by the QA system, or given here by hand. It is added to that month's payslip when the draft run is computed"
        actions={<input type="month" className="input w-auto" value={ym} onChange={(e) => e.target.value && setYm(e.target.value)} aria-label="Month" />}
      />
      <div className="space-y-4 px-5 pb-5">
        {awards.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-sm text-ink-3">No awards yet. Add one under Awards given by hand above and save</p>
        ) : closed ? (
          <p className="text-sm text-ink-3">The payroll of this month is approved, so its awards no longer change</p>
        ) : (
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Award">
              <select className="input w-52" value={awardId} onChange={(e) => { setAwardId(e.target.value); setPlace(1); }}>
                <option value="">Choose an award</option>
                {awards.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Place">
              <select className="input w-44" value={place} disabled={!type} onChange={(e) => setPlace(Number(e.target.value))}>
                {(type?.amounts ?? [0]).map((amt, i) => (
                  <option key={i} value={i + 1}>
                    Place {i + 1}{type ? `, PKR ${money(amt)}` : ''}
                  </option>
                ))}
              </select>
            </Field>
            <div className="w-64">
              <Field label="Winner">
                <PersonPicker value={person} onChange={setPerson} />
              </Field>
            </div>
            <Field label={type?.every === 'week' ? 'Which week' : 'Note'} hint="Optional">
              <input className="input w-40" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
            </Field>
            <button className="btn-primary" disabled={!type || !person || give.isPending} onClick={() => give.mutate()}>
              Give award
            </button>
          </div>
        )}
        <FormError message={give.error?.message} />
        {given.isLoading ? (
          <Loading />
        ) : given.error ? (
          <ErrorState message={given.error.message} onRetry={() => given.refetch()} />
        ) : given.data!.data.length === 0 ? (
          awards.length > 0 && <p className="text-sm text-ink-3">No award given for this month yet</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th className="th">Award</th>
                  <th className="th">Winner</th>
                  <th className="th">Place</th>
                  <th className="th">Note</th>
                  <th className="th">Bench</th>
                  <th className="th text-right">PKR</th>
                  <th className="th" />
                </tr>
              </thead>
              <tbody>
                {given.data!.data.map((g) => (
                  <tr key={g.id}>
                    <td className="td">{g.award}</td>
                    <td className="td">
                      <span className="flex items-center gap-2">
                        {g.name} <SipId id={g.sipId} />
                      </span>
                    </td>
                    <td className="td num">{g.place}</td>
                    <td className="td text-ink-2">
                      {g.note ?? ''}
                      {g.source && g.source !== 'manual' && <p className="text-xs text-ink-3">Sent by {g.source}</p>}
                    </td>
                    <td className={`td text-xs ${g.paid ? 'text-ink-3' : 'text-bad'}`}>
                      {g.minSales == null ? 'None' : g.paid ? `${g.sold} of ${g.minSales} sales, reached` : `${g.sold} of ${g.minSales} sales: not paid until reached`}
                    </td>
                    <td className="td num text-right font-medium">{money(g.amount)}</td>
                    <td className="td text-right">
                      {!closed && (
                        <button className="btn-ghost btn-sm" disabled={take.isPending} onClick={() => take.mutate(g.id)}>
                          Take back
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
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
