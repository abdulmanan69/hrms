/**
 * Ready-made messages HR sends a candidate at each step: the interview time,
 * the offer with its signing link, the rejection, and the welcome after hiring.
 *
 * Each has built-in wording. A recruiter can replace it with the company's own
 * standard wording (a template with {placeholders}, saved per company), and
 * anyone can still change the words of one message before copying it.
 */
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, MessageCircle, Pencil } from 'lucide-react';
import type { Mode } from '../../api/recruitment';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { money } from '../../lib/format';
import { ICON, toast } from '../../components/ui';

const WHEN = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
const first = (name: string) => name.trim().split(/\s+/)[0] || name;
const dayOf = (iso: string) => WHEN.format(new Date(`${iso}T12:00:00`));

export type MessageKind = 'interview' | 'offer' | 'rejection' | 'hire';
export type MessageTemplates = Record<MessageKind, string>;
/** A ready-made message: which one it is, the facts it carries, and its built-in wording. */
export type Message = { kind: MessageKind; vars: Record<string, string>; text: string };

const PLACEHOLDERS: Record<MessageKind, Array<{ key: string; label: string }>> = {
  interview: [
    { key: 'name', label: 'First name' },
    { key: 'fullName', label: 'Full name' },
    { key: 'position', label: 'Position' },
    { key: 'company', label: 'Company' },
    { key: 'date', label: 'Interview date' },
    { key: 'time', label: 'Interview time' },
    { key: 'mode', label: 'How it is held' },
  ],
  offer: [
    { key: 'name', label: 'First name' },
    { key: 'fullName', label: 'Full name' },
    { key: 'position', label: 'Position' },
    { key: 'company', label: 'Company' },
    { key: 'amount', label: 'Salary amount' },
    { key: 'joiningDate', label: 'Joining date' },
    { key: 'training', label: 'Training dates' },
    { key: 'link', label: 'Signing link' },
  ],
  rejection: [
    { key: 'name', label: 'First name' },
    { key: 'fullName', label: 'Full name' },
    { key: 'position', label: 'Position' },
    { key: 'company', label: 'Company' },
  ],
  hire: [
    { key: 'name', label: 'First name' },
    { key: 'fullName', label: 'Full name' },
    { key: 'position', label: 'Designation' },
    { key: 'company', label: 'Company' },
    { key: 'joiningDate', label: 'Joining date' },
  ],
};

/** The built-in wording written as a template: what the editor starts from. */
const BUILT_IN: MessageTemplates = {
  interview:
    'Dear {name},\n\nYour interview for {position} at {company} is on {date} at {time}.\nIt will be {mode}.\n\nPlease reply to confirm that you will attend.\n\n{company} HR',
  offer:
    'Dear {name},\n\nCongratulations. {company} is pleased to offer you the position of {position} at a monthly salary of PKR {amount}, joining on {joiningDate}.\nYour training is {training}.\n\nOpen this link to read your offer and sign it to accept. Keep your CNIC with you: the page asks for a photo of its front and back.\n{link}\n\n{company} HR',
  rejection:
    'Dear {name},\n\nThank you for your time and for your interest in the {position} position at {company}.\nAfter careful consideration, we will not be moving forward with your application this time.\n\nWe wish you the best for the future.\n\n{company} HR',
  hire:
    'Dear {name},\n\nWelcome to {company}. You are joining us as {position} on {joiningDate}.\n\nOn your first day please bring your original CNIC with a copy, your educational documents and two passport-size photos.\n\n{company} HR',
};

/** What a placeholder says when this candidate has no value for it. */
const WHEN_EMPTY: Record<string, string> = { position: 'the position', joiningDate: 'a date we will confirm', training: 'on dates we will confirm' };

function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in vars ? vars[key] || WHEN_EMPTY[key] || '' : whole));
}

