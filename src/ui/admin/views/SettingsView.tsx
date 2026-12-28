"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Textarea,
  useToast,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import { formatAdminDateTime } from "../format";

const SECTIONS: ReadonlyArray<{ key: string; label: string; description: string }> = [
  { key: "site", label: "站点基础", description: "站名、简称、简介、时区、公开性与备案" },
  { key: "registration", label: "注册策略", description: "注册模式、GitHub 老兵门槛、月度邀请配额" },
  { key: "seed", label: "种子窗口", description: "种子成员发放窗口与关联徽章" },
  { key: "features", label: "功能开关", description: "登录、搜索、成长、活动等模块开关" },
  { key: "community", label: "社区参数", description: "分页数、标签上限、图片体积与置顶上限" },
  { key: "moderation", label: "风控与审核", description: "沙盒期、发帖冷却、折叠阈值与风险分数线" },
  { key: "seo", label: "SEO 与爬虫", description: "搜索与训练爬虫策略、Markdown 镜像与 RSS" },
  { key: "privacy", label: "隐私与数据", description: "注销冷静期、导出保留时长与支持语言" },
  { key: "mail", label: "发信偏好", description: "发件人覆盖名、回复邮箱与摘要发送时刻（不含 SMTP 密钥）" },
  { key: "giveaways", label: "抽奖全局规则", description: "活动门槛、奖品份数上限、领奖期限与报名方式配置" },
  { key: "outbound", label: "外链安全", description: "确认跳转页与报告留存参数（禁止自动跳转）" },
  { key: "moderators", label: "版主默认策略", description: "默认任期天数、基础/可选权限与禁言档位" },
  { key: "topicAuthor", label: "楼主工具", description: "每日追加次数、字数上限与推荐楼层数" },
];

interface SettingsPayload {
  section: string;
  revision: number;
  version: number;
  publishedVersion?: number;
  publishedRevision?: number;
  state: string;
  values: Record<string, unknown>;
  updatedAt: string | null;
  diffPreview?: Array<{ field: string; before: string; after: string }>;
}

interface SettingsUpdateResponse {
  id: string;
  version: number;
  revision: number;
  status: string;
  diffPreview?: Array<{ field: string; before: string; after: string }>;
}

