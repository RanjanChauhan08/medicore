'use client';

import Link from 'next/link';
import { useState } from 'react';
import { inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { ActionButton, Empty, errorMessage, KeyValue, Status } from '@/components/shared';
import { PatientSearch } from '@/components/shared/PatientSearch';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { btn, btnSecondary, Table } from '@/components/ui/Table';
import { formatDate, formatDateTime } from '@/lib/format';
import { useAction, useData } from '@/lib/queries';
import type { Invoice, Patient } from '@/lib/types';
import { useRouter } from 'next/navigation';

export function InvoiceList() {
  const [status, setStatus] = useState('');
  const list = useData<Invoice[]>(`invoices${status ? `?status=${status}` : ''}`);
  return (
    <Card title="Invoices (simulated billing)">
      <label className="text-sm">
        Status{' '}
        <select className={`${inputClassName} mb-3 inline-block w-48`} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All</option>
          {['draft', 'issued', 'paid', 'void'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      <QueryState isLoading={list.isLoading} error={list.error}>
        {list.data?.length ? (
          <Table caption="Invoices" head={['Invoice', 'Patient', 'Total', 'Outstanding', 'Status']}>
            {list.data.map((i) => (
              <tr key={i.id}>
                <td className="px-3 py-2">
                  <Link className="font-mono text-xs text-indigo-700 underline" href={`/billing/invoices/${i.id}`}>
                    {i.invoiceNumber}
                  </Link>
                </td>
                <td className="px-3 py-2">
                  {i.patientName} <span className="font-mono text-xs text-slate-500">{i.mrn}</span>
                </td>
                <td className="px-3 py-2">₹{i.total}</td>
                <td className="px-3 py-2">₹{i.outstanding}</td>
                <td className="px-3 py-2">
                  <Status value={i.status} />
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No invoices.</Empty>
        )}
      </QueryState>
    </Card>
  );
}

export function NewInvoice() {
  const router = useRouter();
  const [patient, setPatient] = useState<Patient | null>(null);
  const encounters = useData<{ id: string; ended_at: string; department_name: string; provider_name: string }[]>(
    patient ? `billable-encounters?patientId=${patient.id}` : null,
  );
  const catalog = useData<{ code: string; description: string; price: string }[]>('service-catalog');
  const [encounterId, setEncounterId] = useState('');
  const [lines, setLines] = useState<{ serviceCode: string; quantity: number }[]>([{ serviceCode: 'CONS-GEN', quantity: 1 }]);
  const create = useAction('POST', { idempotent: true });
  if (!patient)
    return (
      <Card title="New invoice — choose the patient">
        <PatientSearch
          action={(p) => (
            <button className={btnSecondary} onClick={() => setPatient(p)}>
              Select
            </button>
          )}
        />
      </Card>
    );
  return (
    <Card title={`New invoice for ${patient.givenName} ${patient.familyName} (${patient.mrn})`}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(
            { path: 'invoices', body: { patientId: patient.id, encounterId: encounterId || undefined, lines } },
            { onSuccess: (r) => router.push(`/billing/invoices/${(r.data as Invoice).id}`) },
          );
        }}
      >
        <label className="block text-sm">
          Visit (finished, not yet invoiced)
          <select className={inputClassName} value={encounterId} onChange={(e) => setEncounterId(e.target.value)}>
            <option value="">No visit (other charges)</option>
            {encounters.data?.map((x) => (
              <option key={x.id} value={x.id}>
                {formatDateTime(x.ended_at)} — {x.department_name}, {x.provider_name}
              </option>
            ))}
          </select>
        </label>
        {lines.map((l, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <label className="text-sm">
              Service
              <select
                className={inputClassName}
                value={l.serviceCode}
                onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, serviceCode: e.target.value } : x)))}
              >
                {catalog.data?.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.description} (₹{c.price})
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              Qty
              <input
                type="number"
                min={1}
                max={100}
                className={`${inputClassName} w-24`}
                value={l.quantity}
                onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, quantity: Number(e.target.value) } : x)))}
              />
            </label>
            {lines.length > 1 && (
              <button type="button" className={btnSecondary} onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                Remove
              </button>
            )}
          </div>
        ))}
        <button type="button" className={btnSecondary} onClick={() => setLines([...lines, { serviceCode: 'LAB-BASIC', quantity: 1 }])}>
          Add line
        </button>
        <FormAlert message={errorMessage(create.error)} />
        <div>
          <button className={btn} disabled={create.isPending}>
            Create draft invoice
          </button>
        </div>
      </form>
    </Card>
  );
}

