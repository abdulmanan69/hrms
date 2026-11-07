/**
 * "Pick from the list, or type something new". A select of the company's
 * values for one pick list (Settings > Lists) plus "Other…", which opens a
 * text box. The field stays free text: a value that is not in the list (typed
 * before the list existed, or picked as Other) still shows and saves as is.
 *
 * People who may add to the list get a "Save to the list" tick under the text
 * box; the form calls `saver.commit(value)` once it has saved, and the value
 * joins the list for next time.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LIST_MAX_LENGTH, listsKey, settingsApi, type ListName } from '../api/settings';
import { toast } from './ui';

const OTHER = '\u0000other';

const norm = (v: string) => v.trim().replace(/\s+/g, ' ');
const inList = (list: string[], v: string) => {
  const key = norm(v).toLocaleLowerCase();
  return list.some((x) => x.toLocaleLowerCase() === key);
};

/** Every pick list of the company, fetched once and shared by all forms. */
export function useLists() {
  return useQuery({ queryKey: listsKey, queryFn: settingsApi.lists, staleTime: 5 * 60_000 });
}

export interface ListSaver {
  name: ListName;
  save: boolean;
  setSave: (v: boolean) => void;
  /** after the form saved: add `value` to the list when the tick is on */
  commit: (value: string | null | undefined) => void;
}

/** State for the "Save to the list" tick of one PickOrType. */
export function useSaveToList(name: ListName): ListSaver {
  const qc = useQueryClient();
  const lists = useLists();
  const [save, setSave] = useState(false);
  const commit = (value: string | null | undefined) => {
    const v = norm(value ?? '');
    if (!save || !v || v.length > LIST_MAX_LENGTH) return;
    if (!lists.data?.addable.includes(name) || inList(lists.data.lists[name] ?? [], v)) return;
    setSave(false);
    settingsApi.addListItem(name, v).then(
      (view) => qc.setQueryData(listsKey, view),
      (e: Error) => toast(`Saved, but "${v}" was not added to the list: ${e.message}`, 'bad'),
    );
  };
  return { name, save, setSave, commit };
}

export function PickOrType({
  list,
  label,
  value,
  onChange,
  hint,
  error,
  required,
  placeholder = 'Choose…',
  otherPlaceholder = 'Type it here',
  multiline,
  maxLength,
  saver,
  className = '',
}: {
  list: ListName;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  error?: string | null;
  required?: boolean;
  /** text of the empty choice */
  placeholder?: string;
  otherPlaceholder?: string;
  /** a textarea for the typed value, for longer reasons */
  multiline?: boolean;
  maxLength?: number;
  /** from useSaveToList: shows the "Save to the list" tick to people who may add */
  saver?: ListSaver;
  className?: string;
}) {
  const id = useId();
  const lists = useLists();
  const options = lists.data?.lists[list] ?? [];
  const [chooseOther, setChooseOther] = useState(false);
  const [focusOther, setFocusOther] = useState(false);
  const otherRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);

  // no list to pick from (still loading, failed, or emptied): a plain text box
  const showSelect = options.length > 0;
  const custom = !showSelect || chooseOther || (value !== '' && !options.includes(value));

  useEffect(() => {
    if (focusOther && custom) {
      otherRef.current?.focus();
      setFocusOther(false);
    }
  }, [focusOther, custom]);

  const pick = (v: string) => {
    if (v === OTHER) {
      setChooseOther(true);
      setFocusOther(true);
      // a list value is replaced by what they type; a typed value stays to edit
      if (options.includes(value)) onChange('');
      return;
    }
    setChooseOther(false);
    saver?.setSave(false);
    onChange(v);
  };

  const canSave =
    !!saver && custom && !!lists.data?.addable.includes(list) && norm(value) !== '' && norm(value).length <= LIST_MAX_LENGTH && !inList(options, value);
  const otherId = showSelect ? `${id}-other` : id;
  const describedBy = error || hint ? `${id}-help` : undefined;
  const otherProps = {
    ref: otherRef,
    id: otherId,
    className: `input ${showSelect ? 'mt-2' : ''}`,
    value,
    maxLength,
    placeholder: showSelect ? otherPlaceholder : undefined,
    'aria-label': showSelect ? `${label}, your own` : undefined,
    'aria-describedby': describedBy,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
  };

  return (
    <div className={`block ${className}`}>
      <label htmlFor={id} className="mb-1.5 block text-sm text-ink-2">
        {label}
        {required && <span className="ml-0.5 text-ink-3">*</span>}
      </label>
      {showSelect && (
        <select id={id} className="input" value={custom ? OTHER : value} onChange={(e) => pick(e.target.value)} aria-describedby={describedBy}>
          <option value="">{placeholder}</option>
          {options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
          <option value={OTHER}>Other…</option>
        </select>
      )}
      {custom && (multiline ? <textarea rows={2} {...otherProps} /> : <input {...otherProps} />)}
      {canSave && saver && (
        <label className="mt-2 flex w-fit cursor-pointer items-center gap-2 text-xs text-ink-2">
          <input type="checkbox" className="h-4 w-4 accent-[#3B4A9F]" checked={saver.save} onChange={(e) => saver.setSave(e.target.checked)} />
          Save to the list for next time
        </label>
      )}
      {error ? (
        <span id={`${id}-help`} className="mt-1 block text-xs text-bad">
          {error}
        </span>
      ) : hint ? (
        <span id={`${id}-help`} className="mt-1 block text-xs text-ink-3">
          {hint}
        </span>
      ) : null}
    </div>
  );
}
