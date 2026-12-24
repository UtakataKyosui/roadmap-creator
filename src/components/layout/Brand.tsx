import { Sprout } from "lucide-react";

// 製品のロゴ。ヘッダー、ログイン、招待で同じものを使う。
export function Brand() {
  return (
    <span className="flex items-center gap-3 text-[15px] font-semibold">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-indigo text-white">
        <Sprout aria-hidden className="size-4" />
      </span>
      <span className="brand-name">Roadmap Studio</span>
    </span>
  );
}

// ログインや招待など、ヘッダーのない画面で内容を中央に置く枠。
export function BrandedPanel({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-app p-5">
      <section className="flex w-full max-w-md flex-col gap-6 rounded-xl border bg-surface p-6 sm:p-9">
        <Brand />
        {children}
      </section>
    </main>
  );
}