export function interviewMessage(p: { name: string; position: string | null; company: string; scheduledAt: string; mode: Mode }): Message {
  const at = new Date(p.scheduledAt);
  const how = p.mode === 'in_person' ? 'in person at our office' : p.mode === 'phone' ? 'by phone call; please keep your phone on' : 'online; we will send you the meeting link';
  const text = [
    `Dear ${first(p.name)},`,
    '',
    `Your interview${p.position ? ` for ${p.position}` : ''} at ${p.company} is on ${WHEN.format(at)} at ${TIME.format(at)}.`,
    `It will be ${how}.`,
    '',
    'Please reply to confirm that you will attend.',
    '',
    `${p.company} HR`,
  ].join('\n');
  return {
    kind: 'interview',
    text,
    vars: { name: first(p.name), fullName: p.name, position: p.position ?? '', company: p.company, date: WHEN.format(at), time: TIME.format(at), mode: how },
  };
}

export function offerMessage(p: {
  name: string;
  position: string;
  company: string;
  amount: number;
  joiningDate: string | null;
  trainingStart?: string | null;
  trainingEnd?: string | null;
  stipend?: number | null;
  url: string;
}): Message {
  // 'from Monday, 4 January 2027 to Friday, 8 January 2027', or 'on Monday, 4 January 2027'
  const training = !p.trainingStart ? '' : p.trainingEnd && p.trainingEnd !== p.trainingStart ? `from ${dayOf(p.trainingStart)} to ${dayOf(p.trainingEnd)}` : `on ${dayOf(p.trainingStart)}`;
  const text = [
    `Dear ${first(p.name)},`,
    '',
    `Congratulations. ${p.company} is pleased to offer you the position of ${p.position} at a monthly salary of PKR ${money(p.amount)}${p.joiningDate ? `, joining on ${dayOf(p.joiningDate)}` : ''}.`,
    ...(training ? [`Your training is ${training}${p.stipend ? `, with a stipend of PKR ${money(p.stipend)} a month for that period` : ''}.`] : []),
    '',
    'Open this link to read your offer and sign it to accept. Keep your CNIC with you: the page asks for a photo of its front and back.',
    p.url,
    '',
    `${p.company} HR`,
  ].join('\n');
  return {
    kind: 'offer',
    text,
    vars: {
      name: first(p.name),
      fullName: p.name,
      position: p.position,
      company: p.company,
      amount: money(p.amount),
      joiningDate: p.joiningDate ? dayOf(p.joiningDate) : '',
      training,
      link: p.url,
    },
  };
}

/** For a candidate who was not selected. It carries no link. */
export function rejectionMessage(p: { name: string; position: string | null; company: string }): Message {
  const text = [
    `Dear ${first(p.name)},`,
    '',
    `Thank you for your time and for your interest in ${p.position ? `the ${p.position} position at ${p.company}` : p.company}.`,
    'After careful consideration, we will not be moving forward with your application this time.',
    '',
    'We wish you the best for the future.',
    '',
    `${p.company} HR`,
  ].join('\n');
  return { kind: 'rejection', text, vars: { name: first(p.name), fullName: p.name, position: p.position ?? '', company: p.company } };
}

export function hireMessage(p: { name: string; company: string; designation: string | null; joiningDate: string }): Message {
  const text = [
    `Dear ${first(p.name)},`,
    '',
    `Welcome to ${p.company}. You are joining us${p.designation ? ` as ${p.designation}` : ''} on ${dayOf(p.joiningDate)}.`,
    '',
    'On your first day please bring your original CNIC with a copy, your educational documents and two passport-size photos.',
    '',
    `${p.company} HR`,
  ].join('\n');
  return {
    kind: 'hire',
    text,
    vars: { name: first(p.name), fullName: p.name, position: p.designation ?? '', company: p.company, joiningDate: dayOf(p.joiningDate) },
  };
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

const TEMPLATES_KEY = ['recruitment', 'messages'];
const loadTemplates = () => api<{ templates: MessageTemplates }>('/recruitment/messages');

/**
 * The message, editable, with Copy and (when the phone is a mobile number) Open in WhatsApp.
 * A recruiter also gets "Change standard message": the wording every such message starts from.
 */
export function MessageBox({ text: message, phone, label = 'Message to send' }: { text: Message; phone?: string | null; label?: string }) {
  const { can } = useAuth();
  const saved = useQuery({ queryKey: TEMPLATES_KEY, queryFn: loadTemplates, staleTime: 60_000 });
  const template = saved.data?.templates[message.kind] ?? '';
  const text = template ? fill(template, message.vars) : message.text;

  const [value, setValue] = useState(text);
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    setValue(text);
    setCopied(false);
  }, [text]);
  const wa = whatsappNumber(phone);

  if (editing) return <TemplateEditor kind={message.kind} current={template} sample={message.vars} onClose={() => setEditing(false)} />;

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
        {can('recruitment.manage') && (
          <button type="button" className="btn-ghost btn-sm" onClick={() => setEditing(true)}>
            <Pencil {...ICON} size={14} />
            Change standard message
          </button>
        )}
      </div>
      <p className="mt-2 text-xs text-ink-3">
        Changes typed here are for this message only.
        {can('recruitment.manage') && ' Use "Change standard message" to change the wording for every candidate.'}
      </p>
    </div>
  );
}

