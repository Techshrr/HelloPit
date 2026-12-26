import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  getCategoriesAndPopularTags,
  getDraftByContext,
  getTopicForEdit,
} from "@/modules/community-read";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { Badge, buttonClasses, EmptyState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { EditTopicClient } from "./EditTopicClient";

export const dynamic = "force-dynamic";

export default async function EditTopicPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [{ id }, brand, auth, { categories }] = await Promise.all([
    params,
    getPublicSiteBrand(),
    getServerSession(),
    getCategoriesAndPopularTags(),
  ]);

  if (!auth) {
    redirect(`/login?returnTo=${encodeURIComponent(`/t/${id}/edit`)}`);
  }

  const [topic, initialDraft] = await Promise.all([
    getTopicForEdit(id, auth.user.id),
    getDraftByContext(auth.user.id, `edit-topic:${id}`),
  ]);
  if (!topic) {
    notFound();
  }

  const brandProps = {
    name: brand.name,
    shortName: brand.shortName,
    logoUrl: brand.logoUrl,
    darkLogoUrl: brand.darkLogoUrl,
    iconUrl: brand.iconUrl,
    brandVersion: brand.brandVersion,
    icp: brand.icp,
    policeRecord: brand.policeRecord,
  };

  const blocked = topic.locked || Boolean(topic.acceptedId);

  return (
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/">
      <main id="main-content" className="of-container max-w-[980px] py-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="m-0 flex items-center gap-2 text-[22px] font-semibold leading-8 text-[var(--text)]">
              <span>编辑主题</span>
              <Badge tone="neutral">v{topic.version}</Badge>
            </h1>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
              发布 30 分钟内可直接修改，超时修改将进入版主复核队列（复核期间仍保留旧版展示）；编辑不会顶帖。
            </p>
          </div>
          <Link
            href={`/t/${encodeURIComponent(topic.id)}`}
            className="text-[13px] font-medium text-[var(--link)] hover:underline"
          >
            ← 返回原帖
          </Link>
        </div>

        <div className="of-panel p-5 sm:p-6">
          {blocked ? (
            <EmptyState
              title="当前主题不可直接编辑"
              description="已锁定或已采纳回答的主题禁止作者自行覆盖内容，如需调整请提交申请由版主处理。"
              action={
                <Link
                  href={`/t/${encodeURIComponent(topic.id)}`}
                  className={buttonClasses({ variant: "primary" })}
                >
                  返回主题
                </Link>
              }
            />
          ) : (
            <EditTopicClient
              topicId={topic.id}
              initialVersion={topic.version}
              initialTitle={topic.title}
              initialBody={topic.bodyMd}
              initialCategoryId={topic.categoryId}
              initialTagIds={topic.tagIds}
              initialAiAssisted={topic.aiAssisted}
              initialDraft={initialDraft}
              categories={categories}
            />
          )}
        </div>
      </main>
    </AppFrame>
  );
}
