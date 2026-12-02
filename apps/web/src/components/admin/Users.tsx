'use client';

import { useState } from 'react';
import { inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { ActionButton, errorMessage, Notice, Status } from '@/components/shared';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { btn, Table } from '@/components/ui/Table';
import { ROLE_LABELS, type Role } from '@/lib/auth/roles';
import { useAction, useData } from '@/lib/queries';

interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  disabled_at: string | null;
  department_name: string | null;
}
const STAFF: Role[] = ['receptionist', 'doctor', 'nurse', 'lab_technician', 'billing_officer', 'hospital_admin'];

export function Users() {
  const users = useData<User[]>('admin/users');
  const depts = useData<{ id: string; name: string }[]>('departments');
  const create = useAction('POST');
  const [form, setForm] = useState({ email: '', name: '', role: 'nurse', departmentId: '' });
  const [temp, setTemp] = useState<string | null>(null);
  return (
    <div className="space-y-6">
      <Card title="Create staff account">
        <form
          className="grid gap-3 sm:grid-cols-5"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate(
              { path: 'admin/users', body: { ...form, departmentId: form.departmentId || undefined } },
              { onSuccess: (r) => setTemp((r.data as { temporaryPassword: string }).temporaryPassword) },
            );
          }}
        >
          <label className="text-sm">
            Name
            <input required className={inputClassName} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label className="text-sm">
            Email
            <input
              required
              type="email"
              className={inputClassName}
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </label>
          <label className="text-sm">
            Role
            <select className={inputClassName} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              {STAFF.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            Department
            <select
              className={inputClassName}
              value={form.departmentId}
              onChange={(e) => setForm({ ...form, departmentId: e.target.value })}
            >
              <option value="">—</option>
              {depts.data?.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <div className="self-end">
            <button className={btn} disabled={create.isPending}>
              Create
            </button>
          </div>
          <div className="sm:col-span-5">
            <FormAlert message={errorMessage(create.error)} />
            {temp && (
              <Notice tone="warning">
                Temporary password (shown once): <code>{temp}</code>. MFA is enforced for every staff account.
              </Notice>
            )}
          </div>
        </form>
      </Card>
      <Card title="Accounts">
        <QueryState isLoading={users.isLoading} error={users.error}>
          <Table caption="User accounts" head={['Name', 'Email', 'Role', 'Department', 'Status', 'Actions']}>
            {users.data?.map((u) => (
              <tr key={u.id}>
                <td className="px-3 py-2">{u.name}</td>
                <td className="px-3 py-2 text-xs">{u.email}</td>
                <td className="px-3 py-2">{ROLE_LABELS[u.role]}</td>
                <td className="px-3 py-2">{u.department_name ?? '—'}</td>
                <td className="px-3 py-2">
                  <Status value={u.disabled_at ? 'blocked' : 'active'} />
                </td>
                <td className="space-x-2 px-3 py-2">
                  {u.role !== 'patient' && (
                    <ActionButton
                      path={`admin/users/${u.id}`}
                      method="PATCH"
                      body={{ disabled: !u.disabled_at }}
                      variant={u.disabled_at ? 'secondary' : 'danger'}
                      confirm={u.disabled_at ? 'Enable?' : 'Disable and sign out?'}
                    >
                      {u.disabled_at ? 'Enable' : 'Disable'}
                    </ActionButton>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        </QueryState>
      </Card>
    </div>
  );
}
