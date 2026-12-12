/**
 * Ready-made messages HR sends a candidate at each step: the interview time,
 * the offer with its signing link, and the welcome after hiring. Each is
 * shown in a box that can be edited before it is copied or opened in WhatsApp.
 */
import { useEffect, useState } from 'react';
import { Check, Copy, MessageCircle } from 'lucide-react';
import type { Mode } from '../../api/recruitment';
import { money } from '../../lib/format';
import { ICON, toast } from '../../components/ui';

const WHEN = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
const DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const first = (name: string) => name.trim().split(/\s+/)[0] || name;
const dayOf = (iso: string) => DAY.format(new Date(`${iso}T12:00:00`));

export function interviewMessage(p: { name: string; position: string | null; company: string; scheduledAt: string; mode: Mode }): string {
  const at = new Date(p.scheduledAt);
  const how = p.mode === 'in_person' ? 'in person at our office' : p.mode === 'phone' ? 'by phone call; please keep your phone on' : 'online; we will send you the meeting link';
  return [
    `Dear ${first(p.name)},`,
    '',
    `Your interview${p.position ? ` for ${p.position}` : ''} at ${p.company} is on ${WHEN.format(at)} at ${TIME.format(at)}.`,
    `It will be ${how}.`,
    '',
    'Please reply to confirm that you will attend.',
    '',
    `${p.company} HR`,
  ].join('\n');
}

export function offerMessage(p: { name: string; position: string; company: string; amount: number; joiningDate: string | null; url: string }): string {
  return [
    `Dear ${first(p.name)},`,
    '',
    `Congratulations. ${p.company} is pleased to offer you the position of ${p.position} at a monthly salary of PKR ${money(p.amount)}${p.joiningDate ? `, joining on ${dayOf(p.joiningDate)}` : ''}.`,
    '',
    'Open this link to read your offer and sign it to accept:',
    p.url,
    '',
    `${p.company} HR`,
  ].join('\n');
}

/** For a candidate who was not selected. It carries no link. */
export function rejectionMessage(p: { name: string; position: string | null; company: string }): string {
  return [
    `Dear ${first(p.name)},`,
    '',
    `Thank you for your time and for your interest in ${p.position ? `the ${p.position} position at ${p.company}` : p.company}.`,
    'After careful consideration, we will not be moving forward with your application this time.',
    '',
    'We wish you the best for the future.',
    '',
    `${p.company} HR`,
  ].join('\n');
}

export function hireMessage(p: { name: string; company: string; designation: string | null; joiningDate: string }): string {
  return [
    `Dear ${first(p.name)},`,
    '',
    `Welcome to ${p.company}. You are joining us${p.designation ? ` as ${p.designation}` : ''} on ${dayOf(p.joiningDate)}.`,
    '',
    'On your first day please bring your original CNIC with a copy, your educational documents and two passport-size photos.',
    '',
    `${p.company} HR`,
  ].join('\n');
}

/** 03001234567 or +92 300 1234567 → 923001234567, the form wa.me takes. Empty when it is not a mobile number we can tell. */
function whatsappNumber(phone: string | null | undefined): string {
  const d = (phone ?? '').replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('0')) return `92${d.slice(1)}`;
  if (d.length === 12 && d.startsWith('92')) return d;
  if (d.length === 10 && d.startsWith('3')) return `92${d}`;
  return '';
}

export async function copyText(text: string, done = 'Message copied'): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
    return true;
  } catch {
    toast('Could not copy. Select the text and copy it by hand', 'bad');
    return false;
  }
}

/** The message, editable, with Copy and (when the phone is a mobile number) Open in WhatsApp. */
export function MessageBox({ text, phone, label = 'Message to send' }: { text: string; phone?: string | null; label?: string }) {
  const [value, setValue] = useState(text);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setValue(text);
    setCopied(false);
  }, [text]);
  const wa = whatsappNumber(phone);
  return (
    <div>
      <p className="mb-1.5 text-sm text-ink-2">{label}</p>
      <textarea
        className="input text-[13px] leading-relaxed"
        rows={Math.min(12, value.split('\n').length + 1)}
        value={value}
        aria-label={label}
        onChange={(e) => {
          setValue(e.target.value);
          setCopied(false);
        }}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary btn-sm" onClick={async () => setCopied(await copyText(value))}>
          {copied ? <Check {...ICON} size={14} /> : <Copy {...ICON} size={14} />}
          {copied ? 'Copied' : 'Copy message'}
        </button>
        {wa && (
          <a className="btn-secondary btn-sm" href={`https://wa.me/${wa}?text=${encodeURIComponent(value)}`} target="_blank" rel="noreferrer">
            <MessageCircle {...ICON} size={14} />
            Open in WhatsApp
          </a>
        )}
        <span className="text-xs text-ink-3">You can change the words before copying</span>
      </div>
    </div>
  );
}
