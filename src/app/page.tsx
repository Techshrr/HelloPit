export default function HomePage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-16">
      <header className="border-b border-slate-200 pb-6 dark:border-slate-800">
        <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
          OpenForum v1.2 · Wave 0
        </p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">
          OpenForum v1.2 初始化页
        </h1>
      </header>
      <section className="mt-6 space-y-3 text-sm leading-6 text-slate-600 dark:text-slate-300">
        <p>
          当前为 M0 工程基线占位页，后续 M2/M4 将替换为完整设计基座与论坛首页。
        </p>
        <p className="font-mono text-xs text-slate-500 dark:text-slate-400">
          探针端点：/api/healthz（存活） · /api/readyz（就绪）
        </p>
      </section>
    </main>
  );
}