export function InvoiceDetail({ id }: { id: string }) {
  const inv = useData<Invoice>(`invoices/${id}`);
  const pay = useAction('POST', { idempotent: true });
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('cash_simulated');
  return (
    <QueryState isLoading={inv.isLoading} error={inv.error}>
      {inv.data && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title={`Invoice ${inv.data.invoiceNumber}`}>
            <KeyValue
              items={[
                ['Patient', `${inv.data.patientName} (${inv.data.mrn})`],
                ['Status', <Status key="s" value={inv.data.status} />],
                ['Total', `₹${inv.data.total}`],
                ['Paid', `₹${inv.data.paid}`],
                ['Outstanding', `₹${inv.data.outstanding}`],
                ['Due', formatDate(inv.data.dueDate)],
              ]}
            />
            <div className="mt-3 flex flex-wrap gap-2">
              {inv.data.status === 'draft' && <ActionButton path={`invoices/${id}/issue`}>Issue to patient</ActionButton>}
              {['draft', 'issued'].includes(inv.data.status) && inv.data.paid === '0.00' && (
                <ActionButton path={`invoices/${id}/void`} variant="danger" reason="Reason for voiding">
                  Void
                </ActionButton>
              )}
            </div>
          </Card>
          <Card title="Lines">
            <Table caption="Invoice lines" head={['Service', 'Qty', 'Unit', 'Amount']}>
              {inv.data.lines.map((l) => (
                <tr key={l.id}>
                  <td className="px-3 py-2">{l.description}</td>
                  <td className="px-3 py-2">{l.quantity}</td>
                  <td className="px-3 py-2">₹{l.unitPrice}</td>
                  <td className="px-3 py-2">₹{l.amount}</td>
                </tr>
              ))}
            </Table>
          </Card>
          {inv.data.status === 'issued' && (
            <Card title="Record a payment (simulated)">
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const minor = Math.round(Number(amount) * 100);
                  pay.mutate({ path: `invoices/${id}/payments`, body: { amountMinor: minor, method } }, { onSuccess: () => setAmount('') });
                }}
              >
                <label className="text-sm">
                  Amount (₹)
                  <input inputMode="decimal" className={inputClassName} value={amount} onChange={(e) => setAmount(e.target.value)} />
                </label>
                <label className="text-sm">
                  Method
                  <select className={inputClassName} value={method} onChange={(e) => setMethod(e.target.value)}>
                    <option value="cash_simulated">Cash (simulated)</option>
                    <option value="card_simulated">Card (simulated)</option>
                    <option value="insurance_simulated">Insurance (simulated)</option>
                  </select>
                </label>
                <button className={btn} disabled={pay.isPending || !(Number(amount) > 0)}>
                  Record
                </button>
                <span className="w-full">
                  <FormAlert message={errorMessage(pay.error)} />
                </span>
              </form>
            </Card>
          )}
          <Card title="Payments">
            {inv.data.payments.length ? (
              <ul className="text-sm">
                {inv.data.payments.map((p) => (
                  <li key={p.id}>
                    {formatDateTime(p.created_at)} — ₹{p.amount} ({p.method.replace('_', ' ')})
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>No payments yet.</Empty>
            )}
          </Card>
        </div>
      )}
    </QueryState>
  );
}
