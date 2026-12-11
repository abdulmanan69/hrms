/**
 * Settings > Lists: the values HR picks from in forms (candidate source,
 * reject reason, bank, ...). Every change saves straight away.
 */
import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Check, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { LIST_MAX_ITEMS, LIST_MAX_LENGTH, listsKey, settingsApi, type ListName } from '../../api/settings';
import { useLists } from '../../components/PickOrType';
import { Card, CardHead, ConfirmModal, ErrorState, FormError, ICON, Loading, PageHeader, toast } from '../../components/ui';

const LISTS: Array<{ name: ListName; title: string; meta: string }> = [
  { name: 'candidateSources', title: 'Candidate sources', meta: 'Where a candidate came from, picked when adding or editing a candidate' },
  { name: 'rejectReasons', title: 'Reject reasons', meta: 'Why an application was rejected, picked when rejecting a candidate' },
  { name: 'deactivationReasons', title: 'Deactivation reasons', meta: 'Why someone left, picked when deactivating an employee' },
  { name: 'banks', title: 'Banks and wallets', meta: 'Where salary is paid, picked on the employee form' },
  { name: 'saleVoidReasons', title: 'Sale void reasons', meta: 'Why a sale no longer counts, picked when voiding a sale' },
  { name: 'attendanceNotes', title: 'Attendance notes', meta: 'Why a day differs from the dialer, picked when setting a day by hand' },
  { name: 'loanPurposes', title: 'Loan purposes', meta: 'What a loan or advance is for' },
  { name: 'cities', title: 'Cities', meta: 'Picked in the address of an employee or a candidate' },
  { name: 'provinces', title: 'Provinces', meta: 'Picked in the address of an employee or a candidate' },
];

const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const clean = (v: string) => v.trim().replace(/\s+/g, ' ');

export function Lists() {
  const q = useLists();
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorState message={q.error?.message ?? 'Could not load the lists'} onRetry={() => q.refetch()} />;
  const data = q.data;
  return (
    <div className="rise">
      <PageHeader
        title="Lists"
        subtitle="The choices people pick from in forms, so nobody has to type the same thing twice. Anyone can still pick Other and type something new; what was saved before stays as it is"
      />
      <div className="grid gap-6 lg:grid-cols-2">
        {LISTS.map((l) => (
          <ListCard key={l.name} name={l.name} title={l.title} meta={l.meta} values={data.lists[l.name] ?? []} defaults={data.defaults[l.name] ?? []} />
        ))}
      </div>
    </div>
  );
}

function ListCard({ name, title, meta, values, defaults }: { name: ListName; title: string; meta: string; values: string[]; defaults: string[] }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  const [resetting, setResetting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (next: string[]) => settingsApi.saveLists({ [name]: next }),
    onSuccess: (view) => qc.setQueryData(listsKey, view),
  });
  const busy = save.isPending;

  const put = (next: string[], done?: () => void) => {
    setLocalError(null);
    save.mutate(next, { onSuccess: () => done?.() });
  };
  /** checks a new or renamed value; returns the error to show, if any */
  const problem = (v: string, except?: number) => {
    if (!v) return 'Type a value first';
    if (v.length > LIST_MAX_LENGTH) return `Keep it to ${LIST_MAX_LENGTH} characters`;
    if (values.some((x, i) => i !== except && x.toLocaleLowerCase() === v.toLocaleLowerCase())) return `"${v}" is already in the list`;
    return null;
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    const v = clean(draft);
    const p = problem(v) ?? (values.length >= LIST_MAX_ITEMS ? `A list holds at most ${LIST_MAX_ITEMS} values` : null);
    if (p) return setLocalError(p);
    put([...values, v], () => setDraft(''));
  };
  const rename = () => {
    if (!editing) return;
    const v = clean(editing.text);
    if (v === values[editing.index]) return setEditing(null);
    const p = problem(v, editing.index);
    if (p) return setLocalError(p);
    put(
      values.map((x, i) => (i === editing.index ? v : x)),
      () => setEditing(null),
    );
  };
  const move = (i: number, by: -1 | 1) => {
    const next = [...values];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    put(next);
  };

  return (
    <Card>
      <CardHead
        title={title}
        meta={meta}
        actions={
          <button className="btn-ghost btn-sm" disabled={busy || same(values, defaults)} onClick={() => setResetting(true)} title="Put back the values the system started with">
            <RotateCcw {...ICON} size={14} /> Reset to defaults
          </button>
        }
      />
      {values.length === 0 ? (
        <p className="px-5 py-4 text-sm text-ink-3">The list is empty, so people type the value themselves.</p>
      ) : (
        <ul className="divide-y divide-line" aria-label={title}>
          {values.map((v, i) => (
            <li key={v} className="flex min-h-11 items-center gap-2 px-5 py-2">
              {editing?.index === i ? (
                <form
                  className="flex min-w-0 flex-1 items-center gap-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    rename();
                  }}
                >
                  <input
                    className="input h-8"
                    value={editing.text}
                    maxLength={LIST_MAX_LENGTH}
                    aria-label={`New name for ${v}`}
                    autoFocus
                    onChange={(e) => setEditing({ index: i, text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setEditing(null);
                        setLocalError(null);
                      }
                    }}
                  />
                  <button type="submit" className="icon-btn" disabled={busy} aria-label="Save the new name" title="Save">
                    <Check {...ICON} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Cancel renaming"
                    title="Cancel"
                    onClick={() => {
                      setEditing(null);
                      setLocalError(null);
                    }}
                  >
                    <X {...ICON} />
                  </button>
                </form>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-sm">{v}</span>
                  <button className="icon-btn" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label={`Move ${v} up`} title="Move up">
                    <ArrowUp {...ICON} />
                  </button>
                  <button className="icon-btn" disabled={busy || i === values.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${v} down`} title="Move down">
                    <ArrowDown {...ICON} />
                  </button>
                  <button
                    className="icon-btn"
                    disabled={busy}
                    onClick={() => {
                      setLocalError(null);
                      setEditing({ index: i, text: v });
                    }}
                    aria-label={`Rename ${v}`}
                    title="Rename"
                  >
                    <Pencil {...ICON} />
                  </button>
                  <button
                    className="icon-btn"
                    disabled={busy}
                    onClick={() => put(values.filter((_, k) => k !== i), () => toast(`Removed "${v}" from ${title.toLowerCase()}`))}
                    aria-label={`Remove ${v}`}
                    title="Remove"
                  >
                    <Trash2 {...ICON} />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <form className="flex items-center gap-2 border-t border-line px-5 py-3" onSubmit={add}>
        <input
          className="input"
          value={draft}
          maxLength={LIST_MAX_LENGTH}
          placeholder="Add a value"
          aria-label={`Add to ${title.toLowerCase()}`}
          onChange={(e) => {
            setDraft(e.target.value);
            setLocalError(null);
          }}
        />
        <button type="submit" className="btn-secondary shrink-0" disabled={busy || !draft.trim()}>
          <Plus {...ICON} /> Add
        </button>
      </form>
      {(localError || save.error) && (
        <div className="px-5 pb-3">
          <FormError message={localError ?? save.error?.message} />
        </div>
      )}
      <ConfirmModal
        open={resetting}
        title={`Reset ${title.toLowerCase()}`}
        body={`The list goes back to the ${defaults.length} values the system started with. Values added since are taken off the list, but records that use them keep them.`}
        confirmLabel="Reset to defaults"
        busy={busy}
        onClose={() => setResetting(false)}
        onConfirm={() => put([...defaults], () => setResetting(false))}
      />
    </Card>
  );
}
