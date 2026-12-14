import { Fragment, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { FileText, Pencil, Plus, Trash2 } from 'lucide-react';
import { Card, CardHead, ConfirmModal, EmptyState, ErrorState, Field, FormError, ICON, Loading, Modal, PageHeader, StatusTag, toast } from '../../components/ui';
import { empKeys, employeesApi, type Department, type Designation } from '../../api/employees';
import { useInvalidateEmployees } from './parts';

export function Departments() {
  const invalidate = useInvalidateEmployees();
  const [asking, setAsking] = useState(false);
  const apply = useMutation({
    mutationFn: employeesApi.applyStandardStructure,
    onSuccess: (r) => {
      invalidate();
      setAsking(false);
      const changed = r.departmentsAdded + r.designationsAdded + r.designationsRemoved + r.departmentsRemoved;
      toast(
        changed
          ? `${r.designationsAdded} designations added, ${r.designationsRemoved} old ones removed, ${r.employeesMoved} employees moved`
          : 'The standard structure is already in place',
      );
    },
    onError: (e) => toast(e.message, 'bad'),
  });
  const depts = useQuery({ queryKey: empKeys.departments, queryFn: employeesApi.departments });
  const desigs = useQuery({ queryKey: empKeys.designations, queryFn: employeesApi.designations });

  return (
    <div className="rise">
      <PageHeader
        title="Departments and designations"
        subtitle="Who sits where and who reports to whom. What a person can do in the app comes from their role, not from their designation"
        actions={
          <button className="btn-secondary" onClick={() => setAsking(true)}>
            Use the standard structure
          </button>
        }
      />
      <ConfirmModal
        open={asking}
        title="Use the standard structure"
        confirmLabel="Apply"
        busy={apply.isPending}
        onConfirm={() => apply.mutate()}
        onClose={() => setAsking(false)}
        body={
          <>
            Adds the seven standard departments (Operations, Quality Assurance, IT, Administration, Accounts &amp; Finance, MIS, Human Resources) with
            their designations and reporting lines, and removes the old starter designations and the Sales department. People on an old designation
            move to the one that replaces it: Sales Associate and Operations Executive become Fronter, Senior Sales Associate becomes Closer, QA
            Analyst becomes Quality Executive, and so on. Designations you added yourself and job descriptions already written are kept.
          </>
        }
      />
      <div className="grid items-start gap-4 xl:grid-cols-[2fr_3fr]">
        {depts.isLoading ? (
          <Loading />
        ) : depts.error ? (
          <ErrorState message={depts.error.message} onRetry={() => depts.refetch()} />
        ) : (
          <DepartmentsCard rows={depts.data?.data ?? []} />
        )}
        {desigs.isLoading ? (
          <Loading />
        ) : desigs.error ? (
          <ErrorState message={desigs.error.message} onRetry={() => desigs.refetch()} />
        ) : (
          <DesignationsCard rows={desigs.data?.data ?? []} departments={depts.data?.data ?? []} />
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function DepartmentsCard({ rows }: { rows: Department[] }) {
  const invalidate = useInvalidateEmployees();
  const [editing, setEditing] = useState<Department | 'new' | null>(null);
  const [name, setName] = useState('');
  const open = (d: Department | 'new') => {
    setEditing(d);
    setName(d === 'new' ? '' : d.name);
    save.reset();
  };
  const save = useMutation({
    mutationFn: () => (editing === 'new' ? employeesApi.createDepartment(name.trim()) : employeesApi.updateDepartment((editing as Department).id, { name: name.trim() })),
    onSuccess: () => {
      invalidate();
      toast(editing === 'new' ? `${name.trim()} added` : 'Department renamed');
      setEditing(null);
    },
  });
  const toggle = useMutation({
    mutationFn: (d: Department) => employeesApi.updateDepartment(d.id, { active: !d.active }),
    onSuccess: (d) => {
      invalidate();
      toast(d.active ? `${d.name} is back in use` : `${d.name} retired`);
    },
    onError: (e) => toast(e.message, 'bad'),
  });
  const [deleting, setDeleting] = useState<Department | null>(null);
  const remove = useMutation({
    mutationFn: (d: Department) => employeesApi.deleteDepartment(d.id),
    onSuccess: (_r, d) => {
      invalidate();
      toast(`${d.name} deleted`);
      setDeleting(null);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) save.mutate();
  };

  return (
    <Card className="overflow-hidden">
      <CardHead
        title="Departments"
        meta="Headcount counts active employees"
        actions={
          <button className="btn-secondary btn-sm" onClick={() => open('new')}>
            <Plus {...ICON} className="text-ink-3" />
            Add department
          </button>
        }
      />
      {rows.length === 0 ? (
        <EmptyState bare title="No departments yet" hint="Add one to start grouping employees" />
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th className="th">Name</th>
              <th className="th text-right">Headcount</th>
              <th className="th">Status</th>
              <th className="th" />
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id}>
                <td className="td font-medium">{d.name}</td>
                <td className="td num text-right">
                  <Link to={`/employees?departmentId=${d.id}&status=active`} className="transition-colors hover:text-brand">
                    {d.headcount}
                  </Link>
                </td>
                <td className="td">
                  <StatusTag value={d.active ? 'active' : 'inactive'} text={d.active ? 'In use' : 'Retired'} />
                </td>
                <td className="td">
                  <div className="flex justify-end gap-1">
                    <button className="icon-btn" onClick={() => open(d)} aria-label={`Rename ${d.name}`} title="Rename">
                      <Pencil {...ICON} />
                    </button>
                    <button className="btn-ghost btn-sm" disabled={toggle.isPending} onClick={() => toggle.mutate(d)}>
                      {d.active ? 'Retire' : 'Restore'}
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() => {
                        remove.reset();
                        setDeleting(d);
                      }}
                      aria-label={`Delete ${d.name}`}
                      title="Delete (only when nothing uses it)"
                    >
                      <Trash2 {...ICON} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <ConfirmModal
        open={deleting !== null}
        title={`Delete ${deleting?.name ?? ''}`}
        confirmLabel="Delete"
        danger
        busy={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting)}
        onClose={() => setDeleting(null)}
        body="For a department added by mistake. It is deleted for good, and only when no designation, employee, application or application link uses it."
      >
        <FormError message={remove.error?.message} />
      </ConfirmModal>
      <Modal
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'Add department' : 'Rename department'}
        footer={
          <>
            <button className="btn-secondary" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button className="btn-primary" disabled={!name.trim() || save.isPending} onClick={() => save.mutate()}>
              {editing === 'new' ? 'Add department' : 'Save'}
            </button>
          </>
        }
      >
        <form onSubmit={submit} className="space-y-3">
          <Field label="Name" required>
            <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <FormError message={save.error?.message} />
        </form>
      </Modal>
    </Card>
  );
}

/* ------------------------------------------------------------------ */

interface DesignationForm {
  title: string;
  departmentId: string;
  team: string;
  reportsToId: string;
  sortOrder: string;
  jobDescription: string;
}

function DesignationsCard({ rows, departments }: { rows: Designation[]; departments: Department[] }) {
  const invalidate = useInvalidateEmployees();
  const [editing, setEditing] = useState<Designation | 'new' | null>(null);
  const [f, setF] = useState<DesignationForm>({ title: '', departmentId: '', team: '', reportsToId: '', sortOrder: '', jobDescription: '' });
  const [filter, setFilter] = useState('');
  const [reading, setReading] = useState<Designation | null>(null);
  const set = (k: keyof DesignationForm) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  const open = (d: Designation | 'new') => {
    setEditing(d);
    setF(
      d === 'new'
        ? { title: '', departmentId: filter, team: '', reportsToId: '', sortOrder: '', jobDescription: '' }
        : {
            title: d.title,
            departmentId: d.departmentId == null ? '' : String(d.departmentId),
            team: d.team ?? '',
            reportsToId: d.reportsToId == null ? '' : String(d.reportsToId),
            sortOrder: d.sortOrder ? String(d.sortOrder) : '',
            jobDescription: d.jobDescription ?? '',
          },
    );
    save.reset();
  };
  const save = useMutation({
    mutationFn: () => {
      const body = {
        title: f.title.trim(),
        departmentId: f.departmentId ? Number(f.departmentId) : null,
        team: f.team.trim() || null,
        reportsToId: f.reportsToId ? Number(f.reportsToId) : null,
        sortOrder: Math.max(0, Math.min(999, Math.round(Number(f.sortOrder) || 0))),
        jobDescription: f.jobDescription.trim() || null,
      };
      return editing === 'new' ? employeesApi.createDesignation(body) : employeesApi.updateDesignation((editing as Designation).id, body);
    },
    onSuccess: () => {
      invalidate();
      toast(editing === 'new' ? `${f.title.trim()} added` : 'Designation saved');
      setEditing(null);
    },
  });
  const toggle = useMutation({
    mutationFn: (d: Designation) => employeesApi.updateDesignation(d.id, { active: !d.active }),
    onSuccess: (d) => {
      invalidate();
      toast(d.active ? `${d.title} is back in use` : `${d.title} retired`);
    },
    onError: (e) => toast(e.message, 'bad'),
  });

  const [deleting, setDeleting] = useState<Designation | null>(null);
  const remove = useMutation({
    mutationFn: (d: Designation) => employeesApi.deleteDesignation(d.id),
    onSuccess: (_r, d) => {
      invalidate();
      toast(`${d.title} deleted`);
      setDeleting(null);
    },
  });

  /** Rows arrive senior first inside each department; group them by department, then by team. */
  const groups = useMemo(() => {
    const shown = rows.filter((r) => !filter || String(r.departmentId) === filter);
    const out: Array<{ key: string; name: string; teams: Array<{ team: string | null; rows: Designation[] }> }> = [];
    for (const r of shown) {
      const key = String(r.departmentId ?? 'none');
      let g = out.find((x) => x.key === key);
      if (!g) out.push((g = { key, name: r.departmentName ?? 'Any department', teams: [] }));
      let t = g.teams.find((x) => x.team === r.team);
      if (!t) g.teams.push((t = { team: r.team, rows: [] }));
      t.rows.push(r);
    }
    return out;
  }, [rows, filter]);

  const editingId = editing && editing !== 'new' ? editing.id : null;
  const teamOptions = [...new Set(rows.filter((r) => r.team && String(r.departmentId ?? '') === f.departmentId).map((r) => r.team as string))];
  // same department first: that is where a designation normally reports
  const bossOptions = rows
    .filter((r) => r.id !== editingId && (r.active || String(r.id) === f.reportsToId))
    .sort((a, b) => Number(String(b.departmentId ?? '') === f.departmentId) - Number(String(a.departmentId ?? '') === f.departmentId));

  return (
    <Card className="overflow-hidden">
      <CardHead
        title="Designations"
        meta="Most senior first. Reports to is the usual line; each employee's own manager is set on their record"
        actions={
          <>
            <select className="input h-8 w-44" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter by department">
              <option value="">All departments</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
            <button className="btn-secondary btn-sm" onClick={() => open('new')}>
              <Plus {...ICON} className="text-ink-3" />
              Add designation
            </button>
          </>
        }
      />
      {groups.length === 0 ? (
        <EmptyState bare title="No designations here" hint="Add a designation, then pick it on employee records" />
      ) : (
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th className="th">Title</th>
                <th className="th">Reports to</th>
                <th className="th text-right">People</th>
                <th className="th">Job description</th>
                <th className="th">Status</th>
                <th className="th" />
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g.key}>
                  <tr>
                    <td colSpan={6} className="bg-raised px-5 py-2 text-sm font-semibold text-ink">
                      {g.name}
                    </td>
                  </tr>
                  {g.teams.map((t) => (
                    <Fragment key={t.team ?? ''}>
                      {t.team && (
                        <tr>
                          <td colSpan={6} className="px-5 pb-1 pt-3 text-xs font-medium text-ink-3">
                            {t.team}
                          </td>
                        </tr>
                      )}
                      {t.rows.map((d) => (
                        <tr key={d.id}>
                          <td className="td font-medium">{d.title}</td>
                          <td className="td text-ink-2">{d.reportsToTitle ?? <span className="text-ink-3">Top of the line</span>}</td>
                          <td className="td num text-right">
                            <Link to={`/employees?designationId=${d.id}&status=active`} className="transition-colors hover:text-brand">
                              {d.headcount}
                            </Link>
                          </td>
                          <td className="td">
                            {d.jobDescription ? (
                              <button className="btn-ghost btn-sm" onClick={() => setReading(d)}>
                                <FileText {...ICON} className="text-ink-3" />
                                Read
                              </button>
                            ) : (
                              <button className="text-sm text-ink-3 transition-colors hover:text-brand" onClick={() => open(d)}>
                                Not written
                              </button>
                            )}
                          </td>
                          <td className="td">
                            <StatusTag value={d.active ? 'active' : 'inactive'} text={d.active ? 'In use' : 'Retired'} />
                          </td>
                          <td className="td">
                            <div className="flex justify-end gap-1">
                              <button className="icon-btn" onClick={() => open(d)} aria-label={`Edit ${d.title}`} title="Edit">
                                <Pencil {...ICON} />
                              </button>
                              <button className="btn-ghost btn-sm" disabled={toggle.isPending} onClick={() => toggle.mutate(d)}>
                                {d.active ? 'Retire' : 'Restore'}
                              </button>
                              <button
                                className="icon-btn"
                                onClick={() => {
                                  remove.reset();
                                  setDeleting(d);
                                }}
                                aria-label={`Delete ${d.title}`}
                                title="Delete (only when no one holds it)"
                              >
                                <Trash2 {...ICON} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmModal
        open={deleting !== null}
        title={`Delete ${deleting?.title ?? ''}`}
        confirmLabel="Delete"
        danger
        busy={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting)}
        onClose={() => setDeleting(null)}
        body="For a designation added by mistake. It is deleted for good, with its job description, and only when no employee record holds it."
      >
        <FormError message={remove.error?.message} />
      </ConfirmModal>
      <Modal
        open={reading !== null}
        onClose={() => setReading(null)}
        title={reading ? `Job description: ${reading.title}` : ''}
        description={reading?.departmentName ?? undefined}
        wide
        footer={
          <>
            <button className="btn-secondary" onClick={() => setReading(null)}>
              Close
            </button>
            <button
              className="btn-primary"
              onClick={() => {
                const d = reading!;
                setReading(null);
                open(d);
              }}
            >
              Edit
            </button>
          </>
        }
      >
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-2">{reading?.jobDescription}</p>
      </Modal>

      <Modal
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'Add designation' : 'Edit designation'}
        wide
        footer={
          <>
            <button className="btn-secondary" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button className="btn-primary" disabled={!f.title.trim() || save.isPending} onClick={() => save.mutate()}>
              {editing === 'new' ? 'Add designation' : 'Save'}
            </button>
          </>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (f.title.trim()) save.mutate();
          }}
          className="space-y-4"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Title" required>
              <input className="input" autoFocus value={f.title} onChange={set('title')} />
            </Field>
            <Field label="Department" hint="Moving a designation does not change the department on existing records">
              <select className="input" value={f.departmentId} onChange={set('departmentId')}>
                <option value="">Any department</option>
                {departments
                  .filter((d) => d.active || String(d.id) === f.departmentId)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Team" hint="Optional group inside the department, such as Fronter Team">
              <input className="input" list="designation-teams" value={f.team} onChange={set('team')} maxLength={60} />
              <datalist id="designation-teams">
                {teamOptions.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </Field>
            <Field label="Reports to" hint="The usual line. It does not set anyone's manager or access">
              <select className="input" value={f.reportsToId} onChange={set('reportsToId')}>
                <option value="">No one (top of the line)</option>
                {bossOptions.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                    {d.departmentName && String(d.departmentId) !== f.departmentId ? ` (${d.departmentName})` : ''}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Place in the department" hint="1 is the most senior. Leave empty to list it last">
              <input className="input" type="number" min={1} max={999} value={f.sortOrder} onChange={set('sortOrder')} />
            </Field>
          </div>
          <Field label="Job description" hint="Duties and requirements. Shown on the profile of everyone with this designation">
            <textarea className="input min-h-48 py-2" value={f.jobDescription} onChange={set('jobDescription')} maxLength={20000} />
          </Field>
          <FormError message={save.error?.message} />
        </form>
      </Modal>
    </Card>
  );
}
