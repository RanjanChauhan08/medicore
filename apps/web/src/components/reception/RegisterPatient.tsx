'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Field, inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { SubmitButton } from '@/components/forms/SubmitButton';
import { ApiError } from '@/lib/bff';
import { applyServerErrors } from '@/lib/form-errors';
import { useAction } from '@/lib/queries';
import { registerSchema } from '@/lib/validation/schemas';

type Values = z.infer<typeof registerSchema>;

export function RegisterPatient() {
  const router = useRouter();
  const action = useAction('POST', { idempotent: true });
  const [error, setError] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const form = useForm<Values>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      givenName: '',
      familyName: '',
      dateOfBirth: '',
      sex: 'unknown',
      phone: '',
      email: '',
      city: '',
      treatment: true,
      communications: true,
      data_sharing: false,
    },
  });
  const e = form.formState.errors;

  async function submit(v: Values, confirmNotDuplicate = false) {
    setError(null);
    const { treatment, communications, data_sharing, ...rest } = v;
    const body = Object.fromEntries(Object.entries(rest).filter(([, x]) => x !== ''));
    try {
      const r = await action.mutateAsync({
        path: 'patients',
        body: { ...body, consents: { treatment, communications, data_sharing }, confirmNotDuplicate },
      });
      router.push(`/reception/patients/${(r.data as { id: string }).id}`);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'POSSIBLE_DUPLICATE') setDuplicate(String(err.details?.existingMrn ?? ''));
      setError(applyServerErrors(err, v, form.setError));
    }
  }

  return (
    <form noValidate onSubmit={form.handleSubmit((v) => submit(v))} className="space-y-4">
      <FormAlert message={error} />
      {duplicate && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
          Possible duplicate of <strong>{duplicate}</strong>. Check that record first.{' '}
          <button type="button" className="underline" onClick={form.handleSubmit((v) => submit(v, true))}>
            It is a different person — register anyway
          </button>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="givenName" label="Given name" required error={e.givenName?.message}>
          {(p) => <input {...p} className={inputClassName} {...form.register('givenName')} />}
        </Field>
        <Field id="familyName" label="Family name" required error={e.familyName?.message}>
          {(p) => <input {...p} className={inputClassName} {...form.register('familyName')} />}
        </Field>
        <Field id="dateOfBirth" label="Date of birth" required error={e.dateOfBirth?.message}>
          {(p) => <input {...p} type="date" className={inputClassName} {...form.register('dateOfBirth')} />}
        </Field>
        <Field id="sex" label="Sex" required error={e.sex?.message}>
          {(p) => (
            <select {...p} className={inputClassName} {...form.register('sex')}>
              <option value="female">Female</option>
              <option value="male">Male</option>
              <option value="other">Other</option>
              <option value="unknown">Unknown</option>
            </select>
          )}
        </Field>
        <Field id="phone" label="Mobile" hint="International format, e.g. +919800000000" error={e.phone?.message}>
          {(p) => <input {...p} inputMode="tel" className={inputClassName} {...form.register('phone')} />}
        </Field>
        <Field id="email" label="Email" error={e.email?.message}>
          {(p) => <input {...p} type="email" className={inputClassName} {...form.register('email')} />}
        </Field>
        <Field id="city" label="City" error={e.city?.message}>
          {(p) => <input {...p} className={inputClassName} {...form.register('city')} />}
        </Field>
      </div>
      <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3">
        <legend className="px-1 text-sm font-medium">Consents recorded in person</legend>
        {(['treatment', 'communications', 'data_sharing'] as const).map((k) => (
          <label key={k} className="flex items-center gap-2 text-sm">
            <input type="checkbox" {...form.register(k)} />{' '}
            {k === 'data_sharing' ? 'Data sharing (FHIR exchange)' : k[0]!.toUpperCase() + k.slice(1)}
          </label>
        ))}
      </fieldset>
      <SubmitButton pending={action.isPending} pendingLabel="Registering…" fullWidth={false}>
        Register patient
      </SubmitButton>
    </form>
  );
}
