/**
 * A person's photo in a profile header. Without `onSet` it only shows the
 * photo (or the initials). With it, pressing the photo opens a small dialog
 * to choose a picture or remove the photo. The server crops it square.
 */
import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Avatar, FormError, Modal, toast } from './ui';

export function PersonPhoto({
  name,
  src,
  size = 56,
  onSet,
  onRemove,
}: {
  name: string;
  /** address of the photo; null when none is set */
  src: string | null;
  size?: 40 | 56;
  onSet?: (file: File) => Promise<unknown>;
  onRemove?: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const set = useMutation({
    mutationFn: (file: File) => onSet!(file),
    onSuccess: () => {
      toast('Photo saved');
      setOpen(false);
    },
  });
  const remove = useMutation({
    mutationFn: () => onRemove!(),
    onSuccess: () => {
      toast('Photo removed');
      setOpen(false);
    },
  });
  if (!onSet) return <Avatar name={name} size={size} photo={src} />;
  const busy = set.isPending || remove.isPending;
  return (
    <>
      <button
        type="button"
        className="shrink-0 rounded-full transition-opacity hover:opacity-80"
        title={src ? 'Change photo' : 'Add a photo'}
        aria-label={src ? `Change the photo of ${name}` : `Add a photo of ${name}`}
        onClick={() => setOpen(true)}
      >
        <Avatar name={name} size={size} photo={src} />
      </button>
      <Modal
        open={open}
        title="Photo"
        description={`The photo of ${name}. A picture is cropped square around the face`}
        onClose={() => setOpen(false)}
        footer={
          <>
            {src && onRemove && (
              <button className="btn-ghost mr-auto text-bad" disabled={busy} onClick={() => remove.mutate()}>
                Remove photo
              </button>
            )}
            <button className="btn-secondary" onClick={() => setOpen(false)}>
              Close
            </button>
            <button className="btn-primary" disabled={busy} onClick={() => input.current?.click()}>
              {set.isPending ? 'Saving' : src ? 'Choose another picture' : 'Choose a picture'}
            </button>
          </>
        }
      >
        <div className="flex flex-col items-center gap-3 py-2">
          {src ? (
            <img src={src} alt={`Photo of ${name}`} className="h-44 w-44 rounded-full object-cover" />
          ) : (
            <p className="text-sm text-ink-3">No photo yet. Choose a JPG or PNG picture, or use Read documents to take the photo from a resume</p>
          )}
          <FormError message={set.error?.message ?? remove.error?.message} />
        </div>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) set.mutate(file);
          }}
        />
      </Modal>
    </>
  );
}
