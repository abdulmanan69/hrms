import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { renderOfferLetter } from './offerLetterPdf.js';

describe('renderOfferLetter', () => {
  it('makes a PDF with the signature, even when a name has characters Helvetica cannot draw', async () => {
    const signature = await sharp({ create: { width: 300, height: 120, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .png()
      .toBuffer();
    const pdf = await renderOfferLetter({
      company: 'Vertix',
      candidateName: 'Ali Raza علی',
      position: 'Customer support agent',
      amount: 45000,
      joiningDate: '2027-01-04',
      terms: 'First paragraph.\n\nSecond paragraph — with a dash.',
      offeredBy: 'HR Admin',
      offeredOn: '2026-12-12',
      signedName: 'Ali Raza',
      signature,
      signedAt: '12 Dec 2026, 15:04 (Asia/Karachi)',
      signedIp: '203.0.113.9',
      reference: 'C-00012-34',
    });
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(1500);
  });
});
