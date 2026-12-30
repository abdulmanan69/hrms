import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Check, Pencil, Upload } from 'lucide-react';
import {
  Card,
  CardHead,
  ConfirmModal,
  DetailList,
  ErrorState,
  Field,
  FormError,
  ICON,
  Loading,
  Modal,
  SipId,
  StatusTag,
  Tabs,
  toast,
} from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { ElsewhereAlert } from '../../components/Elsewhere';
import { ReadDocumentsButton } from '../../components/DocScan';
import { PersonPhoto } from '../../components/PersonPhoto';
import { date, dateTime, label } from '../../lib/format';
import { empKeys, employeesApi, type DocumentType, type EmployeeDetail } from '../../api/employees';
import { EmployeeSalaryPanel } from '../payroll/EmployeeSalaryPanel';
import { EmployeeLeavePanel } from '../leave/EmployeeLeavePanel';
import { ConnectedAccounts } from './ConnectedAccounts';
import { SalesPanel } from '../sales/SalesPanel';
import { AttendancePanel } from '../attendance/AttendancePanel';
import { DocumentList, HistoryTimeline, JobDescription, QuickUploadButton, ReasonModal, UploadDocumentModal, useInvalidateEmployees } from './parts';
import { statusText } from './Employees';

type Tab = 'details' | 'documents' | 'salary' | 'leave' | 'attendance' | 'sales' | 'history';

/** Blocker text from the server mapped to the document that fixes it. */
const BLOCKER_DOC: Record<string, DocumentType> = { 'CNIC copy': 'cnic', 'signed contract': 'contract' };

export function EmployeeProfile() {
  const { sipId = '' } = useParams<{ sipId: string }>();
  const q = useQuery({ queryKey: empKeys.detail(sipId), queryFn: () => employeesApi.get(sipId) });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorState message={q.error?.message ?? 'Employee not found'} onRetry={() => q.refetch()} />;
  return <Profile emp={q.data} />;
}

