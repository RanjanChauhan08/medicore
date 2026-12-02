'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Fragment, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Field, inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { SubmitButton } from '@/components/forms/SubmitButton';
import { ActionButton, Empty, Notice, Status } from '@/components/shared';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { btnSecondary, Table } from '@/components/ui/Table';
import { applyServerErrors } from '@/lib/form-errors';
import { formatDate, formatDateTime } from '@/lib/format';
import { useAction, useData } from '@/lib/queries';
import type { LabOrder } from '@/lib/types';
import { labResultSchema } from '@/lib/validation/schemas';

type Values = z.infer<typeof labResultSchema>;
interface Test {
  code: string;
  unit: string;
  alt_unit: string | null;
}

/**
 * Result entry. The technician must type (or scan) BOTH the accession number and the MRN from the
 * specimen label; the server refuses the result if either does not match the order.
 */
export function ResultForm({ order, amend = false, onDone }: { order: LabOrder; amend?: boolean; onDone: () => void }) {
  const tests = useData<Test[]>('lab-tests');
  const test = tests.data?.find((t) => t.code === order.test_code);
  const action = useAction('POST');
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const form = useForm<Values>({
    resolver: zodResolver(labResultSchema),
    defaultValues: { accessionNumber: '', patientMrn: '', value: '', unit: order.test_unit },
  });
  const e = form.formState.errors;
  return (
    <form
      noValidate
      className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-4"
      onSubmit={form.handleSubmit(async (v) => {
        setError(null);
        try {
          if (amend)
            await action.mutateAsync({ path: `lab-orders/${order.id}/amend`, body: { value: Number(v.value), unit: v.unit, reason } });
          else await action.mutateAsync({ path: `lab-orders/${order.id}/result`, body: { ...v, value: Number(v.value) } });
          onDone();
        } catch (err) {
          setError(applyServerErrors(err, v, form.setError));
        }
      })}
    >
      {!amend && (
        <>
          <Field id={`acc-${order.id}`} label="Accession no. (label)" required error={e.accessionNumber?.message}>
            {(p) => <input {...p} autoComplete="off" className={inputClassName} {...form.register('accessionNumber')} />}
          </Field>
          <Field id={`mrn-${order.id}`} label="MRN (label)" required error={e.patientMrn?.message}>
            {(p) => <input {...p} autoComplete="off" className={inputClassName} {...form.register('patientMrn')} />}
          </Field>
        </>
      )}
      <Field id={`val-${order.id}`} label="Value" required error={e.value?.message}>
        {(p) => <input {...p} inputMode="decimal" className={inputClassName} {...form.register('value')} />}
      </Field>
      <Field id={`unit-${order.id}`} label="Unit" required error={e.unit?.message}>
        {(p) => (
          <select {...p} className={inputClassName} {...form.register('unit')}>
            {[test?.unit ?? order.test_unit, test?.alt_unit].filter(Boolean).map((u) => (
              <option key={u!}>{u}</option>
            ))}
          </select>
        )}
      </Field>
      {amend && (
        <label className="text-sm sm:col-span-2">
          Reason for correction
          <input className={inputClassName} value={reason} onChange={(x) => setReason(x.target.value)} />
        </label>
      )}
      <div className="sm:col-span-4">
        <FormAlert message={error} />
        <SubmitButton pending={action.isPending} pendingLabel="Saving…" fullWidth={false}>
          {amend ? 'Save correction' : 'Save result'}
        </SubmitButton>
      </div>
    </form>
  );
}

export function Worklist() {
  const [status, setStatus] = useState('ordered,collected,in_progress');
  const list = useData<LabOrder[]>(`lab-orders?status=${status}`, { refetchInterval: 15_000 });
  const [open, setOpen] = useState<{ id: string; amend: boolean } | null>(null);
  const [saved, setSaved] = useState(false);
  return (
    <Card title="Laboratory worklist">
      <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Filter">
        {[
          ['ordered,collected,in_progress', 'Open'],
          ['resulted', 'Awaiting verification'],
          ['verified', 'Verified'],
        ].map(([v, l]) => (
          <button
            key={v}
            type="button"
            aria-pressed={status === v}
            onClick={() => setStatus(v!)}
            className={`${btnSecondary} ${status === v ? 'bg-slate-200' : ''}`}
          >
            {l}
          </button>
        ))}
      </div>
      {saved && <Notice tone="success">Result saved. The ordering doctor has been notified.</Notice>}
      <QueryState isLoading={list.isLoading} error={list.error}>
        {list.data?.length ? (
          <Table caption="Lab orders" head={['Priority', 'Test', 'Patient', 'Ordered', 'Status', 'Actions']}>
            {list.data.map((o) => (
              <Fragment key={o.id}>
                <tr>
                  <td className="px-3 py-2">
                    <Status value={o.priority} />
                  </td>
                  <td className="px-3 py-2">
                    {o.test_name}
                    <div className="font-mono text-xs text-slate-500">{o.accession_number}</div>
                  </td>
                  <td className="px-3 py-2">
                    {o.patient_name}
                    <div className="text-xs text-slate-500">
                      <span className="font-mono">{o.mrn}</span> · DOB {formatDate(o.date_of_birth)}
                    </div>
                  </td>
                  <td className="px-3 py-2">{formatDateTime(o.created_at)}</td>
                  <td className="px-3 py-2">
                    <Status value={o.status} />
                    {o.value !== null && (
                      <div className="text-xs">
                        {Number(o.value)} {o.result_unit} <Status value={o.flag} />
                      </div>
                    )}
                  </td>
                  <td className="space-x-2 px-3 py-2">
                    {o.status === 'ordered' && (
                      <ActionButton path={`lab-orders/${o.id}/collect`} body={{ accessionNumber: o.accession_number }}>
                        Collected
                      </ActionButton>
                    )}
                    {o.status === 'collected' && <ActionButton path={`lab-orders/${o.id}/start`}>Start</ActionButton>}
                    {o.status === 'in_progress' && (
                      <button type="button" className={btnSecondary} onClick={() => (setSaved(false), setOpen({ id: o.id, amend: false }))}>
                        Enter result
                      </button>
                    )}
                    {['resulted', 'verified'].includes(o.status) && (
                      <button type="button" className={btnSecondary} onClick={() => (setSaved(false), setOpen({ id: o.id, amend: true }))}>
                        Correct
                      </button>
                    )}
                  </td>
                </tr>
                {open?.id === o.id && (
                  <tr>
                    <td colSpan={6} className="px-3 py-2">
                      <ResultForm order={o} amend={open.amend} onDone={() => (setOpen(null), setSaved(true))} />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </Table>
        ) : (
          <Empty>Nothing in this list.</Empty>
        )}
      </QueryState>
    </Card>
  );
}
