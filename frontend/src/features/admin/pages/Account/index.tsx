import { useTranslation } from "react-i18next";
import ChangePasswordForm from "@/features/account/components/ChangePasswordForm";

/**
 * The super admin's own account (2026-12-07): change the platform password.
 * Reuses the shop users' ChangePasswordForm — same fields, same password
 * rule, same "other devices signed out" message. The server routes a
 * super admin to the platform row (`changePlatformPassword`).
 */
export function AdminAccountPage() {
  const { t } = useTranslation("admin");
  return (
    <div className="h-full p-6">
      <h1 className="text-2xl font-bold text-white mb-6">
        {t("account.title")}
      </h1>
      <section
        aria-label={t("account.title")}
        className="max-w-md rounded-xl border border-slate-700 bg-slate-800 p-4 pb-6"
      >
        <ChangePasswordForm />
      </section>
    </div>
  );
}

export default AdminAccountPage;
