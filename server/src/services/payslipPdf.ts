/**
 * Payslip PDFs are generated on request from the payslip records and never
 * stored: the database already holds every figure (payslip, lines, frozen
 * snapshot), so a PDF is just a rendering of them. Re-downloading the same
 * payslip always gives the same figures.
 *
 * Layout follows the app's payslip view: a ruled ledger with A + B − C and a
 * double rule under the net. Built-in Helvetica keeps the file small (no
 * embedded fonts); only WinAnsi characters are used.
 */
import PDFDocument from 'pdfkit';

export interface PayslipPdfData {
  periodMonth: string;
  runStatus: string;
  paidAt: Date | string | null;
  sipId: string;
  company: string;
  /** the company logo as a PNG data URL, drawn above the company name */
  logo?: string | null;
  name: string;
  departmentName: string | null;
  designationTitle: string | null;
  employmentStatus: string;
  dateOfJoining: string;
  bankName: string | null;
  accountNo: string | null;
  cnic: string | null;
  basis: 'calendar' | 'working';
  daysOfMonth: number;
  periods: Array<{ from: string; to: string; monthlyGross: number; paidDays: number }>;
  currentSalaryDays: number;
  newSalaryDays: number;
  notJoinedDays: number;
  unpaidDays: number;
  grossA: number;
  totalAdditionsB: number;
  totalDeductionsC: number;
  netTotal: number;
  lines: Array<{ section: 'A' | 'B' | 'C'; component: string; amount: number }>;
  /** every standard line, also at zero; drawn in place of `lines` when given */
  fullLines?: Array<{ section: 'A' | 'B' | 'C'; component: string; amount: number }>;
  attendance?: { absent: number; halfDays: number; lates: number; days: number; amount: number; leaveDays: number; earlyLeft?: number; leave?: number; total?: number; adjusted?: number } | null;
  tax?: { taxable: number | null; medicalExempt: number; withheld: number; working: { expectedYear: number; taxForYear: number; taxSoFar: number; monthsLeft: number } | null } | null;
  sales?: { closer: number; fronter: number; closerIncentive: number; fronterIncentive: number } | null;
  loan?: { balanceBefore: number; deducted: number; balanceAfter: number; installment: number; given: Array<{ type: string; amount: number; date: string; note: string | null }> } | null;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT = MONTHS.map((m) => m.slice(0, 3));

const INK = '#171717';
const INK2 = '#525252';
const INK3 = '#737373';
const LINE = '#e5e5e5';
const BRAND = '#3B4A9F';

const pkr = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 0 });
const money = (n: number) => pkr.format(Math.round(n));
// quarter days are real figures here (a late is 0.25 of a day): 7.25, not 7.3
const num = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));
const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const day = (iso: string) => `${SHORT[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`;
const dayShort = (iso: string) => `${SHORT[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;
const label = (v: string) => (v ? v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, ' ') : '-');

/** Amount in words, Pakistani style (thousand, lakh, crore). */
export function amountInWords(n: number): string {
  const ones = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  const two = (x: number) => (x < 20 ? ones[x] : `${tens[Math.floor(x / 10)]}${x % 10 ? `-${ones[x % 10]}` : ''}`);
  const three = (x: number) => [x >= 100 ? `${ones[Math.floor(x / 100)]} hundred` : '', two(x % 100)].filter(Boolean).join(' ');
  let v = Math.round(Math.abs(n));
  if (v === 0) return 'Zero rupees';
  const parts: string[] = [];
  const crore = Math.floor(v / 10_000_000);
  v %= 10_000_000;
  const lakh = Math.floor(v / 100_000);
  v %= 100_000;
  const thousand = Math.floor(v / 1000);
  v %= 1000;
  if (crore) parts.push(`${three(crore)} crore`);
  if (lakh) parts.push(`${two(lakh)} lakh`);
  if (thousand) parts.push(`${two(thousand)} thousand`);
  if (v) parts.push(three(v));
  const s = parts.join(' ');
  return `${s.charAt(0).toUpperCase()}${s.slice(1)} rupees only`;
}

function drawPayslip(doc: PDFKit.PDFDocument, p: PayslipPdfData): void {
  const L = 56;
  const R = doc.page.width - 56;
  const W = R - L;
  let y = 44;

  const text = (s: string, x: number, yy: number, o: { size?: number; color?: string; font?: string; width?: number; align?: 'left' | 'right' | 'center' } = {}) => {
    doc
      .font(o.font ?? 'Helvetica')
      .fontSize(o.size ?? 9)
      .fillColor(o.color ?? INK)
      .text(s, x, yy, { width: o.width, align: o.align ?? 'left', lineBreak: false });
  };
  const rule = (yy: number, color = LINE, w = 0.75) => doc.moveTo(L, yy).lineTo(R, yy).lineWidth(w).strokeColor(color).stroke();

  // header: the logo, when the company has one, sits above its name
  if (p.logo) {
    try {
      const png = Buffer.from(p.logo.slice(p.logo.indexOf(',') + 1), 'base64');
      // a PNG states its size in its header
      const w = png.readUInt32BE(16);
      const h = png.readUInt32BE(20);
      const scale = Math.min(150 / w, 34 / h, 1);
      doc.image(png, L, y - 8, { width: w * scale });
      y += h * scale - 2;
    } catch {
      // a logo that cannot be drawn must not stop the payslip
    }
  }
  text(p.company, L, y, { size: 15, font: 'Helvetica-Bold' });
  text(`Payslip for ${monthLabel(p.periodMonth)}`, L, y + 21, { size: 10, color: INK2 });
  const status = p.runStatus === 'paid' ? 'Paid' : p.runStatus === 'approved' ? 'Approved' : 'Draft';
  text(status, R - 160, y + 2, { size: 9, color: p.runStatus === 'draft' ? '#9A5B0B' : BRAND, width: 160, align: 'right', font: 'Helvetica-Bold' });
  if (p.paidAt) {
    const d = typeof p.paidAt === 'string' ? p.paidAt.slice(0, 10) : p.paidAt.toISOString().slice(0, 10);
    text(`Paid ${day(d)}`, R - 160, y + 21, { size: 9, color: INK3, width: 160, align: 'right' });
  }
  y += 48;
  rule(y);
  y += 16;

  // employee details, three columns
  const fields: Array<[string, string]> = [
    ['Employee', p.name],
    ['SIP ID', p.sipId],
    ['Designation', p.designationTitle ?? '-'],
    ['Department', p.departmentName ?? '-'],
    ['Employment', label(p.employmentStatus)],
    ['Joined', day(p.dateOfJoining)],
    ...(p.cnic ? ([['CNIC', p.cnic]] as Array<[string, string]>) : []),
    ['Bank', p.bankName ?? '-'],
    ['Account', p.accountNo ?? '-'],
  ];
  const colW = W / 3;
  fields.forEach(([k, v], i) => {
    const cx = L + (i % 3) * colW;
    const cy = y + Math.floor(i / 3) * 28;
    text(k, cx, cy, { size: 8, color: INK3 });
    text(v, cx, cy + 11, { size: 9.5, width: colW - 12, font: ['SIP ID', 'CNIC', 'Account'].includes(k) ? 'Courier' : 'Helvetica' });
  });
  y += Math.ceil(fields.length / 3) * 28 + 6;
  rule(y);
  y += 12;

  // days
  const paid = p.currentSalaryDays + p.newSalaryDays;
  const dayCols: Array<[string, string]> = [
    [p.basis === 'working' ? 'Working days' : 'Days in month', num(p.daysOfMonth)],
    ['Paid days', num(paid)],
    ['Unpaid leave', num(p.unpaidDays)],
    ['Before joining', num(p.notJoinedDays)],
  ];
  dayCols.forEach(([k, v], i) => {
    const cx = L + i * (W / 4);
    text(k, cx, y, { size: 8, color: INK3 });
    text(v, cx, y + 11, { size: 9.5, font: 'Courier' });
  });
  y += 28;

  // rate periods: the monthly gross each part of the month was paid at
  if (p.periods.length > 0) {
    rule(y);
    y += 12;
    text('Rate periods', L, y, { size: 8, color: INK3 });
    y += 14;
    for (const per of p.periods) {
      text(`${dayShort(per.from)} - ${dayShort(per.to)}`, L, y, { size: 9 });
      text(`${money(per.monthlyGross)} a month`, L + 200, y, { size: 9, color: INK2 });
      text(`${num(per.paidDays)} paid days`, R - 120, y, { size: 9, width: 120, align: 'right', font: 'Courier' });
      y += 15;
    }
    y += 2;
  }
  rule(y);
  y += 14;

  // ledger: A and B on the left, C on the right
  const half = (W - 32) / 2;
  const section = (key: 'A' | 'B' | 'C', title: string, sign: string, total: number, x: number, startY: number) => {
    let yy = startY;
    text(key, x, yy + 1, { size: 8, color: INK3, font: 'Courier' });
    text(title, x + 16, yy, { size: 10, font: 'Helvetica-Bold' });
    text(`${sign}${money(total)}`, x, yy, { size: 10, width: half, align: 'right', font: 'Courier-Bold' });
    yy += 16;
    doc.moveTo(x, yy).lineTo(x + half, yy).lineWidth(0.5).strokeColor(LINE).stroke();
    yy += 7;
    const items = (p.fullLines ?? p.lines).filter((l) => l.section === key);
    if (items.length === 0) {
      text(key === 'B' ? 'No additions' : 'None', x + 16, yy, { size: 9, color: INK3 });
      yy += 14;
    }
    for (const l of items) {
      text(l.component, x + 16, yy, { size: 9, color: INK2, width: half - 110 });
      text(money(l.amount), x, yy, { size: 9, width: half, align: 'right', font: 'Courier' });
      yy += 13;
    }
    return yy + 8;
  };
  const leftEnd = section('B', 'Additions', '+ ', p.totalAdditionsB, L, section('A', 'Gross earned', '', p.grossA, L, y));
  const rightEnd = section('C', 'Deductions', '- ', p.totalDeductionsC, L + half + 32, y);
  y = Math.max(leftEnd, rightEnd) + 2;

  // the rest can run past the page on a payslip with many lines: carry on overleaf
  const bottom = doc.page.height - 66;
  const room = (h: number) => {
    if (y + h <= bottom) return;
    doc.addPage();
    y = 44;
  };
  /** A titled row of figures in equal columns. */
  const strip = (title: string, cols: Array<[string, string]>, notes: string[] = []) => {
    room(44 + notes.length * 12);
    rule(y);
    y += 8;
    text(title, L, y, { size: 8, color: INK3, font: 'Helvetica-Bold' });
    y += 11;
    for (const n of notes) {
      text(n, L, y, { size: 8.5, color: INK2, width: W });
      y += 12;
    }
    const cw = W / cols.length;
    cols.forEach(([t, v], i) => {
      const x = L + cw * i;
      text(t, x, y, { size: 7.5, color: INK3, width: cw - 6 });
      text(v, x, y + 10, { size: 9.5, font: 'Courier-Bold', width: cw - 6 });
    });
    y += 25;
  };
  const dash = '-';

  // attendance: what was missed, what paid leave covered and what it cost
  const at = p.attendance;
  strip('Attendance', [
    ['Absent days', at ? num(at.absent) : dash],
    ['Half days', at ? num(at.halfDays) : dash],
    ['Late arrivals', at ? num(at.lates) : dash],
    ['Left early', at ? num(at.earlyLeft ?? 0) : dash],
    ...(at?.adjusted != null
      ? ([
          ['Leave days', num(at.leave ?? 0)],
          ['Total', num(at.total ?? 0)],
          ['Adjusted', num(at.adjusted)],
        ] as Array<[string, string]>)
      : ([['From paid leave', at ? num(at.leaveDays) : dash]] as Array<[string, string]>)),
    [at?.adjusted != null ? 'Days cut' : 'Days of pay cut', at ? num(at.days) : dash],
    ['Amount cut', at ? money(at.amount) : dash],
  ]);

  // tax: the pay it was worked on and, on the yearly method, the working
  const tx = p.tax;
  if (tx) {
    const w = tx.working;
    strip('Income tax', [
      ['Taxable this month', tx.taxable === null ? dash : money(tx.taxable)],
      ['Tax-free medical', money(tx.medicalExempt)],
      ['Expected for year', w ? money(w.expectedYear) : dash],
      ['Tax for the year', w ? money(w.taxForYear) : dash],
      ['Cut before', w ? money(w.taxSoFar) : dash],
      ['Tax this month', money(tx.withheld)],
    ]);
  }

  // sales and the incentive they earned
  const sl = p.sales;
  strip('Sales this month', [
    ['Sales closed', String(sl?.closer ?? 0)],
    ['Closer incentive', money(sl?.closerIncentive ?? 0)],
    ['Transfers sold', String(sl?.fronter ?? 0)],
    ['Fronter incentive', money(sl?.fronterIncentive ?? 0)],
  ]);

  // loan or advance: what was owed, what this payslip takes, what is left
  strip(
    'Loan / advance',
    [
      ['Owed before', money(p.loan?.balanceBefore ?? 0)],
      ['Monthly installment', money(p.loan?.installment ?? 0)],
      ['Taken this month', money(p.loan?.deducted ?? 0)],
      ['Still owed', money(p.loan?.balanceAfter ?? 0)],
    ],
    (p.loan?.given ?? []).slice(0, 2).map((g) => `${label(g.type)} of PKR ${money(g.amount)} given on ${day(g.date)}${g.note ? ` (${g.note})` : ''}`),
  );

  room(64);
  // net with a double rule, like the bottom of a salary sheet
  rule(y, '#bdbdbd', 0.75);
  rule(y + 2.5, '#bdbdbd', 0.75);
  y += 11;
  text('=', L, y + 2, { size: 9, color: INK3, font: 'Courier' });
  text('Net pay, PKR', L + 16, y, { size: 12, font: 'Helvetica-Bold' });
  text(money(p.netTotal), L, y - 1, { size: 14, width: W, align: 'right', font: 'Courier-Bold', color: BRAND });
  y += 19;
  text(amountInWords(p.netTotal), L + 16, y, { size: 9, color: INK2 });
  y += 13;
  rule(y, '#bdbdbd', 0.75);
  rule(y + 2.5, '#bdbdbd', 0.75);
  y += 12;
  text(`A + B - C = ${money(p.grossA)} + ${money(p.totalAdditionsB)} - ${money(p.totalDeductionsC)} = ${money(p.netTotal)}`, L, y, { size: 8.5, color: INK3, font: 'Courier' });

  // footer
  const fy = doc.page.height - 56;
  doc.moveTo(L, fy - 10).lineTo(R, fy - 10).lineWidth(0.5).strokeColor(LINE).stroke();
  text('This is a system-generated payslip. Signature and stamp are not required.', L, fy, { size: 7.5, color: INK3 });
  text(`${p.company} HRMS`, R - 200, fy, { size: 7.5, color: INK3, width: 200, align: 'right' });
}

/** One PDF with a page per payslip. */
export function renderPayslipsPdf(slips: PayslipPdfData[], title: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 0,
      compress: true,
      autoFirstPage: false,
      info: { Title: title, Author: slips[0]?.company ?? 'HRMS', Creator: 'WaveTech HRMS' },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    for (const s of slips) {
      doc.addPage();
      drawPayslip(doc, s);
    }
    doc.end();
  });
}
