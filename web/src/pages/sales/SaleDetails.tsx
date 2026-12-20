import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ROLE_LABEL, salesApi, type Sale } from '../../api/sales';
import { Field, FormError, Modal, toast } from '../../components/ui';
import { date, todayISO } from '../../lib/format';

const num = (v: string) => (v.trim() === '' ? null : Number(v));
const isNum = (v: string) => v.trim() === '' || /^\d+(\.\d+)?$/.test(v.trim());

/** The details the client reward rules look at: client, discount, down payment, cancellation, first payment. */
export function SaleDetailsModal({ sale, onClose }: { sale: Sale; onClose: () => void }) {
  const qc = useQueryClient();
  const clients = useQuery({ queryKey: ['sales', 'clients'], queryFn: salesApi.clients });
  const [client, setClient] = useState(sale.client ?? '');
  const [discount, setDiscount] = useState(sale.discount?.toString() ?? '');
  const [downPayment, setDownPayment] = useState(sale.downPayment?.toString() ?? '');
  const [cancelledOn, setCancelledOn] = useState(sale.cancelledOn ?? '');
  const [firstPaymentOn, setFirstPaymentOn] = useState(sale.firstPaymentOn ?? '');
  const m = useMutation({
    mutationFn: () =>
      salesApi.details(sale.id, {
        client: client.trim() || null,
        discount: num(discount),
        downPayment: num(downPayment),
        cancelledOn: cancelledOn || null,
        firstPaymentOn: firstPaymentOn || null,
      }),
    onSuccess: () => {
      toast('Sale details saved');
      void qc.invalidateQueries({ queryKey: ['sales'] });
      onClose();
    },
  });
  const ready = isNum(discount) && isNum(downPayment);
  return (
    <Modal
      open
      title="Sale details"
      onClose={onClose}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={!ready || m.isPending} onClick={() => m.mutate()}>
            Save details
          </button>
        </>
      }
    >
      <p className="text-sm text-ink-2">
        {sale.name}, {ROLE_LABEL[sale.role].toLowerCase()} on {date(sale.saleDate)}
        {sale.reference ? ` (${sale.reference})` : ''}. The client reward rules use these details
        {sale.externalRef ? '; the other credit of the same sale takes the same change' : ''}.
      </p>
      <div className="mt-4 space-y-4">
        <Field label="Client">
          <input className="input" list="sale-clients" value={client} maxLength={120} onChange={(e) => setClient(e.target.value)} />
          <datalist id="sale-clients">{clients.data?.data.map((c) => <option key={c} value={c} />)}</datalist>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Discount given" hint="In the unit the reward rules use. Empty = not known">
            <input className="input num" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} />
          </Field>
          <Field label="Down payment" hint="In the same money as the sale value">
            <input className="input num" inputMode="decimal" value={downPayment} onChange={(e) => setDownPayment(e.target.value)} />
          </Field>
          <Field label="Cancelled on" hint="Empty = the sale is active">
            <input type="date" className="input" value={cancelledOn} min={sale.saleDate} max={todayISO()} onChange={(e) => setCancelledOn(e.target.value)} />
          </Field>
          <Field label="First monthly payment received on" hint="Empty = not received yet">
            <input type="date" className="input" value={firstPaymentOn} min={sale.saleDate} max={todayISO()} onChange={(e) => setFirstPaymentOn(e.target.value)} />
          </Field>
        </div>
        <FormError message={m.error?.message} />
      </div>
    </Modal>
  );
}
