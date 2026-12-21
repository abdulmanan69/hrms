/**
 * Reading a person's documents to fill their record (server: routes/scan.ts).
 * The server reads the CNIC or resume on its own machine and gives the fields
 * it found. Nothing is saved until HR saves the form or presses Apply.
 */
import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ScanText } from 'lucide-react';
import { api, upload } from '../lib/api';
import { date } from '../lib/format';
import { FormError, ICON, Loading, Modal, toast } from './ui';

export type DocField = 'firstName' | 'lastName' | 'cnic' | 'dateOfBirth' | 'gender' | 'email' | 'phone' | 'address1' | 'city' | 'postalCode';
export type DocFields = Partial<Record<DocField, string>>;

const FIELD_LABEL: Record<DocField, string> = {
  firstName: 'First name',
  lastName: 'Last name',
  cnic: 'CNIC',
  dateOfBirth: 'Date of birth',
  gender: 'Gender',
  email: 'Email',
  phone: 'Phone',
  address1: 'Address',
  city: 'City',
  postalCode: 'Postal code',
};

const show = (field: DocField, value: string | null) => (!value ? '' : field === 'dateOfBirth' ? date(value) : field === 'gender' ? value[0].toUpperCase() + value.slice(1) : value);

/**
 * For a form: pick a CNIC photo or a resume and the fields it gives are
 * handed to `onFields`, which fills the form's empty fields and says how many.
 */
export function FillFromDocument({ onFields, className = '' }: { onFields: (fields: DocFields) => number; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const m = useMutation({
    mutationFn: (file: File) => upload<{ fields: DocFields }>('/scan/file', file),
    onSuccess: (r) => {
      const found = Object.keys(r.fields).length;
      if (found === 0) return toast('Nothing could be read from this document', 'bad');
      const filled = onFields(r.fields);
      toast(filled ? `Filled ${filled} field${filled === 1 ? '' : 's'} from the document. Check them before saving` : 'The document says nothing new: the fields it gives are already filled');
    },
    onError: (e: Error) => toast(e.message, 'bad'),
  });
  return (
    <div className={`flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line px-4 py-3 ${className}`}>
      <ScanText {...ICON} className="shrink-0 text-ink-3" />
      <p className="min-w-0 flex-1 text-sm text-ink-2">
        Fill from a document
        <span className="block text-xs text-ink-3">A photo of the CNIC front or a resume (PDF, JPG, PNG). It fills the empty fields; the file is not saved</span>
      </p>
      <button type="button" className="btn-secondary btn-sm" disabled={m.isPending} onClick={() => input.current?.click()}>
        {m.isPending ? 'Reading' : 'Choose file'}
      </button>
      <input
        ref={input}
        type="file"
        accept="application/pdf,image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) m.mutate(file);
        }}
      />
    </div>
  );
}

interface ScanResult {
  engine: string | null;
  documents: Array<{ label: string; fileName: string; read: boolean; found: number; problem: string | null }>;
  fields: Array<{ field: DocField; value: string; from: string; current: string | null }>;
}

/** For a profile: reads the documents already on the record and offers what they say beside what is on record. */
export function ReadDocumentsButton({ path, apply, className = 'btn-ghost btn-sm' }: { path: string; apply: (values: DocFields) => Promise<unknown>; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        <ScanText {...ICON} className="text-ink-3" />
        Read documents
      </button>
      {open && <ReadDocumentsModal path={path} apply={apply} onClose={() => setOpen(false)} />}
    </>
  );
}

const sameValue = (field: DocField, a: string | null, b: string) => {
  if (!a) return false;
  const norm = (v: string) => (field === 'cnic' || field === 'phone' ? v.replace(/\D/g, '').slice(-10) : v.trim().toLowerCase());
  return field === 'cnic' ? a.replace(/\D/g, '') === b.replace(/\D/g, '') : norm(a) === norm(b);
};

