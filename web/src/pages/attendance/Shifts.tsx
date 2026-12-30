import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { attendanceApi, shiftText, type Shift } from '../../api/attendance';
import { employeesApi } from '../../api/employees';
import { Field, FormError, Loading, Modal, Tag, toast } from '../../components/ui';
import { todayISO } from '../../lib/format';

type Draft = Omit<Shift, 'id' | 'people'> & { id: number | null };
const BLANK: Draft = { id: null, name: '', startsAt: '19:50', endsAt: '05:00', isDefault: false };

/** Named shifts, and who works each from which day. */
export function ShiftsModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['attendance', 'shifts'], queryFn: attendanceApi.shifts });
  const depts = useQuery({ queryKey: ['employees', 'org', 'departments'], queryFn: () => employeesApi.departments() });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [giving, setGiving] = useState<{ shift: Shift; who: string; from: string } | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['attendance'] });

  const save = useMutation({
    mutationFn: (d: Draft) => {
      const body = { name: d.name.trim(), startsAt: d.startsAt, endsAt: d.endsAt, isDefault: d.isDefault };
      return d.id === null ? attendanceApi.addShift(body) : attendanceApi.saveShift(d.id, body);
    },
    onSuccess: () => {
      refresh();
      setDraft(null);
      toast('Shift saved');
    },
  });
  const give = useMutation({
    mutationFn: (g: { shift: Shift; who: string; from: string }) =>
      attendanceApi.giveShift(g.shift.id, g.who === 'all' ? { from: g.from, everyone: true } : { from: g.from, departmentId: Number(g.who) }),
    onSuccess: (r, g) => {
      refresh();
      setGiving(null);
      toast(`${r.people} ${r.people === 1 ? 'person works' : 'people work'} ${g.shift.name} from ${g.from}`);
    },
  });
  const remove = useMutation({
    mutationFn: (id: number) => attendanceApi.removeShift(id),
    onSuccess: () => {
      refresh();
      setRemoving(null);
      toast('Shift removed');
    },
  });
  const shifts = list.data?.data ?? [];

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title="Shifts"
      description="A person works the last shift given to them; everyone else works the default shift. Lateness and leaving early are measured against it"
      footer={
        <button className="btn-secondary" onClick={onClose}>
          Close
        </button>
      }
    >
      {list.isLoading ? (
        <Loading />
      ) : (
        <div className="space-y-5">
          {shifts.length === 0 && !draft && <p className="text-sm text-ink-2">No shifts yet. Add the first one and make it the default, so lateness can be judged.</p>}
          {shifts.length > 0 && (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {shifts.map((s) => (
                <li key={s.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 text-sm font-medium">
                        {s.name}
                        {s.isDefault && <Tag tone="brand">Default</Tag>}
                      </p>
                      <p className="text-xs text-ink-3">
                        {shiftText({ start: s.startsAt, end: s.endsAt })} · {s.people} {s.people === 1 ? 'person' : 'people'} today
                      </p>
                    </div>
                    <div className="ml-auto flex flex-wrap items-center gap-2">
                      <button className="btn-secondary h-8 px-3 text-xs" onClick={() => setGiving({ shift: s, who: 'all', from: todayISO() })}>
                        Give to people
                      </button>
                      <button className="btn-secondary h-8 px-3 text-xs" onClick={() => setDraft({ id: s.id, name: s.name, startsAt: s.startsAt, endsAt: s.endsAt, isDefault: s.isDefault })}>
                        Edit
                      </button>
                      {removing === s.id ? (
                        <button className="btn-secondary h-8 px-3 text-xs text-bad" onClick={() => remove.mutate(s.id)} disabled={remove.isPending}>
                          Remove for good
                        </button>
                      ) : (
                        <button className="btn-secondary h-8 px-3 text-xs" onClick={() => setRemoving(s.id)}>
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                  {removing === s.id && <p className="mt-2 text-xs text-ink-3">People on this shift go back to the default shift, for past days too.</p>}
                  {giving?.shift.id === s.id && (
                    <div className="mt-3 grid gap-3 rounded-lg bg-raised p-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
                      <Field label="Who">
                        <select className="input" value={giving.who} onChange={(e) => setGiving({ ...giving, who: e.target.value })}>
                          <option value="all">Every active employee</option>
                          {depts.data?.data.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Field label="From">
                        <input type="date" className="input" value={giving.from} onChange={(e) => e.target.value && setGiving({ ...giving, from: e.target.value })} />
                      </Field>
                      <div className="flex gap-2">
                        <button className="btn-secondary" onClick={() => setGiving(null)}>
                          Cancel
                        </button>
                        <button className="btn-primary" onClick={() => give.mutate(giving)} disabled={give.isPending}>
                          Give
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <FormError message={(give.error ?? remove.error)?.message} />

          {draft ? (
            <div className="rounded-lg border border-line p-4">
              <p className="mb-3 text-sm font-medium">{draft.id === null ? 'New shift' : 'Edit shift'}</p>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Name" required>
                  <input className="input" value={draft.name} maxLength={60} placeholder="Floor" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                </Field>
                <Field label="Starts">
                  <input type="time" className="input" value={draft.startsAt} onChange={(e) => e.target.value && setDraft({ ...draft, startsAt: e.target.value })} />
                </Field>
                <Field label="Ends" hint={draft.endsAt <= draft.startsAt ? 'The next morning' : undefined}>
                  <input type="time" className="input" value={draft.endsAt} onChange={(e) => e.target.value && setDraft({ ...draft, endsAt: e.target.value })} />
                </Field>
              </div>
              <label className="mt-4 flex items-start gap-3 text-sm">
                <input type="checkbox" className="mt-1" checked={draft.isDefault} onChange={(e) => setDraft({ ...draft, isDefault: e.target.checked })} />
                <span>
                  Default shift
                  <span className="block text-xs text-ink-3">For everyone who was not given a shift of their own</span>
                </span>
              </label>
              {draft.id !== null && <p className="mt-3 text-xs text-ink-3">Changing the times re-judges past days too. For a change from a date (Ramadan, a new timing), add a new shift and give it from that day.</p>}
              <div className="mt-3">
                <FormError message={save.error?.message} />
              </div>
              <div className="mt-4 flex justify-end gap-2">
                <button className="btn-secondary" onClick={() => setDraft(null)}>
                  Cancel
                </button>
                <button className="btn-primary" onClick={() => save.mutate(draft)} disabled={!draft.name.trim() || save.isPending}>
                  Save shift
                </button>
              </div>
            </div>
          ) : (
            <button className="btn-secondary" onClick={() => setDraft({ ...BLANK, isDefault: shifts.length === 0 })}>
              Add a shift
            </button>
          )}
        </div>
      )}
    </Modal>
  );
}
