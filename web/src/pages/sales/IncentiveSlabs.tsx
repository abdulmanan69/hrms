import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { salesApi, type IncentivePlan, type Plan, type SaleRole, type Structure } from '../../api/sales';
import { Card, CardHead, ErrorState, FormError, ICON, Loading, PageHeader, Segmented, SipId, Tabs, toast } from '../../components/ui';
import { money } from '../../lib/format';
import { PersonPicker } from '../payroll/shared';

/** Same rules as server/src/services/incentives.ts */
function incentive(sales: number, plan: Plan): number {
  const slabs = [...plan.slabs].filter((s) => s.from >= 1).sort((a, b) => a.from - b.from);
  const idx = slabs.reduce((i, s, k) => (sales >= s.from ? k : i), -1);
  if (idx < 0) return 0;
  if (plan.mode === 'daily') return slabs[idx].rate;
  if (plan.mode === 'reached') return sales * slabs[idx].rate;
  let total = 0;
  for (let k = 0; k <= idx; k++) {
    const upper = slabs[k + 1] ? slabs[k + 1].from - 1 : sales;
    total += Math.max(0, Math.min(sales, upper) - slabs[k].from + 1) * slabs[k].rate;
  }
  return total;
}

const ROLE_TEXT: Record<SaleRole, { title: string; people: string; meta: string }> = {
  closer: { title: 'Closers', people: 'closers', meta: 'Paid per sale the person closed' },
  fronter: { title: 'Fronters', people: 'fronters', meta: 'Paid per transfer that became a sale' },
};

const newStructure = (role: SaleRole): Structure => ({
  id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
  name: '',
  role,
  mode: 'reached',
  slabs: [],
  sipIds: [],
});

/** What is sent to the server: the names are only for showing. */
const toSave = (p: IncentivePlan): IncentivePlan => {
  // "not set" is always sent the same way, so an untouched plan never looks changed
  const tidy = <T extends Plan>(x: T): T => ({ ...x, cancelPaidDays: x.cancelPaidDays ?? null });
  return { closer: tidy(p.closer), fronter: tidy(p.fronter), structures: (p.structures ?? []).map(tidy), includeInPayroll: p.includeInPayroll };
};

