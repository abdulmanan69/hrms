import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { payrollApi, type PayrollRules, type WhtSlab } from '../../api/payroll';
import { ErrorState, Field, FormError, ICON, Loading, PageHeader, Segmented, toast } from '../../components/ui';
import { money } from '../../lib/format';
import { MoneyInput } from './shared';
import { SalaryComponentsCard } from './SalaryComponents';

type SlabDraft = { to: string; fixed: string; rate: string };

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function PayrollSettings() {
  const q = useQuery({ queryKey: ['payroll', 'rules'], queryFn: payrollApi.rules });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={q.error.message} onRetry={() => q.refetch()} />;
  return <RulesForm rules={q.data!} />;
}

function RulesForm({ rules }: { rules: PayrollRules }) {
  const qc = useQueryClient();
  const [pf, setPf] = useState(String(rules.pfPercentOfBasic));
  const [eobi, setEobi] = useState(String(rules.eobiEmployeeAmount));
  const [basis, setBasis] = useState(rules.prorationBasis);
  const [slabs, setSlabs] = useState<SlabDraft[]>([]);
  const [taxMethod, setTaxMethod] = useState(rules.taxMethod ?? 'yearly');
  const [medical, setMedical] = useState(String(rules.medicalExemptPercentOfBasic ?? 10));
  const a0 = rules.attendance ?? { enabled: false, absentDays: 1, halfDayDays: 0.5, latesPerCut: 3, lateCutDays: 1, useLeaveFirst: true };
  const [leaveFirst, setLeaveFirst] = useState(a0.useLeaveFirst ?? true);
  const [leaveCap, setLeaveCap] = useState(a0.leaveDaysPerMonth == null ? '' : String(a0.leaveDaysPerMonth));
  const [cutOn, setCutOn] = useState(a0.enabled);
  const [absentDays, setAbsentDays] = useState(String(a0.absentDays));
  const [halfDayDays, setHalfDayDays] = useState(String(a0.halfDayDays));
  const [latesPerCut, setLatesPerCut] = useState(String(a0.latesPerCut));
  const [lateCutDays, setLateCutDays] = useState(String(a0.lateCutDays));
  const [earlyLeftDays, setEarlyLeftDays] = useState(String(a0.earlyLeftDays ?? 0));
  const [adjustment, setAdjustment] = useState(a0.adjustmentDays == null ? '' : String(a0.adjustmentDays));
  const [countLeave, setCountLeave] = useState(a0.countLeaveDays ?? false);
  const [ignoreBelow, setIgnoreBelow] = useState(a0.ignorePartBelow == null ? '' : String(a0.ignorePartBelow));
  const adjusting = adjustment !== '';
  const o0 = rules.overtime ?? { multiplier: 2, hoursPerDay: 8, base: 'gross' as const };
  const [otTimes, setOtTimes] = useState(String(o0.multiplier));
  const [otHours, setOtHours] = useState(String(o0.hoursPerDay));
  const [otBase, setOtBase] = useState(o0.base);
  const decimal = (set: (v: string) => void) => (e: { target: { value: string } }) => set(e.target.value.replace(/[^\d.]/g, ''));

  useEffect(() => {
    setSlabs(rules.whtSlabs.map((s) => ({ to: s.to === null ? '' : String(s.to), fixed: String(s.fixed), rate: String(s.rate) })));
  }, [rules]);

  // Each slab starts where the previous one ends, so only the upper bound is typed.
  const built: WhtSlab[] = slabs.map((s, i) => ({
    from: i === 0 ? 0 : Number(slabs[i - 1].to || 0),
    to: i === slabs.length - 1 ? null : Number(s.to || 0),
    fixed: Number(s.fixed || 0),
    rate: Number(s.rate || 0),
  }));

  const save = useMutation({
    mutationFn: () =>
      payrollApi.saveRules({
        pfPercentOfBasic: Number(pf),
        eobiEmployeeAmount: Number(eobi || 0),
        prorationBasis: basis,
        whtSlabs: built,
        taxMethod,
        medicalExemptPercentOfBasic: Number(medical || 0),
        attendance: {
          enabled: cutOn,
          absentDays: Number(absentDays || 0),
          halfDayDays: Number(halfDayDays || 0),
          latesPerCut: Math.round(Number(latesPerCut || 0)),
          lateCutDays: Number(lateCutDays || 0),
          useLeaveFirst: leaveFirst,
          leaveDaysPerMonth: leaveCap === '' ? null : Math.round(Number(leaveCap) * 2) / 2,
          earlyLeftDays: Number(earlyLeftDays || 0),
          adjustmentDays: adjustment === '' ? null : Math.round(Number(adjustment) * 4) / 4,
          countLeaveDays: countLeave,
          ignorePartBelow: ignoreBelow === '' ? null : Math.min(1, Number(ignoreBelow)),
        },
        overtime: { multiplier: Number(otTimes || 2), hoursPerDay: Number(otHours || 8), base: otBase },
      }),
    onSuccess: () => {
      toast('Payroll rules saved');
      void qc.invalidateQueries({ queryKey: ['payroll'] });
    },
  });

  const set = (i: number, k: keyof SlabDraft, v: string) => setSlabs((xs) => xs.map((s, j) => (j === i ? { ...s, [k]: v } : s)));

  return (
    <div>
      <PageHeader
        eyebrow="Payroll"
        title="Payroll rules"
        subtitle="Used by every draft run when it is created or recomputed. Approved runs keep the figures they were approved with"
        actions={
          <button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>
            Save rules
          </button>
        }
      />

      <SalaryComponentsCard />

      <div className="grid gap-4 xl:grid-cols-3">
        <div className="card xl:col-span-2">
          <div className="card-head">
            <div>
              <p className="card-title">Withholding tax slabs</p>
              <p className="text-xs text-ink-3">
                Annual taxable pay in PKR, for the tax year July to June. Check them against the Finance Act each July
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th className="th">Above</th>
                  <th className="th">Up to</th>
                  <th className="th">Fixed tax</th>
                  <th className="th">Rate on the excess, %</th>
                  <th className="th" />
                </tr>
              </thead>
              <tbody>
                {slabs.map((s, i) => (
                  <tr key={i}>
                    <td className="td num text-ink-2">{money(built[i].from)}</td>
                    <td className="td w-44">
                      {i === slabs.length - 1 ? <span className="text-ink-3">No limit</span> : <MoneyInput value={s.to} onChange={(v) => set(i, 'to', v)} />}
                    </td>
                    <td className="td w-40">
                      <MoneyInput value={s.fixed} onChange={(v) => set(i, 'fixed', v)} />
                    </td>
                    <td className="td w-32">
                      <input className="input num text-right" inputMode="decimal" value={s.rate} onChange={(e) => set(i, 'rate', e.target.value.replace(/[^\d.]/g, ''))} />
                    </td>
                    <td className="td w-12 text-right">
                      {slabs.length > 1 && (
                        <button className="icon-btn" aria-label="Remove slab" title="Remove slab" onClick={() => setSlabs((xs) => xs.filter((_, j) => j !== i))}>
                          <X {...ICON} />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid gap-4 border-t border-line px-5 py-4 sm:grid-cols-2">
            <div>
              <span className="mb-1.5 block text-sm text-ink-2">How the monthly tax is worked out</span>
              <Segmented
                value={taxMethod}
                onChange={setTaxMethod}
                options={[
                  { value: 'yearly', label: 'Whole tax year' },
                  { value: 'monthly', label: 'Each month alone' },
                ]}
              />
              <p className="mt-1.5 text-xs text-ink-3">
                {taxMethod === 'yearly'
                  ? 'Tax on what the person will earn from July to June, less tax already cut, spread over the months left. A bonus month is not over-taxed'
                  : 'Tax on this month × 12, divided by 12. A bonus month is taxed as if every month were that high'}
              </p>
            </div>
            <Field label="Medical allowance tax free, % of basic" hint="The law allows 10%. Set 0 to tax the whole allowance">
              <input className="input num text-right" inputMode="decimal" value={medical} onChange={decimal(setMedical)} />
            </Field>
          </div>
          <div className="border-t border-line px-5 py-3">
            <button
              className="btn-ghost btn-sm"
              onClick={() =>
                setSlabs((xs) => {
                  const last = xs[xs.length - 1];
                  const prevTo = xs.length > 1 ? Number(xs[xs.length - 2].to || 0) : 0;
                  return [...xs.slice(0, -1), { ...last, to: String(prevTo + 1_000_000) }, { to: '', fixed: '0', rate: '0' }];
                })
              }
            >
              <Plus {...ICON} /> Add slab
            </button>
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <p className="card-title">Deductions and proration</p>
          </div>
          <div className="space-y-4 px-5 pb-5">
            <Field label="Provident fund, % of basic" hint="Employee share, taken from the earned basic">
              <input className="input num text-right" inputMode="decimal" value={pf} onChange={(e) => setPf(e.target.value.replace(/[^\d.]/g, ''))} />
            </Field>
            <Field label="EOBI, PKR a month" hint="Fixed employee contribution in any month with a paid day">
              <MoneyInput value={eobi} onChange={setEobi} />
            </Field>
            <div>
              <span className="mb-1.5 block text-sm text-ink-2">Proration basis</span>
              <Segmented
                value={basis}
                onChange={setBasis}
                options={[
                  { value: 'calendar', label: 'Calendar days' },
                  { value: 'working', label: 'Working days' },
                ]}
              />
              <p className="mt-1.5 text-xs text-ink-3">
                {basis === 'calendar'
                  ? 'Daily rate = monthly gross ÷ days in the month'
                  : `Daily rate = monthly gross ÷ working days; weekends are ${(rules.weekendDays ?? []).map((d) => DAY_NAMES[d]).join(' and ') || 'not set'} from the leave calendar`}
              </p>
            </div>
            <FormError message={save.error?.message} />
          </div>
        </div>

        <div className="card xl:col-span-3">
          <div className="card-head">
            <div>
              <p className="card-title">Pay cut for attendance</p>
              <p className="text-xs text-ink-3">
                Worked out from the attendance sheet on every draft run. One day of pay = monthly gross ÷ days of the month. Approved leave and days
                off are never cut
              </p>
            </div>
            <Segmented
              value={cutOn ? 'on' : 'off'}
              onChange={(v) => setCutOn(v === 'on')}
              options={[
                { value: 'off', label: 'Off' },
                { value: 'on', label: 'On' },
              ]}
            />
          </div>
          <div className={`grid gap-4 px-5 pb-5 sm:grid-cols-2 xl:grid-cols-4 ${cutOn ? '' : 'opacity-60'}`}>
            <Field label="One absent day cuts, days of pay" hint="1 = the day is not paid">
              <input className="input num text-right" inputMode="decimal" disabled={!cutOn} value={absentDays} onChange={decimal(setAbsentDays)} />
            </Field>
            <Field label="One half day cuts, days of pay">
              <input className="input num text-right" inputMode="decimal" disabled={!cutOn} value={halfDayDays} onChange={decimal(setHalfDayDays)} />
            </Field>
            <Field label="Late arrivals that make one cut" hint="3 = every third late in the month. 0 = lates are not cut">
              <input className="input num text-right" inputMode="numeric" disabled={!cutOn} value={latesPerCut} onChange={(e) => setLatesPerCut(e.target.value.replace(/\D/g, ''))} />
            </Field>
            <Field label="Each late cut is, days of pay">
              <input className="input num text-right" inputMode="decimal" disabled={!cutOn} value={lateCutDays} onChange={decimal(setLateCutDays)} />
            </Field>
            <Field label="One early leaving cuts, days of pay" hint="0 = leaving early is not cut">
              <input className="input num text-right" inputMode="decimal" disabled={!cutOn} value={earlyLeftDays} onChange={decimal(setEarlyLeftDays)} />
            </Field>
          </div>
          <div className={`flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3 ${cutOn ? '' : 'opacity-60'}`}>
            <div className="min-w-0">
              <p className="text-sm text-ink">Days adjusted every month</p>
              <p className="text-xs text-ink-3">
                {adjusting
                  ? `Everything is added up in days, ${adjustment} ${adjustment === '1' ? 'day comes' : 'days come'} off for everyone, and only what is left is cut. No leave balance is used`
                  : 'Not used. Fill it in to take the same number of days off everyone’s total each month, whatever leave they have'}
              </p>
            </div>
            <input className="input num w-24 text-right" inputMode="decimal" placeholder="Not used" disabled={!cutOn} value={adjustment} onChange={decimal(setAdjustment)} aria-label="Days adjusted every month" />
          </div>
          {adjusting && (
            <>
              <div className={`flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3 ${cutOn ? '' : 'opacity-60'}`}>
                <div className="min-w-0">
                  <p className="text-sm text-ink">Leave days</p>
                  <p className="text-xs text-ink-3">
                    {countLeave
                      ? 'A leave day counts like an absent day, so the adjustment is the only paid leave in the month'
                      : 'Leave days are not counted: approved leave is paid on top of the adjustment'}
                  </p>
                </div>
                <Segmented
                  value={countLeave ? 'on' : 'off'}
                  onChange={(v) => cutOn && setCountLeave(v === 'on')}
                  options={[
                    { value: 'on', label: 'Counted' },
                    { value: 'off', label: 'Not counted' },
                  ]}
                />
              </div>
              <div className={`flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3 ${cutOn ? '' : 'opacity-60'}`}>
                <div className="min-w-0">
                  <p className="text-sm text-ink">Smallest part of a day that is cut</p>
                  <p className="text-xs text-ink-3">
                    {ignoreBelow === ''
                      ? 'Every part is cut: 5.25 days left cut 5.25 days'
                      : `A left-over part under ${ignoreBelow} of a day is let go: 5.25 days left cut 5 days`}
                  </p>
                </div>
                <input className="input num w-24 text-right" inputMode="decimal" placeholder="Any" disabled={!cutOn} value={ignoreBelow} onChange={decimal(setIgnoreBelow)} aria-label="Smallest part of a day that is cut" />
              </div>
            </>
          )}
          {!adjusting && (
          <div className={`flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3 ${cutOn ? '' : 'opacity-60'}`}>
            <div className="min-w-0">
              <p className="text-sm text-ink">Use paid leave first</p>
              <p className="text-xs text-ink-3">
                {leaveFirst
                  ? 'An absent day or half day with no leave applied is taken from the person’s paid leave. Pay is cut only when their leave is finished. Late arrivals are always cut'
                  : 'Every absent day and half day with no leave applied is cut, whatever paid leave the person has left'}
              </p>
            </div>
            <Segmented
              value={leaveFirst ? 'on' : 'off'}
              onChange={(v) => cutOn && setLeaveFirst(v === 'on')}
              options={[
                { value: 'on', label: 'Leave first' },
                { value: 'off', label: 'Cut straight away' },
              ]}
            />
          </div>
          )}
          {!adjusting && leaveFirst && (
            <div className={`flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3 ${cutOn ? '' : 'opacity-60'}`}>
              <div className="min-w-0">
                <p className="text-sm text-ink">Paid leave days a month</p>
                <p className="text-xs text-ink-3">
                  {leaveCap === ''
                    ? 'No limit: absences use paid leave until the person has none left'
                    : `Absences use at most ${leaveCap} paid leave ${leaveCap === '1' ? 'day' : 'days'} in a month. Every absent day beyond that is cut from pay`}
                </p>
              </div>
              <input className="input num w-24 text-right" inputMode="decimal" placeholder="No limit" disabled={!cutOn} value={leaveCap} onChange={decimal(setLeaveCap)} aria-label="Paid leave days a month" />
            </div>
          )}
          {cutOn && (
            <p className="border-t border-line px-5 py-3 text-xs text-ink-3">
              Before the first run with this on, open Attendance and check the month: a day wrongly shown absent or late will cut pay. Lateness is
              only judged when a shift start time is set in the attendance rules.
            </p>
          )}
        </div>

        <div className="card xl:col-span-3">
          <div className="card-head">
            <div>
              <p className="card-title">Overtime</p>
              <p className="text-xs text-ink-3">
                Used when overtime hours are entered on a payslip: Additions, Overtime, then the hours. Nothing is paid until hours are entered
              </p>
            </div>
          </div>
          <div className="grid gap-4 px-5 pb-5 sm:grid-cols-3">
            <Field label="Overtime rate, times the hourly rate" hint="The law's rate is 2">
              <input className="input num text-right" inputMode="decimal" value={otTimes} onChange={decimal(setOtTimes)} />
            </Field>
            <Field label="Hours in a working day" hint="Hourly rate = a day's pay ÷ these hours">
              <input className="input num text-right" inputMode="decimal" value={otHours} onChange={decimal(setOtHours)} />
            </Field>
            <div>
              <span className="mb-1.5 block text-sm text-ink-2">Hourly rate is taken from</span>
              <Segmented
                value={otBase}
                onChange={setOtBase}
                options={[
                  { value: 'gross', label: 'Gross salary' },
                  { value: 'basic', label: 'Basic only' },
                ]}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