export function SettingsView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();

  const section = searchParams.get("section") ?? "site";
  const [data, setData] = React.useState<SettingsPayload | null>(null);
  const [jsonText, setJsonText] = React.useState("");
  const [revertRev, setRevertRev] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const [confirmMode, setConfirmMode] = React.useState<"draft" | "publish" | "revert" | null>(null);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  const load = React.useCallback(async (sec: string) => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<SettingsPayload>(
      `/api/admin/settings?section=${encodeURIComponent(sec)}`,
      { method: "GET" },
    );
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setData(res.data);
    setJsonText(JSON.stringify(res.data.values ?? {}, null, 2));
    setRevertRev(res.data.revision > 1 ? String(res.data.revision - 1) : "1");
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load(section);
    });
    return () => {
      cancelled = true;
    };
  }, [load, section]);

  const handleConfirm = async (reason: string) => {
    if (!confirmMode) return;
    setDialogError(null);
    let fields: unknown;

    if (confirmMode === "revert") {
      const rev = Number(revertRev);
      if (!Number.isInteger(rev) || rev < 1) {
        setDialogError("请输入有效的历史修订版本号（正整数）");
        return;
      }
      fields = { revision: rev };
    } else {
      try {
        fields = JSON.parse(jsonText);
      } catch {
        setDialogError("JSON 格式无效，请检查语法后再提交");
        return;
      }
    }

    setBusy(true);
    const ifMatchVersion =
      confirmMode === "draft"
        ? data?.version
        : (data?.publishedVersion ?? data?.version);
    const res = await apiRequest<SettingsUpdateResponse>("/api/admin/settings", {
      method: "PUT",
      body: {
        section,
        mode: confirmMode,
        fields,
        reason,
      },
      ifMatchVersion,
      idempotencyKey: makeIdempotencyKey("cfg"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    const diffPreview = res.data.diffPreview;
    toast.push({
      title:
        confirmMode === "draft"
          ? "草稿已校验并保存"
          : confirmMode === "publish"
            ? "配置已正式发布"
            : "已回退至指定修订版本",
      tone: "success",
    });
    setConfirmMode(null);
    await load(section);
    if (diffPreview && diffPreview.length > 0) {
      setData((prev) => (prev ? { ...prev, diffPreview } : prev));
    }
  };

  const activeMeta = SECTIONS.find((s) => s.key === section) ?? SECTIONS[0]!;

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="站点设置"
        description="按分区管理站点配置，支持草稿校验、差异预览、正式发布与版本回退。"
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load(section)} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        }
      />

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="设置分区">
        {SECTIONS.map((s) => (
          <Button
            key={s.key}
            role="tab"
            aria-selected={s.key === section}
            variant={s.key === section ? "primary" : "secondary"}
            size="sm"
            onClick={() => router.replace(`/admin/settings?section=${s.key}`)}
          >
            {s.label}
          </Button>
        ))}
      </div>

      <section className="of-panel space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">
              {activeMeta.label}（{activeMeta.key}）
            </h2>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">{activeMeta.description}</p>
          </div>
          {data ? (
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <Badge tone={data.state === "published" ? "good" : data.state === "draft" ? "warn" : "neutral"}>
                {data.state}
              </Badge>
              <span className="of-num text-[var(--muted)]">修订 r{data.revision} · v{data.version}</span>
              {data.updatedAt ? (
                <span className="text-[var(--muted)]">{formatAdminDateTime(data.updatedAt)}</span>
              ) : null}
            </div>
          ) : null}
        </div>

        {error ? (
          <ErrorState
            title="加载配置失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load(section)}>重试</Button>}
          />
        ) : loading && !data ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载配置…</div>
        ) : !data ? (
          <EmptyState title="暂无配置数据" description="请尝试刷新或检查服务端配置存储。" />
        ) : (
          <>
            {data.diffPreview && data.diffPreview.length > 0 ? (
              <div className="rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3 text-[13px]">
                <p className="mt-0 mb-2 font-medium text-[var(--warn-text)]">草稿差异预览</p>
                <ul className="m-0 list-none space-y-1 p-0 font-mono text-[12px] text-[var(--text)]">
                  {data.diffPreview.map((d) => (
                    <li key={d.field}>
                      <span className="font-semibold">{d.field}</span>: {d.before} → {d.after}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <Field
              id="settings-json-editor"
              label="分区配置（JSON，提交时严格按契约 Schema 校验）"
              hint="仅修改当前分区字段，严禁写入密码或密钥。修改完毕后先保存草稿核对差异，再执行发布。"
            >
              {(props) => (
                <Textarea
                  {...props}
                  rows={16}
                  value={jsonText}
                  onChange={(e) => setJsonText(e.target.value)}
                  className="font-mono text-[14px]"
                />
              )}
            </Field>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  onClick={() => {
                    setDialogError(null);
                    setConfirmMode("draft");
                  }}
                >
                  校验并存为草稿
                </Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    setDialogError(null);
                    setConfirmMode("publish");
                  }}
                >
                  发布配置
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  aria-label="回退目标修订号"
                  type="number"
                  min={1}
                  value={revertRev}
                  onChange={(e) => setRevertRev(e.target.value)}
                  className="w-24"
                />
                <Button
                  variant="danger"
                  onClick={() => {
                    setDialogError(null);
                    setConfirmMode("revert");
                  }}
                >
                  回退到该修订
                </Button>
              </div>
            </div>
          </>
        )}
      </section>

      <ReasonConfirmDialog
        open={Boolean(confirmMode)}
        onOpenChange={(open) => {
          if (!open) setConfirmMode(null);
        }}
        title={
          confirmMode === "draft"
            ? `保存「${activeMeta.label}」草稿`
            : confirmMode === "publish"
              ? `发布「${activeMeta.label}」配置`
              : `回退「${activeMeta.label}」至 r${revertRev}`
        }
        targetSummary={`配置分区 ${section}（当前修订 r${data?.revision ?? 0}）`}
        impactCount={1}
        reversibleNote="所有发布均保留历史修订记录，可随时回退"
        destructive={confirmMode === "revert" || confirmMode === "publish"}
        loading={busy}
        error={dialogError}
        onConfirm={handleConfirm}
      />
    </div>
  );
}
