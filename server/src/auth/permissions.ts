/**
 * Flat permission catalogue. Roles carry arrays of these strings; '*' grants
 * everything. Checks always happen server-side; the UI only hides what the
 * server would refuse anyway.
 *
 * Self-service (own profile, own payslips, own leave) needs no permission:
 * any signed-in user whose account is linked to an employee (users.sip_id)
 * can reach the /me endpoints for that one record.
 */
export const PERMISSIONS = [
  'dashboard.view',
  'recruitment.view',
  'recruitment.manage',
  /** every employee record */
  'employees.view',
  /** only the people who report to the signed-in manager */
  'team.view',
  'employees.manage',
  /** CNIC, bank account, date of birth */
  'employees.sensitive',
  'documents.manage',
  /** the full record and documents another company holds on a person being looked at here */
  'employees.elsewhere',
  'payroll.view',
  'payroll.manage',
  'payroll.approve',
  'leave.view',
  /** approve or reject anyone's leave */
  'leave.approve',
  /** approve or reject the leave of one's own reports */
  'leave.approve.team',
  /** leave types, balance adjustments, accrual runs */
  'leave.manage',
  'users.manage',
  'audit.view',
  'settings.manage',
  /** API keys, webhooks and the event stream for other systems */
  'integrations.manage',
  /** other systems (e.g. VICIdial) report figures per employee: QA scores, hours */
  'metrics.write',
  /** every sale and incentive; team.view holders see their reports' */
  'sales.view',
  /** record and void sales by hand, set the incentive slabs */
  'sales.manage',
  /** other systems (e.g. VICIdial) report sales */
  'sales.write',
  /** everyone's attendance; team.view holders see their reports' */
  'attendance.view',
  /** set days by hand, attendance rules */
  'attendance.manage',
  /** other systems (e.g. the QA platform) report attendance from dialer calls */
  'attendance.write',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PRESETS: Record<string, { label: string; description: string; permissions: string[] }> = {
  admin: {
    label: 'HR admin',
    description: 'Full access to every module, users and settings',
    permissions: ['*'],
  },
  recruiter: {
    label: 'Recruiter',
    description: 'Runs the hiring pipeline; reads the staff register',
    permissions: ['dashboard.view', 'recruitment.view', 'recruitment.manage', 'employees.view'],
  },
  interviewer: {
    label: 'Interviewer',
    description: 'Sees candidates and their own interviews; records the outcome, sets the salary to offer or rejects',
    permissions: ['recruitment.view'],
  },
  finance: {
    label: 'Payroll and finance',
    description: 'Runs and approves payroll; reads staff and leave',
    permissions: [
      'dashboard.view',
      'employees.view',
      'employees.sensitive',
      'payroll.view',
      'payroll.manage',
      'payroll.approve',
      'leave.view',
      'sales.view',
      'attendance.view',
    ],
  },
  sales: {
    label: 'Sales operations',
    description: 'Records sales and sets incentive slabs; reads the staff register',
    permissions: ['dashboard.view', 'employees.view', 'sales.view', 'sales.manage'],
  },
  manager: {
    label: 'Manager',
    description: 'Sees their own team and approves its leave',
    permissions: ['dashboard.view', 'team.view', 'leave.approve.team'],
  },
  employee: {
    label: 'Employee',
    description: 'Self-service: own profile, payslips and leave',
    permissions: [],
  },
};

export function hasPermission(granted: string[], needed: Permission): boolean {
  return granted.includes('*') || granted.includes(needed);
}
