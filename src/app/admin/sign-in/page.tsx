import { redirect } from "next/navigation";
import { requireAdminPageSession } from "@/lib/admin-auth";

export default async function AdminSignInCompatibilityPage() {
  await requireAdminPageSession();
  redirect("/admin");
}
