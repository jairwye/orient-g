"use client";

import { useRouter } from "next/navigation";
import ChangePasswordForm from "../components/ChangePasswordForm";

export default function ChangePasswordPage() {
  const router = useRouter();

  return (
    <div className="flex min-h-screen items-center justify-center bg-[color:var(--og-bg)]">
      <div className="w-full max-w-sm rounded-lg border border-[color:var(--og-border)] bg-[color:var(--og-surface)] p-6 shadow-xl">
        <h1 className="text-center text-lg font-medium text-[color:var(--og-text)]">修改密码</h1>
        <p className="mt-1 text-center text-sm text-[color:var(--og-text-faint)]">
          首次登录或使用默认密码后需修改密码
        </p>
        <div className="mt-6">
          <ChangePasswordForm
            onSuccess={() => {
              router.replace("/login?changed=1");
            }}
          />
        </div>
      </div>
    </div>
  );
}
