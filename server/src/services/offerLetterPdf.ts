/**
 * The signed offer letter: what the candidate was offered, the terms they
 * read, and their signature with the time and address it was given from.
 * Made once, when the candidate signs through the offer link, and kept with
 * the candidate's documents. Built-in Helvetica, so only WinAnsi characters.
 */
import PDFDocument from 'pdfkit';
import { amountInWords } from './payslipPdf.js';

export interface OfferLetterData {
  company: string;
  /** PNG of the company logo, drawn above the company name */
  logo?: Buffer | null;
  candidateName: string;
  position: string;
  /** monthly gross, PKR */
  amount: number;
  joiningDate: string | null;
  trainingStart?: string | null;
  trainingEnd?: string | null;
  /** PKR a month during training */
  stipend?: number | null;
  terms: string;
  offeredBy: string | null;
  offeredOn: string;
  signedName: string;
  /** PNG of the drawn signature */
  signature: Buffer;
  /** e.g. '12 Dec 2026, 15:04' in the business time zone */
  signedAt: string;
  signedIp: string | null;
  reference: string;
}

const INK = '#171717';
const INK2 = '#525252';
const INK3 = '#737373';
const LINE = '#e5e5e5';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const day = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const pkr = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 0 });
/** Helvetica cannot draw anything outside Latin-1; such characters become '?' instead of breaking the file. */
const plain = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[^\x09\x0A\x20-\x7E\xA0-\xFF]/g, '?');

export function renderOfferLetter(d: OfferLetterData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 64, bottom: 64, left: 64, right: 64 },
      compress: true,
      info: { Title: `Offer letter, ${plain(d.candidateName)}`, Author: plain(d.company), Creator: 'WaveTech HRMS' },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const L = doc.page.margins.left;
    const W = doc.page.width - L - doc.page.margins.right;
    const rule = () => {
      doc.moveDown(0.8);
      doc.moveTo(L, doc.y).lineTo(L + W, doc.y).lineWidth(0.5).strokeColor(LINE).stroke();
      doc.moveDown(0.8);
    };

    if (d.logo) {
      try {
        // a PNG states its size in its header; the drawn height decides where the text starts
        const w = d.logo.readUInt32BE(16);
        const h = d.logo.readUInt32BE(20);
        const scale = Math.min(180 / w, 56 / h, 1);
        const top = doc.y;
        doc.image(d.logo, L, top, { width: w * scale });
        doc.y = top + h * scale + 12;
      } catch {
        // a logo that cannot be drawn must not stop the candidate from signing
      }
    }
    doc.font('Helvetica-Bold').fontSize(16).fillColor(INK).text(plain(d.company), L, doc.y, { width: W });
    doc.font('Helvetica').fontSize(10).fillColor(INK3).text(`Offer of employment  |  ${day(d.offeredOn)}  |  Ref ${d.reference}`, { width: W });
    rule();

    doc.font('Helvetica').fontSize(11).fillColor(INK).text(`Dear ${plain(d.candidateName)},`, { width: W });
    doc.moveDown(0.6);
    doc.text(`We are pleased to offer you a position with ${plain(d.company)} on the following terms.`, { width: W });
    doc.moveDown(0.9);

    const row = (label: string, value: string, note?: string) => {
      const y = doc.y;
      doc.font('Helvetica').fontSize(10).fillColor(INK3).text(label, L, y, { width: 150 });
      doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text(value, L + 160, y, { width: W - 160 });
      if (note) doc.font('Helvetica').fontSize(9).fillColor(INK2).text(note, L + 160, doc.y + 1, { width: W - 160 });
      doc.moveDown(0.6);
      doc.x = L;
    };
    row('Position', plain(d.position));
    row('Monthly gross salary', `PKR ${pkr.format(d.amount)}`, amountInWords(d.amount));
    row('Joining date', d.joiningDate ? day(d.joiningDate) : 'To be agreed');
    if (d.trainingStart) row('Training', d.trainingEnd && d.trainingEnd !== d.trainingStart ? `${day(d.trainingStart)} to ${day(d.trainingEnd)}` : day(d.trainingStart));
    if (d.trainingStart && d.stipend) row('Stipend during training', `PKR ${pkr.format(d.stipend)} a month`, 'Paid in place of the salary for the training days');
    rule();

    doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text('Terms', L, doc.y, { width: W });
    doc.moveDown(0.4);
    doc.font('Helvetica').fontSize(10).fillColor(INK2).text(plain(d.terms), { width: W, lineGap: 2 });
    if (d.offeredBy) {
      doc.moveDown(0.8);
      doc.fontSize(10).fillColor(INK3).text(`Offered by ${plain(d.offeredBy)} for ${plain(d.company)}`, { width: W });
    }
    rule();

    // the signature block stays together on one page
    if (doc.y > doc.page.height - doc.page.margins.bottom - 190) doc.addPage();
    doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text('Accepted and signed by the candidate', L, doc.y, { width: W });
    doc.moveDown(0.5);
    const top = doc.y;
    doc.image(d.signature, L, top, { fit: [220, 80] });
    doc.moveTo(L, top + 86).lineTo(L + 220, top + 86).lineWidth(0.5).strokeColor(INK3).stroke();
    doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text(plain(d.signedName), L, top + 92, { width: W });
    doc.font('Helvetica').fontSize(9).fillColor(INK3).text(`Signed electronically on ${d.signedAt}${d.signedIp ? ` from ${d.signedIp}` : ''}`, { width: W });
    doc.text('The candidate opened their personal offer link, read this offer, drew the signature above and typed their name to accept it.', { width: W });
    doc.end();
  });
}