function ReadDocumentsModal({ path, apply, onClose }: { path: string; apply: (values: DocFields) => Promise<unknown>; onClose: () => void }) {
  const [picked, setPicked] = useState<Set<DocField>>(new Set());
  const scan = useMutation({
    mutationFn: () => api<ScanResult>(path, { method: 'POST', body: {} }),
    // an empty field is filled without asking twice; a different value is HR's call
    onSuccess: (r) => setPicked(new Set(r.fields.filter((f) => !f.current).map((f) => f.field))),
  });
  const [started, setStarted] = useState(false);
  if (!started) {
    setStarted(true);
    scan.mutate();
  }
  const save = useMutation({
    mutationFn: () => apply(Object.fromEntries(scan.data!.fields.filter((f) => picked.has(f.field)).map((f) => [f.field, f.value]))),
    onSuccess: () => {
      toast(`Saved ${picked.size} field${picked.size === 1 ? '' : 's'} from the documents`);
      onClose();
    },
  });
  const r = scan.data;
  const fresh = r?.fields.filter((f) => !sameValue(f.field, f.current, f.value)) ?? [];
  return (
    <Modal
      open
      wide
      title="Read documents"
      description="What the CNIC and the resume on this record say. Tick what should be saved"
      onClose={onClose}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>
            Close
          </button>
          <button className="btn-primary" disabled={!r || picked.size === 0 || save.isPending} onClick={() => save.mutate()}>
            Save {picked.size || ''} field{picked.size === 1 ? '' : 's'}
          </button>
        </>
      }
    >
      {scan.isPending || !r ? (
        scan.error ? (
          <FormError message={scan.error.message} />
        ) : (
          <div>
            <Loading />
            <p className="text-center text-sm text-ink-3">Reading the documents. A photo takes a few seconds</p>
          </div>
        )
      ) : (
        <div className="space-y-4 text-sm">
          <ul className="space-y-1 text-ink-2">
            {r.documents.length === 0 && <li className="text-ink-3">No CNIC or resume on this record yet. Upload one, then read again</li>}
            {r.documents.map((d, i) => (
              <li key={i}>
                {d.label}: <span className="text-ink-3">{d.fileName}</span> · {d.read ? (d.found ? `${d.found} field${d.found === 1 ? '' : 's'} read` : 'nothing could be read') : <span className="text-bad">{d.problem}</span>}
              </li>
            ))}
          </ul>
          {r.documents.length > 0 && fresh.length === 0 && <p className="text-ink-3">The documents say nothing that is not already on record</p>}
          {fresh.length > 0 && (
            <table className="w-full text-left">
              <thead>
                <tr className="text-xs text-ink-3">
                  <th className="w-8 pb-1.5" />
                  <th className="pb-1.5 pr-4 font-normal">Field</th>
                  <th className="pb-1.5 pr-4 font-normal">On record</th>
                  <th className="pb-1.5 pr-4 font-normal">In the documents</th>
                  <th className="pb-1.5 font-normal">From</th>
                </tr>
              </thead>
              <tbody>
                {fresh.map((f) => (
                  <tr key={f.field} className="border-t border-line">
                    <td className="py-2">
                      <input
                        type="checkbox"
                        aria-label={`Save ${FIELD_LABEL[f.field]}`}
                        checked={picked.has(f.field)}
                        onChange={(e) => {
                          const next = new Set(picked);
                          if (e.target.checked) next.add(f.field);
                          else next.delete(f.field);
                          setPicked(next);
                        }}
                      />
                    </td>
                    <td className="py-2 pr-4">{FIELD_LABEL[f.field]}</td>
                    <td className={`num py-2 pr-4 ${f.current ? 'text-ink-2' : 'text-ink-3'}`}>{show(f.field, f.current) || 'Empty'}</td>
                    <td className="num py-2 pr-4 font-medium">{show(f.field, f.value)}</td>
                    <td className="py-2 text-xs text-ink-3">{f.from}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {fresh.some((f) => f.current) && <p className="text-xs text-ink-3">A value that differs from the record is not ticked: a reader can misread a photo. Check it against the document first</p>}
          <FormError message={save.error?.message} />
        </div>
      )}
    </Modal>
  );
}