function Profile({ emp }: { emp: EmployeeDetail }) {
  const { user, can } = useAuth();
  const invalidate = useInvalidateEmployees();
  const manage = can('employees.manage');
  const qc = useQueryClient();
  const docsManage = can('documents.manage', 'employees.manage');
  const own = user?.sipId === emp.sipId;
  const showSalary = can('payroll.view') || own;
  const showSales = can('sales.view') || can('team.view') || own;
  const showAttendance = can('attendance.view') || can('team.view') || own;
  const [tab, setTab] = useState<Tab>('details');
  const [deactivating, setDeactivating] = useState(false);
  const [lastDay, setLastDay] = useState('');
  const [changingSip, setChangingSip] = useState(false);
  const [reactivating, setReactivating] = useState(false);
  const [uploading, setUploading] = useState(false);

  const activate = useMutation({
    mutationFn: () => employeesApi.activate(emp.sipId),
    onSuccess: () => {
      invalidate();
      toast(`${emp.name} is now active`);
    },
    onError: (e) => toast(e.message, 'bad'),
  });
  const deactivate = useMutation({
    mutationFn: (reason: string) => employeesApi.deactivate(emp.sipId, reason, lastDay || null),
    onSuccess: () => {
      invalidate();
      setDeactivating(false);
      toast(`${emp.name} deactivated`);
    },
  });
  const reactivate = useMutation({
    mutationFn: () => employeesApi.reactivate(emp.sipId),
    onSuccess: (res) => {
      invalidate();
      setReactivating(false);
      toast(res.status === 'active' ? `${emp.name} is active again` : `${emp.name} reactivated as pending: documents missing`);
    },
  });

  const blocked = emp.blockers.length > 0;
  const tabs: Array<{ value: Tab; label: string; count?: number }> = [
    { value: 'details', label: 'Details' },
    { value: 'documents', label: 'Documents', count: emp.documents.length },
    ...(showSalary ? [{ value: 'salary' as Tab, label: 'Salary' }] : []),
    { value: 'leave', label: 'Leave' },
    ...(showAttendance ? [{ value: 'attendance' as Tab, label: 'Attendance' }] : []),
    ...(showSales ? [{ value: 'sales' as Tab, label: 'Sales' }] : []),
    { value: 'history', label: 'History' },
  ];

  return (
    <div className="rise">
      <div className="mb-8">
        <Link to="/employees" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-3 transition-colors hover:text-ink">
          <ArrowLeft size={14} strokeWidth={1.5} /> Employees
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-4">
            <PersonPhoto
              name={emp.name}
              src={emp.photoStored ? employeesApi.photoUrl(emp.sipId, emp.photoStored) : null}
              onSet={manage ? async (file) => qc.setQueryData(empKeys.detail(emp.sipId), await employeesApi.setPhoto(emp.sipId, file)) : undefined}
              onRemove={async () => qc.setQueryData(empKeys.detail(emp.sipId), await employeesApi.removePhoto(emp.sipId))}
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-[28px] font-medium leading-tight tracking-[-0.01em]">{emp.name}</h1>
                <SipId id={emp.sipId} />
                <StatusTag value={emp.status} text={statusText(emp.status)} />
              </div>
              <p className="mt-1 text-sm text-ink-2">
                {[emp.designationTitle, emp.departmentName].filter(Boolean).join(' · ') || 'No designation or department yet'}
              </p>
            </div>
          </div>
          {manage && (
            <div className="flex flex-wrap items-center gap-2">
              <Link to={`/employees/${emp.sipId}/edit`} className="btn-secondary">
                <Pencil {...ICON} className="text-ink-3" />
                Edit
              </Link>
              <button className="btn-ghost" onClick={() => setChangingSip(true)}>
                Change SIP ID
              </button>
              {emp.status === 'pending' && (
                <button
                  className="btn-primary"
                  disabled={blocked || activate.isPending}
                  title={blocked ? `Missing: ${emp.blockers.join(', ')}` : undefined}
                  onClick={() => activate.mutate()}
                >
                  <Check {...ICON} />
                  Activate
                </button>
              )}
              {emp.status === 'inactive' ? (
                <button className="btn-secondary" onClick={() => setReactivating(true)}>
                  Reactivate
                </button>
              ) : (
                <button className="btn-secondary" onClick={() => setDeactivating(true)}>
                  Deactivate
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <ElsewhereAlert records={emp.elsewhere} subject={{ employeeSipId: emp.sipId }} className="mb-6" />

      {emp.status === 'pending' && (
        <div className="card mb-6 flex flex-wrap items-start gap-4 border-warn/30 bg-warn-soft/40 px-5 py-4">
          <AlertTriangle {...ICON} className="mt-0.5 shrink-0 text-warn" />
          <div className="min-w-0 flex-1">
            {blocked ? (
              <>
                <p className="text-sm font-medium">Can't go active yet</p>
                <p className="mt-0.5 text-sm text-ink-2">
                  Missing {emp.blockers.join(', ')}. Pending employees are left out of payroll until these are on file.
                </p>
              </>
            ) : (
              <>
                <p className="text-sm font-medium">Ready to activate</p>
                <p className="mt-0.5 text-sm text-ink-2">CNIC number, CNIC copy and signed contract are on file.</p>
              </>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {docsManage &&
              emp.blockers
                .filter((b) => BLOCKER_DOC[b])
                .map((b) => (
                  <QuickUploadButton key={b} sipId={emp.sipId} type={BLOCKER_DOC[b]}>
                    Upload {b}
                  </QuickUploadButton>
                ))}
            {manage && emp.blockers.includes('CNIC number') && (
              <Link to={`/employees/${emp.sipId}/edit`} className="btn-secondary btn-sm">
                Add CNIC number
              </Link>
            )}
          </div>
        </div>
      )}

      {emp.status === 'inactive' && (
        <div className="card mb-6 px-5 py-4 text-sm text-ink-2">
          Inactive since {dateTime(emp.deactivatedAt)}. The record is kept for payroll and leave history; see History for the reason.
        </div>
      )}

      <Tabs tabs={tabs} value={tab} onChange={setTab} />

      {tab === 'details' && <Details emp={emp} />}

      {tab === 'documents' && (
        <Card>
          <CardHead
            title="Documents"
            meta="CNIC copy and signed contract are required before the record can go active"
            actions={
              docsManage && (
                <div className="flex items-center gap-2">
                  {manage && (
                    <ReadDocumentsButton
                      className="btn-secondary btn-sm"
                      path={`/scan/employees/${encodeURIComponent(emp.sipId)}`}
                      apply={async (values) => {
                        await employeesApi.update(emp.sipId, values);
                        await qc.invalidateQueries({ queryKey: empKeys.detail(emp.sipId) });
                      }}
                      setPhoto={async (file) => qc.setQueryData(empKeys.detail(emp.sipId), await employeesApi.setPhoto(emp.sipId, file))}
                    />
                  )}
                  <button className="btn-secondary btn-sm" onClick={() => setUploading(true)}>
                    <Upload {...ICON} className="text-ink-3" />
                    Upload
                  </button>
                </div>
              )
            }
          />
          <DocumentList
            sipId={emp.sipId}
            documents={emp.documents}
            required={emp.requiredDocuments}
            canManage={docsManage}
            employeeActive={emp.status === 'active'}
          />
        </Card>
      )}

      {tab === 'salary' && showSalary && (
        <Card className="p-5">
          <EmployeeSalaryPanel sipId={emp.sipId} />
        </Card>
      )}

      {tab === 'leave' && (
        <Card className="p-5">
          <EmployeeLeavePanel sipId={emp.sipId} />
        </Card>
      )}

      {tab === 'attendance' && showAttendance && (
        <Card className="p-5">
          <AttendancePanel sipId={emp.sipId} />
        </Card>
      )}

      {tab === 'sales' && showSales && (
        <Card className="p-5">
          <SalesPanel sipId={emp.sipId} />
        </Card>
      )}

      {tab === 'history' && <HistoryTimeline sipId={emp.sipId} />}

      {changingSip && <ChangeSipIdModal emp={emp} onClose={() => setChangingSip(false)} />}

      <UploadDocumentModal
        open={uploading}
        onClose={() => setUploading(false)}
        sipId={emp.sipId}
        employeeName={emp.name}
        defaultType={(emp.blockers.map((b) => BLOCKER_DOC[b]).find(Boolean) as DocumentType | undefined) ?? 'other'}
      />

      <ReasonModal
        open={deactivating}
        title={`Deactivate ${emp.name}`}
        body={
          <>
            {emp.name} leaves payroll and leave from {lastDay ? 'the day after the last working day' : 'today'}. Nothing is deleted and the record can be
            reactivated.
            {emp.directReports.filter((r) => r.status === 'active').length > 0 &&
              ` ${emp.directReports.filter((r) => r.status === 'active').length} people report to them; pick a new manager for them afterwards.`}
          </>
        }
        extra={
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-ink-2">Last working day</span>
            <input type="date" className="input" max={new Date().toISOString().slice(0, 10)} value={lastDay} onChange={(e) => setLastDay(e.target.value)} />
            <span className="mt-1 block text-xs text-ink-3">Leave empty when it is today. Payroll pays nothing after this day</span>
          </label>
        }
        confirmLabel="Deactivate"
        busy={deactivate.isPending}
        error={deactivate.error?.message}
        onClose={() => {
          setDeactivating(false);
          setLastDay('');
          deactivate.reset();
        }}
        onConfirm={(reason) => deactivate.mutate(reason)}
      />

      <ConfirmModal
        open={reactivating}
        title={`Reactivate ${emp.name}`}
        body={
          emp.blockers.length > 0
            ? `Required items are missing (${emp.blockers.join(', ')}), so the record returns as pending activation.`
            : 'The record returns to active and is included in the next payroll run.'
        }
        confirmLabel="Reactivate"
        busy={reactivate.isPending}
        onClose={() => {
          setReactivating(false);
          reactivate.reset();
        }}
        onConfirm={() => reactivate.mutate()}
      >
        <div className="mt-3">
          <FormError message={reactivate.error?.message} />
        </div>
      </ConfirmModal>
    </div>
  );
}

function Details({ emp }: { emp: EmployeeDetail }) {
  const address = [emp.address1, emp.address2, emp.city, emp.state, emp.postalCode, emp.country].filter(Boolean).join(', ');
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <div className="space-y-4 xl:col-span-2">
        <Card>
          <CardHead title="Identity" />
          <div className="px-5 pb-5">
            <DetailList
              items={[
                { label: 'First name', value: emp.firstName },
                { label: 'Middle initial', value: emp.middleInitial },
                { label: 'Last name', value: emp.lastName },
                { label: 'Gender', value: emp.gender ? label(emp.gender) : null },
                ...(emp.sensitiveVisible
                  ? [
                      { label: 'CNIC', value: emp.cnic, mono: true },
                      { label: 'Date of birth', value: emp.dateOfBirth ? date(emp.dateOfBirth) : null },
                    ]
                  : []),
              ]}
              cols={3}
            />
          </div>
        </Card>
        <Card>
          <CardHead title="Contact and address" />
          <div className="px-5 pb-5">
            <DetailList
              items={[
                { label: 'Email', value: emp.email },
                { label: 'Phone', value: emp.phone, mono: true },
                { label: 'Alternate phone', value: emp.altPhone, mono: true },
                { label: 'Address', value: address || null },
              ]}
            />
          </div>
        </Card>
        <Card>
          <CardHead title="Employment" />
          <div className="px-5 pb-5">
            <DetailList
              cols={3}
              items={[
                { label: 'Department', value: emp.departmentName },
                { label: 'Designation', value: emp.designationTitle },
                {
                  label: 'Manager',
                  value: emp.managerSipId ? (
                    <span className="inline-flex items-center gap-2">
                      {emp.managerName} <SipId id={emp.managerSipId} to={`/employees/${emp.managerSipId}`} />
                    </span>
                  ) : null,
                },
                { label: 'Sitting plan', value: emp.sittingPlan },
                { label: 'Employment status', value: <StatusTag value={emp.employmentStatus} /> },
                { label: 'Joining date', value: date(emp.dateOfJoining) },
                { label: 'Status', value: <StatusTag value={emp.status} text={statusText(emp.status)} /> },
              ]}
            />
          </div>
        </Card>
        <JobDescription designationId={emp.designationId} />
        {emp.sensitiveVisible && (
          <Card>
            <CardHead title="Bank" meta="Where salary is paid" />
            <div className="px-5 pb-5">
              <DetailList
                items={[
                  { label: 'Bank', value: emp.bankName },
                  { label: 'Account number', value: emp.accountNo, mono: true },
                ]}
              />
            </div>
          </Card>
        )}
        {emp.remarks && (
          <Card>
            <CardHead title="Remarks" />
            <p className="whitespace-pre-line px-5 pb-5 text-sm text-ink-2">{emp.remarks}</p>
          </Card>
        )}
      </div>

      <div className="space-y-4">
        <Card>
          <CardHead title="Record" />
          <div className="px-5 pb-5">
            <DetailList
              cols={2}
              items={[
                { label: 'SIP ID', value: <SipId id={emp.sipId} /> },
                { label: 'Added', value: date(emp.createdAt.slice(0, 10)) },
                {
                  label: 'Came from',
                  value: emp.sourceCandidateId ? (
                    <Link className="transition-colors hover:text-brand" to={`/recruitment/candidates/${emp.sourceCandidateId}`}>
                      Candidate #{emp.sourceCandidateId}
                    </Link>
                  ) : (
                    'Added directly'
                  ),
                },
                { label: 'Sign-in account', value: emp.linkedUser ? emp.linkedUser.email : 'None' },
              ]}
            />
          </div>
        </Card>
        <Card>
          <CardHead title="Direct reports" meta={emp.directReports.length ? undefined : 'Nobody reports to this person'} />
          {emp.directReports.length > 0 && (
            <ul className="divide-y divide-line border-t border-line">
              {emp.directReports.map((r) => (
                <li key={r.sipId} className="flex items-center gap-2 px-5 py-3">
                  <Link to={`/employees/${r.sipId}`} className="truncate text-sm transition-colors hover:text-brand">
                    {r.name}
                  </Link>
                  <SipId id={r.sipId} />
                  <span className="ml-auto">
                    <StatusTag value={r.status} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <ConnectedAccounts sipId={emp.sipId} />
      </div>
    </div>
  );
}

/** A different SIP ID, e.g. the person's VICIdial user. Everything that points at them follows. */
function ChangeSipIdModal({ emp, onClose }: { emp: EmployeeDetail; onClose: () => void }) {
  const invalidate = useInvalidateEmployees();
  const navigate = useNavigate();
  const [value, setValue] = useState(emp.sipId);
  const m = useMutation({
    mutationFn: () => employeesApi.changeSipId(emp.sipId, value.trim()),
    onSuccess: (next) => {
      invalidate();
      toast(`SIP ID changed to ${next.sipId}`);
      navigate(`/employees/${next.sipId}`, { replace: true });
      onClose();
    },
  });
  const valid = /^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/.test(value.trim()) && value.trim() !== emp.sipId;
  return (
    <Modal
      open
      title="Change SIP ID"
      onClose={onClose}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={!valid || m.isPending} onClick={() => m.mutate()}>
            Change SIP ID
          </button>
        </>
      }
    >
      <p className="text-sm text-ink-2">
        Salary, leave, payslips, sales, documents and linked accounts move to the new SIP ID with {emp.name}. Use their VICIdial user so the dialer finds them without a link.
      </p>
      <div className="mt-4">
        <Field label="New SIP ID" hint="Letters, digits, dot, dash or underscore, e.g. WTI1002">
          <input className="input num" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        </Field>
      </div>
      <FormError message={m.error?.message} />
    </Modal>
  );
}
