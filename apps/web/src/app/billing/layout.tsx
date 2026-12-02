import type { ReactNode } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { requireRole } from '@/lib/auth/server-session';

export default async function Layout({ children }: { children: ReactNode }) {
  return <AppShell session={await requireRole('billing_officer')}>{children}</AppShell>;
}
