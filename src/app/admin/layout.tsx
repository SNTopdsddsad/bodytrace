import type { Metadata } from "next";
import { AdminShell } from "@/components/admin/admin-shell";
import { requireAdminPageSession } from "@/lib/admin-auth";
import { getAdminSidebarBadges } from "@/services/admin";

export const metadata: Metadata = {
  title: "运营管理台 · BodyTrace Admin",
  robots: { index: false, follow: false },
};

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user } = await requireAdminPageSession();
  const badges = await getAdminSidebarBadges();

  return (
    <AdminShell user={user} badges={badges}>
      {children}
    </AdminShell>
  );
}
