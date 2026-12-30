/**
 * Adds many employees from a staff list file (CSV). Pick the file: every row
 * is checked on the server and nothing is saved. The check lists who will be
 * added and who is left out and why. "Add" then saves the rows that are fine.
 */
import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { ICON, Modal, Tag, toast } from '../../components/ui';
import { employeesApi, type StaffImportOutcome, type StaffImportRow } from '../../api/employees';
import { useInvalidateEmployees } from './parts';

/** The columns the list may have: the heading (lower case, letters only) and the field it fills. */
const COLUMNS: Array<[RegExp, keyof StaffImportRow]> = [
  [/^(sipid|employeeid|id)$/, 'sipId'],
  [/^(name|employeename|fullname)$/, 'name'],
  [/^department$/, 'department'],
  [/^(role|designation)$/, 'role'],
  [/^(dateofjoining|joiningdate|doj)$/, 'dateOfJoining'],
  [/^cnic/, 'cnic'],
  [/^trainingstart/, 'trainingStart'],
  [/^lastworkingday/, 'lastWorkingDay'],
  [/^status$/, 'status'],
  [/^gender$/, 'gender'],
  [/^petrolamount$/, 'petrolAmount'],
  [/^(salaryamount|salary|grosssalary)$/, 'salaryAmount'],
];

/** CSV text as rows of cells; quotes, commas and line breaks inside quotes are kept. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  const t = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (quoted) {
      if (ch === '"' && t[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n') {
      row.push(cur);
      rows.push(row);
      row = [];
      cur = '';
    } else if (ch !== '\r') cur += ch;
  }
  if (cur !== '' || row.length) {
    row.push(cur);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/** The file's rows as staff rows, by its headings. Throws when the Name column is missing. */
export function staffRows(text: string): StaffImportRow[] {
  const [head, ...body] = parseCsv(text);
  if (!head) throw new Error('The file is empty');
  const fields = head.map((h) => {
    const key = h.toLowerCase().replace(/[^a-z]/g, '');
    return COLUMNS.find(([re]) => re.test(key))?.[1] ?? null;
  });
  if (!fields.includes('name')) throw new Error('The file needs a "Name" column in its first row');
  return body.map((cells) => {
    const r: StaffImportRow = {};
    fields.forEach((f, i) => {
      if (f) r[f] = (cells[i] ?? '').trim();
    });
    return r;
  });
}

export function StaffImportButton() {
  const input = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<StaffImportRow[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [outcome, setOutcome] = useState<StaffImportOutcome | null>(null);
  const invalidate = useInvalidateEmployees();

  const check = useMutation({
    mutationFn: (r: StaffImportRow[]) => employeesApi.importStaff(r, true),
    onSuccess: setOutcome,
    onError: (e: Error) => toast(e.message, 'bad'),
  });
  const add = useMutation({
    mutationFn: () => employeesApi.importStaff(rows ?? [], false),
    onSuccess: (res) => {
      setOutcome(res);
      invalidate();
      toast(`${res.added} ${res.added === 1 ? 'employee' : 'employees'} added`);
    },
    onError: (e: Error) => toast(e.message, 'bad'),
  });

  const close = () => {
    setRows(null);
    setOutcome(null);
    check.reset();
    add.reset();
  };

  const pick = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = staffRows(await file.text());
      if (!parsed.length) throw new Error('The file has no rows under the headings');
      setFileName(file.name);
      setRows(parsed);
      setOutcome(null);
      check.mutate(parsed);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not read the file', 'bad');
    }
  };

  const done = !!outcome && !outcome.dryRun;
  const toAdd = outcome?.rows.filter((r) => r.result === 'added').length ?? 0;
  const pkr = (n: number) => (n > 0 ? n.toLocaleString('en-PK') : '');

  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={(e) => {
          void pick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <button className="btn-secondary" onClick={() => input.current?.click()}>
        <Upload {...ICON} className="text-ink-3" />
        Add from a list
      </button>

      <Modal
        wide
        open={rows !== null}
        onClose={close}
        title={done ? `${outcome.added} added, ${outcome.skipped} left out` : 'Add employees from a list'}
        description={
          done
            ? 'Rows that were left out are listed with the reason. Correct them in the file and add the file again: people already in HR are not added twice.'
            : `${fileName}: nothing is saved until you press Add.`
        }
        footer={
          done ? (
            <button className="btn-primary" onClick={close}>
              Done
            </button>
          ) : (
            <>
              <button className="btn-secondary" onClick={close}>
                Cancel
              </button>
              <button className="btn-primary" disabled={!outcome || toAdd === 0 || add.isPending} onClick={() => add.mutate()}>
                {add.isPending ? 'Adding…' : `Add ${toAdd} ${toAdd === 1 ? 'employee' : 'employees'}`}
              </button>
            </>
          )
        }
      >
        {!outcome ? (
          <p className="py-8 text-center text-sm text-ink-3">{check.isError ? 'The file could not be checked.' : 'Checking the file…'}</p>
        ) : (
          <div className="space-y-3">
            {!done && (
              <p className="text-sm text-ink-2">
                {toAdd} of {outcome.rows.length} rows can be added.
                {outcome.skipped > 0 && ` ${outcome.skipped} have a problem and will be left out.`}
                {outcome.newDepartments.length > 0 && ` New departments: ${outcome.newDepartments.join(', ')}.`}
                {outcome.newDesignations.length > 0 && ` New designations: ${outcome.newDesignations.join(', ')}.`}
                {' '}Each person gets their salary from the joining date; a petrol amount is added on top as Petrol. People marked Resigned or Terminated are added as inactive with their last working day.
              </p>
            )}
            <div className="max-h-[55vh] overflow-auto rounded-lg border border-line">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-raised text-left text-xs text-ink-3">
                  <tr>
                    <th className="px-3 py-2 font-medium">Row</th>
                    <th className="px-3 py-2 font-medium">Name</th>
                    <th className="px-3 py-2 font-medium">SIP ID</th>
                    <th className="px-3 py-2 font-medium">Department and role</th>
                    <th className="px-3 py-2 text-right font-medium">Salary</th>
                    <th className="px-3 py-2 text-right font-medium">Petrol</th>
                    <th className="px-3 py-2 font-medium">Result</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {[...outcome.rows]
                    .sort((a, b) => Number(b.result === 'skipped') - Number(a.result === 'skipped') || a.line - b.line)
                    .map((r) => (
                      <tr key={r.line} className="align-top">
                        <td className="px-3 py-2 text-ink-3">{r.line + 1}</td>
                        <td className="px-3 py-2 font-medium">{r.name || 'No name'}</td>
                        <td className="px-3 py-2 text-ink-2">{r.sipId ?? 'New'}</td>
                        <td className="px-3 py-2 text-ink-2">{[r.department, r.role].filter(Boolean).join(', ')}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{pkr(r.salary)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{pkr(r.petrol)}</td>
                        <td className="px-3 py-2">
                          <Tag tone={r.result === 'skipped' ? 'bad' : r.status === 'active' ? 'good' : 'neutral'}>
                            {r.result === 'skipped' ? 'Left out' : r.status === 'active' ? (done ? 'Added' : 'Will be added') : r.status === 'resigned' ? 'Resigned' : 'Terminated'}
                          </Tag>
                          {[...r.problems, ...r.notes].map((m) => (
                            <p key={m} className={`mt-1 text-xs ${r.problems.includes(m) ? 'text-bad' : 'text-ink-3'}`}>
                              {m}
                            </p>
                          ))}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
