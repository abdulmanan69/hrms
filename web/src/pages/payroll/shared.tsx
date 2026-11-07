/** Pieces shared by the payroll pages: the A + B − C ledger, pickers, salary form. */
import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { BASIC_KEY, departmentsList, payrollApi, people, splitGross, type Skipped, type Structure } from '../../api/payroll';
import { Field, FormError, Modal, SipId, toast, useDebounced } from '../../components/ui';
import { date, money, todayISO } from '../../lib/format';

/* ------------------------------------------------------------------ */
/* Ledger                                                               */
/* ------------------------------------------------------------------ */

export interface LedgerSection {
  key: 'A' | 'B' | 'C';
  label: string;
  total: number;
  lines: Array<{ name: ReactNode; amount: number; key?: string | number; action?: ReactNode }>;
  empty?: string;
}

/** The run or payslip as the salary sheet reads it: A + B − C, ruled like a ledger. */
export function Ledger({ sections, net, netLabel = 'Net, PKR', footer }: { sections: LedgerSection[]; net: number; netLabel?: string; footer?: ReactNode }) {
  const sign = { A: '', B: '+', C: '−' } as const;
  return (
    <div>
      {sections.map((s) => (
        <div key={s.key} className="border-t border-line py-3 first:border-t-0 first:pt-1">
          <div className="flex items-baseline gap-3">
            <span className="num w-4 text-xs text-ink-3">{s.key}</span>
            <span className="flex-1 text-sm">{s.label}</span>
            <span className="num text-sm">
              {sign[s.key] && <span className="mr-1 text-ink-3">{sign[s.key]}</span>}
              {money(s.total)}
            </span>
          </div>
          {s.lines.length > 0 ? (
            <ul className="mt-1.5 space-y-1 pl-7">
              {s.lines.map((l, i) => (
                <li key={l.key ?? i} className="flex items-center justify-between gap-2 text-xs text-ink-3">
                  <span className="min-w-0 flex-1 truncate">{l.name}</span>
                  <span className="num">{money(l.amount)}</span>
                  {l.action}
                </li>
              ))}
            </ul>
          ) : (
            s.empty && <p className="mt-1.5 pl-7 text-xs text-ink-3">{s.empty}</p>
          )}
        </div>
      ))}
      <div className="flex items-baseline gap-3 border-y-[3px] border-double border-ink/15 py-3">
        <span className="num w-4 text-xs text-ink-3">=</span>
        <span className="flex-1 text-sm font-medium">{netLabel}</span>
        <span className={`num text-base font-medium ${net < 0 ? 'text-bad' : 'text-brand'}`}>{money(net)}</span>
      </div>
      {footer}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Skipped employees                                                    */
/* ------------------------------------------------------------------ */

export function SkippedList({ skipped, title = 'Not included' }: { skipped: Skipped[]; title?: string }) {
  if (skipped.length === 0) return null;
  return (
    <div className="mt-4">
      <p className="mb-2 text-sm text-ink-2">
        {title} <span className="num text-xs text-ink-3">{skipped.length}</span>
      </p>
      <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-lg border border-line">
        {skipped.map((s) => (
          <li key={s.sipId + s.reason} className="flex items-center gap-2 px-3 py-2 text-sm">
            <span className="truncate">{s.name}</span>
            <SipId id={s.sipId} to={`/employees/${s.sipId}`} />
            <span className="ml-auto shrink-0 text-xs text-ink-3">{s.reason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Employee picker                                                      */
/* ------------------------------------------------------------------ */

export function PersonPicker({ value, onChange }: { value: { sipId: string; name: string } | null; onChange: (p: { sipId: string; name: string } | null) => void }) {
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const list = useQuery({ queryKey: ['payroll', 'people', debounced], queryFn: () => people(debounced), enabled: !value });
  if (value) {
    return (
      <div className="flex h-9 items-center gap-2 rounded-lg border border-line px-3">
        <span className="truncate text-sm">{value.name}</span>
        <SipId id={value.sipId} />
        <button type="button" className="ml-auto text-xs text-ink-3 transition-colors hover:text-ink" onClick={() => onChange(null)}>
          Change
        </button>
      </div>
    );
  }
  return (
    <div>
      <input className="input" placeholder="Search by name or SIP ID" value={search} onChange={(e) => setSearch(e.target.value)} autoFocus />
      <ul className="mt-1 max-h-48 divide-y divide-line overflow-y-auto rounded-lg border border-line">
        {(list.data?.data ?? [])
          .filter((p) => p.status !== 'inactive')
          .map((p) => (
            <li key={p.sipId}>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-bg"
                onClick={() => onChange({ sipId: p.sipId, name: p.name })}
              >
                <span className="truncate">{p.name}</span>
                <SipId id={p.sipId} />
                <span className="ml-auto truncate text-xs text-ink-3">{p.departmentName ?? ''}</span>
              </button>
            </li>
          ))}
        {list.data && list.data.data.length === 0 && <li className="px-3 py-2 text-sm text-ink-3">No one matches</li>}
      </ul>
    </div>
  );
}

export function DepartmentSelect({ value, onChange }: { value: number | ''; onChange: (v: number | '') => void }) {
  const q = useQuery({ queryKey: ['payroll', 'departments'], queryFn: departmentsList, staleTime: 60_000 });
  return (
    <select className="input w-auto min-w-44" value={value} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : '')} aria-label="Department">
      <option value="">All departments</option>
      {q.data?.data.map((d) => (
        <option key={d.id} value={d.id}>
          {d.name}
        </option>
      ))}
    </select>
  );
}

/** Whole-rupee input that keeps the field editable while typing. */
export function MoneyInput({ value, onChange, id }: { value: string; onChange: (v: string) => void; id?: string }) {
  return <input id={id} className="input num text-right" inputMode="numeric" value={value} onChange={(e) => onChange(e.target.value.replace(/[^\d]/g, ''))} />;
}

/* ------------------------------------------------------------------ */
/* Add salary structure / increment                                     */
/* ------------------------------------------------------------------ */

type Part = { key: string; name: string; amount: string; percent: number | null };

const NOTE_PICKS = ['New hire', 'Annual increment', 'Promotion', 'Probation confirmed', 'Correction'];

/**
 * New hire's first salary or an increment. HR types the gross; it is split by
 * the section A percentages from Payroll rules (Basic takes the rounding), and
 * any part can still be changed by hand, Basic absorbing the difference.
 * Edits never rewrite history: every save is a new row from its effective date.
 */
export function StructureModal({
  open,
  onClose,
  employee,
  current,
}: {
  open: boolean;
  onClose: () => void;
  /** fixed employee; omit to pick one */
  employee?: { sipId: string; name: string };
  current?: Structure | null;
}) {
  const qc = useQueryClient();
  const setup = useQuery({ queryKey: ['payroll', 'components'], queryFn: payrollApi.components, enabled: open });
  const [person, setPerson] = useState<{ sipId: string; name: string } | null>(employee ?? null);
  const [effectiveFrom, setEffectiveFrom] = useState(todayISO());
  const [grossText, setGrossText] = useState('');
  const [parts, setParts] = useState<Part[]>([]);
  const [custom, setCustom] = useState(false);
  const [flags, setFlags] = useState({ pfApplicable: true, eobiApplicable: true, whtApplicable: true });
  const [note, setNote] = useState('');
  const sectionA = setup.data?.sectionA ?? [];

  const standard = (gross: number): Part[] => {
    const pct = new Map(sectionA.map((c) => [c.key, c.percent]));
    return splitGross(gross, sectionA).map((p) => ({ key: p.key, name: p.name, amount: String(p.amount), percent: pct.get(p.key) ?? null }));
  };

  useEffect(() => {
    if (!open || !setup.data) return;
    setPerson(employee ?? null);
    setEffectiveFrom(todayISO());
    setNote(current ? '' : 'New hire');
    setGrossText(current ? String(current.grossSalary) : '');
    setCustom(false);
    setParts(standard(current?.grossSalary ?? 0));
    setFlags({
      pfApplicable: current?.pfApplicable ?? true,
      eobiApplicable: current?.eobiApplicable ?? true,
      whtApplicable: current?.whtApplicable ?? true,
    });
    // reset whenever the modal opens for someone
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, employee?.sipId, current?.id, setup.data]);

  const gross = Number(grossText || 0);
  const amountOf = (p: Part) => Number(p.amount || 0);
  const othersTotal = parts.filter((p) => p.key !== BASIC_KEY).reduce((n, p) => n + amountOf(p), 0);
  const basic = gross - othersTotal;

  const onGross = (v: string) => {
    setGrossText(v);
    const g = Number(v || 0);
    if (!custom) setParts(standard(g));
  };
  const onPart = (i: number, v: string) => {
    setCustom(true);
    setParts((ps) => ps.map((p, j) => (j === i ? { ...p, amount: v } : p)));
  };
  const addPart = () => {
    setCustom(true);
    setParts((ps) => [...ps, { key: '', name: '', amount: '', percent: null }]);
  };
  const resetSplit = () => {
    setCustom(false);
    setParts(standard(gross));
  };

  const finalParts = parts.map((p) => (p.key === BASIC_KEY ? { ...p, amount: String(basic) } : p)).filter((p) => p.name.trim());
  const names = finalParts.map((p) => p.name.trim().toLowerCase());
  const dupe = names.some((n, i) => names.indexOf(n) !== i);
  const problem =
    !person ? 'Pick the employee' : gross <= 0 ? 'Type the gross salary' : basic <= 0 ? 'The other parts add up to more than the gross; lower them' : dupe ? 'Two parts have the same name' : null;

  const save = useMutation({
    mutationFn: () =>
      payrollApi.addStructure({
        sipId: person!.sipId,
        effectiveFrom,
        grossSalary: gross,
        components: finalParts.map((p) => ({ key: p.key || undefined, name: p.name.trim(), amount: Number(p.amount || 0) })),
        ...flags,
        note: note.trim() || undefined,
      }),
    onSuccess: () => {
      toast(current ? 'Increment saved' : 'Salary saved');
      void qc.invalidateQueries({ queryKey: ['payroll'] });
      onClose();
    },
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={current ? 'Add increment' : 'Add salary'}
      description="Type the gross; it splits into its parts by the percentages in Payroll rules"
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={!!problem || !effectiveFrom || save.isPending} onClick={() => save.mutate()}>
            Save
          </button>
        </>
      }
    >
      {setup.isLoading ? (
        <p className="text-sm text-ink-3">Loading the salary components…</p>
      ) : (
        <div className="space-y-4">
          {!employee && (
            <Field label="Employee" required>
              <PersonPicker value={person} onChange={setPerson} />
            </Field>
          )}
          {current && (
            <p className="text-sm text-ink-2">
              Current gross <span className="num text-ink">{money(current.grossSalary)}</span> since {date(current.effectiveFrom)}. The new amounts apply from the
              effective date; earlier months keep the old rate.
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Gross salary, PKR" required>
              <input
                className="input num text-right text-base font-medium"
                inputMode="numeric"
                autoFocus
                value={grossText}
                onChange={(e) => onGross(e.target.value.replace(/[^\d]/g, ''))}
              />
            </Field>
            <Field label="Effective from" required hint="A date inside a month splits that month">
              <input type="date" className="input" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
            </Field>
          </div>
          {current && gross > 0 && gross !== current.grossSalary && (
            <p className="num -mt-2 text-right text-xs text-ink-3">
              {gross > current.grossSalary ? '+' : '−'}
              {money(Math.abs(gross - current.grossSalary))} ({(((gross - current.grossSalary) / current.grossSalary) * 100).toFixed(1)}%)
            </p>
          )}

          <div className="rounded-lg border border-line">
            <div className="flex items-center justify-between border-b border-line px-3 py-2">
              <span className="text-sm text-ink-2">Parts of the gross (section A)</span>
              {custom ? (
                <button type="button" className="text-xs text-brand hover:underline" onClick={resetSplit}>
                  Use the standard split
                </button>
              ) : (
                <span className="text-xs text-ink-3">Standard split</span>
              )}
            </div>
            <div className="divide-y divide-line">
              {parts.map((p, i) => (
                <div key={i} className="flex min-h-11 items-center gap-3 px-3 py-2">
                  {p.key === BASIC_KEY || p.percent !== null ? (
                    <span className="flex-1 text-sm">
                      {p.name}
                      {p.percent !== null && <span className="num ml-2 text-xs text-ink-3">{p.percent}%</span>}
                    </span>
                  ) : (
                    <input
                      className="input h-8 flex-1"
                      placeholder="Name, e.g. Fuel"
                      value={p.name}
                      list="a-component-names"
                      onChange={(e) => setParts((ps) => ps.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                    />
                  )}
                  {p.key === BASIC_KEY ? (
                    <span className={`num w-32 text-right text-sm ${basic <= 0 && gross > 0 ? 'text-bad' : ''}`} title="Basic is what remains of the gross">
                      {money(basic)}
                    </span>
                  ) : (
                    <input className="input num h-8 w-32 text-right" inputMode="numeric" value={p.amount} onChange={(e) => onPart(i, e.target.value.replace(/[^\d]/g, ''))} />
                  )}
                  {p.key !== BASIC_KEY && p.percent === null ? (
                    <button type="button" className="icon-btn h-6 w-6" aria-label={`Remove ${p.name || 'part'}`} onClick={() => setParts((ps) => ps.filter((_, j) => j !== i))}>
                      <X size={14} strokeWidth={1.5} />
                    </button>
                  ) : (
                    <span className="w-6" />
                  )}
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between border-t border-line px-3 py-2">
              <button type="button" className="btn-ghost btn-sm -ml-2" onClick={addPart}>
                <Plus size={14} strokeWidth={1.5} /> Add a part for this person
              </button>
              <span className="num mr-9 text-sm font-medium">{money(gross)}</span>
            </div>
            <datalist id="a-component-names">
              {['Petrol', 'Fuel', 'Utilities', 'Conveyance', 'Mobile allowance', 'Special allowance'].map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </div>

          <div>
            <span className="mb-1.5 block text-sm text-ink-2">Deductions that apply</span>
            <div className="flex flex-wrap gap-4">
              {(
                [
                  ['pfApplicable', 'Provident fund'],
                  ['eobiApplicable', 'EOBI'],
                  ['whtApplicable', 'Withholding tax'],
                ] as const
              ).map(([k, l]) => (
                <label key={k} className="inline-flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={flags[k]} onChange={(e) => setFlags((f) => ({ ...f, [k]: e.target.checked }))} />
                  {l}
                </label>
              ))}
            </div>
          </div>
          <Field label="Reason">
            <div className="mb-2 flex flex-wrap gap-2">
              {NOTE_PICKS.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setNote(n)}
                  className={`h-7 rounded-md border px-3 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand ${note === n ? 'border-brand bg-brand-soft text-brand' : 'border-line text-ink-2 hover:bg-raised'}`}
                >
                  {n}
                </button>
              ))}
            </div>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Or type your own" />
          </Field>
          {problem && gross > 0 && <p className="text-sm text-warn">{problem}</p>}
          <FormError message={save.error?.message ?? setup.error?.message} />
        </div>
      )}
    </Modal>
  );
}

/** Small "yes/no" chips for PF / EOBI / WHT. */
export function Flags({ s }: { s: Pick<Structure, 'pfApplicable' | 'eobiApplicable' | 'whtApplicable'> }) {
  const items = [
    ['PF', s.pfApplicable],
    ['EOBI', s.eobiApplicable],
    ['WHT', s.whtApplicable],
  ] as const;
  return (
    <span className="inline-flex gap-1.5 text-xs">
      {items.map(([l, on]) => (
        <span key={l} className={on ? 'text-ink-2' : 'text-ink-3 line-through'}>
          {l}
        </span>
      ))}
    </span>
  );
}
