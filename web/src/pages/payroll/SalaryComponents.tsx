import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { BASIC_KEY, payrollApi, splitGross, type SalaryComponentSettings } from '../../api/payroll';
import { ErrorState, FormError, ICON, Loading, toast } from '../../components/ui';
import { money } from '../../lib/format';

type ADraft = { key: string; name: string; percent: string };
type ItemDraft = { name: string; amount: string };

const EXAMPLE_GROSS = 100_000;

/**
 * What a salary is made of. Section A: the parts of the gross, each a share of
 * it; HR types only the gross and it is split by these. Sections B and C: the
 * earnings and deductions HR picks from on a payslip, with the usual amount.
 */
export function SalaryComponentsCard() {
  const q = useQuery({ queryKey: ['payroll', 'components'], queryFn: payrollApi.components });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={q.error.message} onRetry={() => q.refetch()} />;
  return <Editor value={q.data!} />;
}

function Editor({ value }: { value: SalaryComponentSettings }) {
  const qc = useQueryClient();
  const [a, setA] = useState<ADraft[]>([]);
  const [adds, setAdds] = useState<ItemDraft[]>([]);
  const [deds, setDeds] = useState<ItemDraft[]>([]);

  useEffect(() => {
    setA(value.sectionA.map((c) => ({ key: c.key, name: c.name, percent: String(c.percent) })));
    setAdds(value.additions.map((i) => ({ name: i.name, amount: i.amount === null ? '' : String(i.amount) })));
    setDeds(value.deductions.map((i) => ({ name: i.name, amount: i.amount === null ? '' : String(i.amount) })));
  }, [value]);

  const total = Math.round(a.reduce((n, c) => n + Number(c.percent || 0), 0) * 100) / 100;
  const off = Math.abs(total - 100) > 0.011;
  const built: SalaryComponentSettings = {
    sectionA: a.filter((c) => c.name.trim()).map((c) => ({ key: c.key, name: c.name.trim(), percent: Number(c.percent || 0) })),
    additions: adds.filter((i) => i.name.trim()).map((i) => ({ name: i.name.trim(), amount: i.amount ? Number(i.amount) : null })),
    deductions: deds.filter((i) => i.name.trim()).map((i) => ({ name: i.name.trim(), amount: i.amount ? Number(i.amount) : null })),
  };
  const example = off ? [] : splitGross(EXAMPLE_GROSS, built.sectionA);

  const save = useMutation({
    mutationFn: () => payrollApi.saveComponents(built),
    onSuccess: () => {
      toast('Salary components saved');
      void qc.invalidateQueries({ queryKey: ['payroll', 'components'] });
    },
  });

  /** Put the remaining percentage on Basic, so the list adds up to 100. */
  const balance = () => {
    const others = a.filter((c) => c.key !== BASIC_KEY).reduce((n, c) => n + Number(c.percent || 0), 0);
    setA((xs) => xs.map((c) => (c.key === BASIC_KEY ? { ...c, percent: String(Math.round((100 - others) * 100) / 100) } : c)));
  };
  const move = (i: number, d: -1 | 1) =>
    setA((xs) => {
      const j = i + d;
      if (j < 0 || j >= xs.length) return xs;
      const c = [...xs];
      [c[i], c[j]] = [c[j], c[i]];
      return c;
    });

  return (
    <div className="card mb-4">
      <div className="card-head">
        <div>
          <p className="card-title">Salary components</p>
          <p className="text-xs text-ink-3">HR types only the gross; it is split into these parts. Saved salaries keep their amounts; this applies to new salaries and increments</p>
        </div>
        <button className="btn-primary btn-sm" disabled={off || save.isPending} onClick={() => save.mutate()}>
          Save components
        </button>
      </div>

      <div className="grid gap-6 border-t border-line px-5 py-4 lg:grid-cols-[1.4fr_1fr_1fr]">
        {/* A */}
        <div>
          <p className="mb-2 text-sm font-medium">
            A <span className="font-normal text-ink-2">· Parts of the gross</span>
          </p>
          <div className="space-y-2">
            {a.map((c, i) => (
              <div key={i} className="flex items-center gap-2">
                <div className="flex flex-col">
                  <button type="button" className="text-ink-3 hover:text-ink disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">
                    <ArrowUp size={14} strokeWidth={1.5} />
                  </button>
                  <button type="button" className="text-ink-3 hover:text-ink disabled:opacity-30" disabled={i === a.length - 1} onClick={() => move(i, 1)} aria-label="Move down">
                    <ArrowDown size={14} strokeWidth={1.5} />
                  </button>
                </div>
                <input
                  className="input h-8 flex-1"
                  value={c.name}
                  disabled={c.key === BASIC_KEY}
                  placeholder="e.g. Petrol"
                  onChange={(e) => setA((xs) => xs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                />
                <div className="relative w-24">
                  <input
                    className="input num h-8 pr-6 text-right"
                    inputMode="decimal"
                    value={c.percent}
                    onChange={(e) => setA((xs) => xs.map((x, j) => (j === i ? { ...x, percent: e.target.value.replace(/[^\d.]/g, '') } : x)))}
                  />
                  <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-ink-3">%</span>
                </div>
                {c.key === BASIC_KEY ? (
                  <span className="num w-6 text-center text-[11px] text-ink-3" title="Basic stays: Provident Fund is worked out from it">
                    PF
                  </span>
                ) : (
                  <button type="button" className="icon-btn h-6 w-6" aria-label={`Remove ${c.name}`} onClick={() => setA((xs) => xs.filter((_, j) => j !== i))}>
                    <X size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="mt-2 flex items-center justify-between">
            <button type="button" className="btn-ghost btn-sm" onClick={() => setA((xs) => [...xs, { key: '', name: '', percent: '0' }])}>
              <Plus {...ICON} /> Add a part
            </button>
            <span className={`num text-sm ${off ? 'text-bad' : 'text-ink-2'}`}>
              Total {total}%
              {off && (
                <button type="button" className="ml-2 text-xs text-brand hover:underline" onClick={balance}>
                  Balance on Basic
                </button>
              )}
            </span>
          </div>
          {!off && (
            <p className="mt-3 text-xs text-ink-3">
              Example, gross {money(EXAMPLE_GROSS)}: {example.map((p) => `${p.name} ${money(p.amount)}`).join(' · ')}
            </p>
          )}
        </div>

        <ItemList title="B" subtitle="Earnings to pick from" items={adds} set={setAdds} placeholder="e.g. Overtime" />
        <ItemList title="C" subtitle="Deductions to pick from" items={deds} set={setDeds} placeholder="e.g. Late fine" />
      </div>
      <div className="border-t border-line px-5 py-3">
        <FormError message={save.error?.message} />
        <p className="text-xs text-ink-3">
          Provident fund, EOBI, withholding tax, loan installments and sales incentives are worked out automatically and are not in these lists. The usual amount is
          filled in when the item is picked on a payslip, and can be changed there.
        </p>
      </div>
    </div>
  );
}

function ItemList({
  title,
  subtitle,
  items,
  set,
  placeholder,
}: {
  title: string;
  subtitle: string;
  items: ItemDraft[];
  set: (fn: (xs: ItemDraft[]) => ItemDraft[]) => void;
  placeholder: string;
}) {
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between gap-2 pr-8">
        <p className="text-sm font-medium">
          {title} <span className="font-normal text-ink-2">· {subtitle}</span>
        </p>
        <span className="text-xs text-ink-3">Usual, PKR</span>
      </div>
      <div className="space-y-2">
        {items.map((it, i) => (
          <div key={i} className="flex items-center gap-2">
            <input className="input h-8 flex-1" value={it.name} placeholder={placeholder} onChange={(e) => set((xs) => xs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
            <input
              className="input num h-8 w-24 text-right"
              inputMode="numeric"
              placeholder="—"
              aria-label={`Usual amount for ${it.name || 'this item'}`}
              title="Usual amount, filled in when picked (optional)"
              value={it.amount}
              onChange={(e) => set((xs) => xs.map((x, j) => (j === i ? { ...x, amount: e.target.value.replace(/[^\d]/g, '') } : x)))}
            />
            <button type="button" className="icon-btn h-6 w-6" aria-label={`Remove ${it.name}`} onClick={() => set((xs) => xs.filter((_, j) => j !== i))}>
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
      <button type="button" className="btn-ghost btn-sm mt-2" onClick={() => set((xs) => [...xs, { name: '', amount: '' }])}>
        <Plus {...ICON} /> Add
      </button>
    </div>
  );
}