export function IncentiveSlabs() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['sales', 'plan'], queryFn: salesApi.plan });
  const [plan, setPlan] = useState<IncentivePlan | null>(null);
  const [role, setRole] = useState<SaleRole>('closer');
  // names of people picked on this page, beside the ones the server gave
  const [picked, setPicked] = useState<Record<string, string>>({});
  useEffect(() => {
    if (q.data) setPlan(structuredClone({ ...q.data, structures: q.data.structures ?? [] }));
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => salesApi.savePlan(toSave(plan!)),
    onSuccess: (p) => {
      qc.setQueryData(['sales', 'plan'], p);
      void qc.invalidateQueries({ queryKey: ['sales'] });
      toast('Incentive slabs saved');
    },
  });

  if (q.isLoading || (!plan && !q.error)) return <Loading />;
  if (q.error) return <ErrorState message={q.error.message} onRetry={() => q.refetch()} />;
  const p = plan!;
  const structures = p.structures ?? [];
  const names = { ...(q.data?.names ?? {}), ...picked };
  const setStructure = (id: string, next: Structure) => setPlan({ ...p, structures: structures.map((s) => (s.id === id ? next : s)) });
  const dirty = JSON.stringify(toSave(p)) !== JSON.stringify(toSave({ ...q.data!, structures: q.data!.structures ?? [] }));
  const dupes = [p.closer, p.fronter, ...structures].some((x) => new Set(x.slabs.map((s) => s.from)).size !== x.slabs.length);
  const unnamed = structures.some((s) => !s.name.trim());
  const mine = structures.filter((s) => s.role === role);
  // a person is on one structure per role: who is taken, and by which
  const takenBy = new Map<string, string>();
  for (const s of mine) for (const id of s.sipIds) takenBy.set(id, s.id);

  return (
    <div>
      <PageHeader
        back={{ to: '/sales', label: 'Sales' }}
        title="Incentive slabs"
        subtitle="What each confirmed sale earns in a month. Payroll uses these rates when it computes a draft run"
        actions={
          <button className="btn-primary" disabled={!dirty || dupes || unnamed || save.isPending} onClick={() => save.mutate()}>
            Save slabs
          </button>
        }
      />
      <Tabs
        tabs={(['closer', 'fronter'] as const).map((r) => ({ value: r, label: ROLE_TEXT[r].title, count: structures.filter((s) => s.role === r).length + 1 }))}
        value={role}
        onChange={setRole}
      />
      <div className="grid gap-4 xl:grid-cols-2">
        <PlanCard
          key={role}
          title="Standard slabs"
          meta={mine.length ? `For every ${role} who is on no structure of their own. ${ROLE_TEXT[role].meta}` : `For all ${ROLE_TEXT[role].people}. ${ROLE_TEXT[role].meta}`}
          people={ROLE_TEXT[role].people}
          plan={p[role]}
          onChange={(next) => setPlan({ ...p, [role]: next })}
        />
        {mine.map((s) => (
          <PlanCard
            key={s.id}
            title={
              <input
                className="input h-8 w-56"
                placeholder="Name of the structure"
                aria-label="Name of the structure"
                maxLength={60}
                value={s.name}
                onChange={(e) => setStructure(s.id, { ...s, name: e.target.value })}
              />
            }
            meta={s.sipIds.length ? `${s.sipIds.length} ${s.sipIds.length === 1 ? 'person is' : 'people are'} paid by these slabs` : 'Nobody is on it yet, so it pays nobody'}
            people="its people"
            plan={s}
            onChange={(next) => setStructure(s.id, { ...s, ...next })}
            onRemove={() => setPlan({ ...p, structures: structures.filter((x) => x.id !== s.id) })}
          >
            <div className="mt-5 border-t border-line pt-4">
              <p className="mb-2 text-sm">People on this structure</p>
              <PersonPicker
                value={null}
                onChange={(person) => {
                  if (!person || s.sipIds.includes(person.sipId)) return;
                  const other = mine.find((x) => x.id === takenBy.get(person.sipId));
                  setPicked((n) => ({ ...n, [person.sipId]: person.name }));
                  // moving a person takes them off the structure they were on
                  setPlan({
                    ...p,
                    structures: structures.map((x) =>
                      x.id === s.id ? { ...x, sipIds: [...x.sipIds, person.sipId] } : other && x.id === other.id ? { ...x, sipIds: x.sipIds.filter((id) => id !== person.sipId) } : x,
                    ),
                  });
                  if (other) toast(`${person.name} moved here from ${other.name.trim() || 'another structure'}`);
                }}
              />
              {s.sipIds.length > 0 && (
                <ul className="mt-3 flex flex-wrap gap-2">
                  {s.sipIds.map((id) => (
                    <li key={id} className="flex items-center gap-1.5 rounded-lg border border-line py-1 pl-2.5 pr-1.5 text-sm">
                      <span className="truncate">{names[id] ?? ''}</span>
                      <SipId id={id} />
                      <button className="text-ink-3 hover:text-ink" aria-label={`Take ${names[id] ?? id} off this structure`} onClick={() => setStructure(s.id, { ...s, sipIds: s.sipIds.filter((x) => x !== id) })}>
                        <X size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </PlanCard>
        ))}
      </div>
      <button
        className="btn-secondary mt-4"
        disabled={structures.length >= 40}
        onClick={() => setPlan({ ...p, structures: [...structures, newStructure(role)] })}
      >
        <Plus {...ICON} className="text-ink-3" /> New {role} structure
      </button>
      <p className="mt-2 text-xs text-ink-3">A structure is your own set of slabs for the people you put on it. Everyone else stays on the standard slabs</p>
      <Card className="mt-4 p-5">
        <label className="flex items-start gap-3">
          <input type="checkbox" className="mt-0.5" checked={p.includeInPayroll} onChange={(e) => setPlan({ ...p, includeInPayroll: e.target.checked })} />
          <span>
            <span className="block text-sm">Add the incentive to payslips</span>
            <span className="mt-0.5 block text-xs text-ink-3">
              Paid in section B as Sales incentive and Fronter incentive, and counted for withholding tax. Approved runs keep the amounts they were approved with
            </span>
          </span>
        </label>
      </Card>
      {dupes && <FormError message="Two slabs start at the same number of sales" />}
      {unnamed && <FormError message="Every structure needs a name" />}
      <FormError message={save.error?.message} />
    </div>
  );
}

function PlanCard({
  title,
  meta,
  people,
  plan,
  onChange,
  onRemove,
  children,
}: {
  title: ReactNode;
  meta: string;
  /** who earns nothing when there are no slabs, in words */
  people: string;
  plan: Plan;
  onChange: (p: Plan) => void;
  onRemove?: () => void;
  children?: ReactNode;
}) {
  const [tryN, setTryN] = useState('12');
  const slabs = plan.slabs;
  const setSlab = (i: number, key: 'from' | 'rate', v: string) => {
    const n = Number(v.replace(/[^\d]/g, '') || 0);
    onChange({ ...plan, slabs: slabs.map((s, k) => (k === i ? { ...s, [key]: n } : s)) });
  };
  const add = () => {
    const last = slabs[slabs.length - 1];
    onChange({ ...plan, slabs: [...slabs, last ? { from: last.from + (plan.mode === 'daily' ? 1 : 10), rate: last.rate } : { from: 1, rate: 0 }] });
  };
  const sorted = [...slabs].sort((a, b) => a.from - b.from);
  const n = Number(tryN) || 0;
  const daily = plan.mode === 'daily';

  return (
    <Card>
      <CardHead
        title={title}
        meta={meta}
        actions={
          <div className="flex items-center gap-1">
          <Segmented
            options={[
              { value: 'reached', label: 'Slab reached' },
              { value: 'stepped', label: 'Per slab' },
              { value: 'daily', label: 'Per day' },
            ]}
            value={plan.mode}
            onChange={(mode) => onChange({ ...plan, mode })}
          />
          {onRemove && (
            <button className="btn-ghost btn-sm" aria-label="Remove this structure" title="Remove this structure" onClick={onRemove}>
              <X {...ICON} />
            </button>
          )}
          </div>
        }
      />
      <div className="px-5 pb-5">
        <p className="mb-4 text-xs text-ink-3">
          {plan.mode === 'daily'
            ? 'Each day is paid one amount, by the number of sales made that day. The amounts of all days are added for the month. A day below the first slab earns nothing.'
            : plan.mode === 'reached'
              ? 'Every sale in the month is paid at the rate of the highest slab reached. Sales below the first slab earn nothing.'
              : 'Each sale is paid at the rate of the slab it falls in. Sales below the first slab earn nothing.'}
        </p>
        {slabs.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-sm text-ink-3">No slabs, so {people} earn no incentive</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-ink-3">
                <th className="pb-2 font-normal">{daily ? 'Sales in a day' : 'From sales'}</th>
                <th className="pb-2 font-normal">Up to</th>
                <th className="pb-2 font-normal">{daily ? 'PKR for the day' : 'PKR per sale'}</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {slabs.map((s, i) => {
                const next = sorted.find((x) => x.from > s.from);
                return (
                  <tr key={i}>
                    <td className="py-1 pr-3">
                      <input className="input num w-24" inputMode="numeric" value={s.from} onChange={(e) => setSlab(i, 'from', e.target.value)} aria-label="From sales" />
                    </td>
                    <td className="py-1 pr-3 text-ink-3">{next ? <span className="num">{next.from - 1}</span> : 'and above'}</td>
                    <td className="py-1 pr-3">
                      <input className="input num w-32" inputMode="numeric" value={s.rate} onChange={(e) => setSlab(i, 'rate', e.target.value)} aria-label="PKR per sale" />
                    </td>
                    <td className="py-1 text-right">
                      <button className="btn-ghost btn-sm" aria-label="Remove slab" onClick={() => onChange({ ...plan, slabs: slabs.filter((_, k) => k !== i) })}>
                        <X {...ICON} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button className="btn-secondary btn-sm" onClick={add} disabled={slabs.length >= 20}>
            <Plus {...ICON} className="text-ink-3" /> Add slab
          </button>
          {slabs.length > 0 && (
            <p className="ml-auto flex items-center gap-2 text-sm text-ink-2">
              <input className="input num h-8 w-16" inputMode="numeric" value={tryN} onChange={(e) => setTryN(e.target.value.replace(/[^\d]/g, ''))} aria-label="Try a number of sales" />
              {daily ? 'sales in one day earn' : 'sales earn'} <span className="num font-medium text-ink">PKR {money(incentive(n, plan))}</span>
            </p>
          )}
        </div>
        <div className="mt-5 border-t border-line pt-4">
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={plan.cancelPaidDays != null}
              onChange={(e) => onChange({ ...plan, cancelPaidDays: e.target.checked ? 7 : null })}
            />
            <span>
              <span className="block text-sm">Pay cancelled sales</span>
              <span className="mt-0.5 block text-xs text-ink-3">
                A sale the customer cancels after the days below still counts and is paid like any other sale. One cancelled sooner earns nothing, and what it earned in an earlier month
                is taken back. Not ticked: a cancelled sale earns nothing
              </span>
            </span>
          </label>
          {plan.cancelPaidDays != null && (
            <p className="mt-3 flex flex-wrap items-center gap-2 pl-7 text-sm text-ink-2">
              Paid when cancelled more than
              <input
                className="input num h-8 w-20"
                inputMode="numeric"
                value={plan.cancelPaidDays}
                onChange={(e) => onChange({ ...plan, cancelPaidDays: Math.min(3650, Number(e.target.value.replace(/[^\d]/g, '') || 0)) })}
                aria-label="Days after the sale"
              />
              {plan.cancelPaidDays === 1 ? 'day' : 'days'} after the sale date
            </p>
          )}
        </div>
        {children}
      </div>
    </Card>
  );
}
