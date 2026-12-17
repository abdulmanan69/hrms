/**
 * The salary rows a signed offer gives a new employee, when the offer has a
 * training stipend: the stipend for the training period, then the offered
 * salary from the day after training ends.
 *
 * Payroll pays by salary row (one row per rate period), so two rows are all
 * it takes: a month that holds both is paid at each rate for its own days,
 * and the payslip lists the stipend on a line of its own.
 */
import { addDays, type ISODate } from '../lib/dates.js';
import { legacyColumns, splitGross, type AComponent, type StructureComponent } from './salaryComponents.js';

export const STIPEND_KEY = 'stipend';
export const STIPEND_NAME = 'Stipend';

export interface OfferSalaryRow {
  effectiveFrom: ISODate;
  components: StructureComponent[];
  grossSalary: number;
  /** a stipend is not salary: no Provident Fund or EOBI comes off it */
  statutory: boolean;
  note: string;
}

/**
 * Rows for an offer; empty when it has no stipend or no training start (the
 * salary is then entered by HR as before). The stipend starts on the first
 * paid day: the training start, or the joining date when that is earlier.
 * Without a training end there is only the stipend row, and HR adds the
 * salary when the training is over.
 */
export function offerSalaryRows(
  offer: { amount: number; stipend?: number | null; trainingStart?: string | null; trainingEnd?: string | null },
  dateOfJoining: ISODate,
  sectionA: AComponent[],
): OfferSalaryRow[] {
  if (!offer.stipend || offer.stipend <= 0 || !offer.trainingStart) return [];
  const rows: OfferSalaryRow[] = [];
  const end = offer.trainingEnd ?? null;
  // joined after the training was over: there are no training days to pay
  const trainingPaid = !end || dateOfJoining <= end;
  if (trainingPaid) {
    rows.push({
      effectiveFrom: offer.trainingStart < dateOfJoining ? offer.trainingStart : dateOfJoining,
      components: [{ key: STIPEND_KEY, name: STIPEND_NAME, amount: offer.stipend }],
      grossSalary: offer.stipend,
      statutory: false,
      note: `Training stipend from the offer${end ? `, to ${end}` : ''}`,
    });
  }
  if (end) {
    const after = addDays(end, 1);
    rows.push({
      effectiveFrom: trainingPaid ? after : dateOfJoining,
      components: splitGross(offer.amount, sectionA),
      grossSalary: offer.amount,
      statutory: true,
      note: 'Salary from the offer, after training',
    });
  }
  return rows;
}

/** A row as the salary table stores it. */
export function rowValues(r: OfferSalaryRow) {
  return {
    effectiveFrom: r.effectiveFrom,
    ...legacyColumns(r.components),
    grossSalary: r.grossSalary,
    components: r.components,
    pfApplicable: r.statutory,
    eobiApplicable: r.statutory,
    whtApplicable: true,
    note: r.note,
  };
}