const TITLES: Record<MessageKind, string> = {
  interview: 'Standard interview message',
  offer: 'Standard offer message',
  rejection: 'Standard rejection message',
  hire: 'Standard welcome message',
};

/** Edits the company's wording for one kind of message, with a live preview for the candidate on screen. */
function TemplateEditor({ kind, current, sample, onClose }: { kind: MessageKind; current: string; sample: Record<string, string>; onClose: () => void }) {
  const qc = useQueryClient();
  const box = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(current || BUILT_IN[kind]);
  const known = PLACEHOLDERS[kind];
  const unknown = [...new Set([...value.matchAll(/\{(\w+)\}/g)].map((x) => x[1]))].filter((k) => !known.some((p) => p.key === k));
  const noLink = kind === 'offer' && !value.includes('{link}');
  const problem = !value.trim()
    ? 'The message is empty'
    : noLink
      ? 'Keep {link} in the message, or the candidate has no way to sign'
      : unknown.length
        ? `Not a known field: ${unknown.map((k) => `{${k}}`).join(', ')}. Use the buttons below`
        : '';

  const save = useMutation({
    mutationFn: (text: string) => api<{ templates: MessageTemplates }>('/recruitment/messages', { method: 'PUT', body: { [kind]: text } }),
    onSuccess: (r, text) => {
      qc.setQueryData(TEMPLATES_KEY, r);
      toast(text ? 'Standard message saved' : 'Back to the original wording');
      onClose();
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not save the message', 'bad'),
  });

  const insert = (key: string) => {
    const el = box.current;
    const token = `{${key}}`;
    const at = el ? el.selectionStart : value.length;
    const end = el ? el.selectionEnd : value.length;
    setValue(value.slice(0, at) + token + value.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  };

  return (
    <div>
      <p className="text-sm font-medium text-ink">{TITLES[kind]}</p>
      <p className="mb-2 mt-0.5 text-xs text-ink-3">
        This wording is used for every candidate. The words in {'{ }'} are filled in for each person: keep them as they are.
      </p>
      <textarea
        ref={box}
        className="input text-[13px] leading-relaxed"
        rows={Math.min(14, value.split('\n').length + 1)}
        value={value}
        maxLength={2000}
        aria-label={TITLES[kind]}
        onChange={(e) => setValue(e.target.value)}
      />
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-ink-3">Insert:</span>
        {known.map((p) => (
          <button
            key={p.key}
            type="button"
            title={`Insert {${p.key}}`}
            className="inline-flex h-6 items-center rounded-md border border-line bg-raised px-2 text-xs text-ink-2 transition-colors hover:bg-brand-soft hover:text-brand-dark"
            onClick={() => insert(p.key)}
          >
            {p.label}
          </button>
        ))}
      </div>
      {problem && <p className="mt-2 text-xs text-bad">{problem}</p>}
      <p className="mb-1 mt-3 text-xs text-ink-3">How it reads for this candidate</p>
      <p className="whitespace-pre-wrap break-words rounded-lg border border-line bg-raised px-3 py-2 text-[13px] leading-relaxed text-ink-2">{fill(value, sample)}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary btn-sm" disabled={!!problem || save.isPending} onClick={() => save.mutate(value.trim())}>
          Save standard message
        </button>
        <button type="button" className="btn-secondary btn-sm" disabled={save.isPending} onClick={onClose}>
          Cancel
        </button>
        {current && (
          <button type="button" className="btn-ghost btn-sm ml-auto" disabled={save.isPending} onClick={() => save.mutate('')}>
            Use the original wording
          </button>
        )}
      </div>
    </div>
  );
}
