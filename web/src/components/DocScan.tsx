/**
 * Reading a person's documents to fill their record (server: routes/scan.ts).
 * The server reads the CNIC or resume on its own machine and gives the fields
 * it found. Nothing is saved until HR saves the form or presses Apply.
 *
 * A resume (PDF or Word) may hold the person's picture: the pictures that
 * could be a photo are shown and HR picks the right one.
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

/** A picture the server gave as a data URL, as a file to send back. */
export function dataUrlFile(dataUrl: string, name = 'photo.jpg'): File {
  const [head, data] = dataUrl.split(',');
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return new File([bytes], name, { type: /^data:([^;]+)/.exec(head)?.[1] ?? 'image/jpeg' });
}

/** The pictures found in a document; pressing one picks it as the person's photo, pressing it again lets go of it. */
export function PhotoPick({ photos, chosen, onChoose, from }: { photos: string[]; chosen: string | null; onChoose: (photo: string | null) => void; from?: string[] }) {
  if (photos.length === 0) return null;
  return (
    <div>
      <p className="text-sm text-ink-2">
        {photos.length === 1 ? 'A picture in the document' : 'Pictures in the document'}
        <span className="block text-xs text-ink-3">{chosen ? 'The marked picture is saved as the photo' : 'Press the picture of the person to use it as their photo'}</span>
      </p>
      <div className="mt-2 flex flex-wrap gap-3">
        {photos.map((p, i) => (
          <button
            key={i}
            type="button"
            aria-pressed={chosen === p}
            title={from?.[i] ? `From: ${from[i]}` : undefined}
            className={`overflow-hidden rounded-xl border-2 transition-colors ${chosen === p ? 'border-brand' : 'border-line hover:border-ink-3'}`}
            onClick={() => onChoose(chosen === p ? null : p)}
          >
            <img src={p} alt={`Picture ${i + 1} from the document`} className="h-24 w-24 object-cover" />
          </button>
        ))}
      </div>
    </div>
  );
}

const show = (field: DocField, value: string | null) => (!value ? '' : field === 'dateOfBirth' ? date(value) : field === 'gender' ? value[0].toUpperCase() + value.slice(1) : value);

/**
 * For a form: pick a CNIC photo or a resume and the fields it gives are
 * handed to `onFields`, which fills the form's empty fields and says how many.
 */
export function FillFromDocument({
  onFields,
  onPhotos,
  className = '',
}: {
  onFields: (fields: DocFields) => number;
  /** the pictures in the document that could be the person's photo */
  onPhotos?: (photos: string[]) => void;
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const m = useMutation({
    mutationFn: (file: File) => upload<{ fields: DocFields; photos?: string[] }>('/scan/file', file),
    onSuccess: (r) => {
      const found = Object.keys(r.fields).length;
      const photos = onPhotos ? r.photos ?? [] : [];
      onPhotos?.(photos);
      if (found === 0 && photos.length === 0) return toast('Nothing could be read from this document', 'bad');
      const filled = found ? onFields(r.fields) : 0;
      if (photos.length && !filled) return toast('The document gave a picture. Press it to use it as the photo');
      toast(filled ? `Filled ${filled} field${filled === 1 ? '' : 's'} from the document. Check them before saving` : 'The document says nothing new: the fields it gives are already filled');
    },
    onError: (e: Error) => toast(e.message, 'bad'),
  });
  return (
    <div className={`flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line px-4 py-3 ${className}`}>
      <ScanText {...ICON} className="shrink-0 text-ink-3" />
      <p className="min-w-0 flex-1 text-sm text-ink-2">
        Fill from a document
        <span className="block text-xs text-ink-3">A photo of the CNIC front or a resume (PDF, Word, JPG, PNG). It fills the empty fields; the file is not saved</span>
      </p>
      <button type="button" className="btn-secondary btn-sm" disabled={m.isPending} onClick={() => input.current?.click()}>
        {m.isPending ? 'Reading' : 'Choose file'}
      </button>
      <input
        ref={input}
        type="file"
        accept="application/pdf,image/jpeg,image/png,image/webp,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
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
  photos?: Array<{ image: string; from: string }>;
}

/** For a profile: reads the documents already on the record and offers what they say beside what is on record. */
export function ReadDocumentsButton({
  path,
  apply,
  setPhoto,
  className = 'btn-ghost btn-sm',
}: {
  path: string;
  apply: (values: DocFields) => Promise<unknown>;
  /** saves a picture from the documents as the person's photo; without it no picture is offered */
  setPhoto?: (file: File) => Promise<unknown>;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        <ScanText {...ICON} className="text-ink-3" />
        Read documents
      </button>
      {open && <ReadDocumentsModal path={path} apply={apply} setPhoto={setPhoto} onClose={() => setOpen(false)} />}
    </>
  );
}

const sameValue = (field: DocField, a: string | null, b: string) => {
  if (!a) return false;
  const norm = (v: string) => (field === 'cnic' || field === 'phone' ? v.replace(/\D/g, '').slice(-10) : v.trim().toLowerCase());
  return field === 'cnic' ? a.replace(/\D/g, '') === b.replace(/\D/g, '') : norm(a) === norm(b);
};

function ReadDocumentsModal({ path, apply, setPhoto, onClose }: { path: string; apply: (values: DocFields) => Promise<unknown>; setPhoto?: (file: File) => Promise<unknown>; onClose: () => void }) {
  const [picked, setPicked] = useState<Set<DocField>>(new Set());
  const [photo, setPhotoPick] = useState<string | null>(null);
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
    mutationFn: async () => {
      if (picked.size > 0) await apply(Object.fromEntries(scan.data!.fields.filter((f) => picked.has(f.field)).map((f) => [f.field, f.value])));
      if (photo && setPhoto) await setPhoto(dataUrlFile(photo));
    },
    onSuccess: () => {
      const what = [picked.size > 0 ? `${picked.size} field${picked.size === 1 ? '' : 's'}` : '', photo ? 'the photo' : ''].filter(Boolean).join(' and ');
      toast(`Saved ${what} from the documents`);
      onClose();
    },
  });
  const r = scan.data;
  const fresh = r?.fields.filter((f) => !sameValue(f.field, f.current, f.value)) ?? [];
  const photos = setPhoto ? r?.photos ?? [] : [];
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
          <button className="btn-primary" disabled={!r || (picked.size === 0 && !photo) || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving' : picked.size === 0 && photo ? 'Save the photo' : `Save ${picked.size || ''} field${picked.size === 1 ? '' : 's'}${photo ? ' and the photo' : ''}`}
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
          <PhotoPick photos={photos.map((p) => p.image)} from={photos.map((p) => p.from)} chosen={photo} onChoose={setPhotoPick} />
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
