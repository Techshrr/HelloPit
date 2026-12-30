"use client";

import * as React from "react";
import Link from "next/link";
import { Award, Shield } from "lucide-react";
import type { GrowthOverviewDto } from "@/modules/growth";
import { apiRequest } from "@/ui/forum/api-client";
import { Badge, LevelBadge } from "@/ui/primitives";

export function GrowthOverviewClient({
  initial,
  features,
}: {
  initial: GrowthOverviewDto;
  features?: {
    checkin?: boolean;
    tasks?: boolean;
    rankings?: boolean;
    giveaways?: boolean;
  };
}) {
  const [data, setData] = React.useState(initial);
  const [saving, setSaving] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{ tone: "ok" | "error"; text: string } | null>(
    null,
  );

  async function saveVisibility(nextShowLevel: boolean, nextJoinRanking: boolean) {
    setSaving(true);
    setFeedback(null);
    const effectiveJoin = nextShowLevel ? nextJoinRanking : false;
    const res = await apiRequest<{ ok: boolean; showLevel: boolean; joinRanking: boolean }>(
      "/api/growth/visibility",
      {
        method: "PUT",
        body: { showLevel: nextShowLevel, joinRanking: effectiveJoin },
      },
    );
    setSaving(false);
    if (!res.ok) {
      setFeedback({ tone: "error", text: res.message });
      return;
    }
    setData((prev) => ({
      ...prev,
      showLevel: res.data.showLevel,
      joinRanking: res.data.joinRanking,
    }));
    setFeedback({
      tone: "ok",
      text: res.data.showLevel
        ? res.data.joinRanking
          ? "已公开等级并加入排行榜"
          : "已公开等级，未加入排行榜"
        : "已隐藏公开等级，并自动退出排行榜",
    });
  }

  const contribPercent =
    data.dailyContributionCap > 0
      ? Math.min(100, Math.round((data.todayContributionXp / data.dailyContributionCap) * 100))
      : 0;

  return (
    <div className="space-y-4">
      {!data.reconcileOk ? (
        <div
          role="alert"
          className="rounded-[var(--radius-panel)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-[13px] text-[var(--warn-text)]"
        >
          账本核对发现差异，奖励暂需管理员核查与重建，历史记录不受影响。
        </div>
      ) : null}

      <section className="of-panel p-5 space-y-4" aria-label="等级与经验">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--soft)] text-[18px] font-semibold text-[var(--text)]">
              {data.displayName.slice(0, 1).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="m-0 truncate text-[18px] font-semibold text-[var(--text)]">
                  {data.displayName}
                </h2>
                <LevelBadge level={data.level} label={data.levelName} />
              </div>
              <p className="mt-0.5 mb-0 text-[13px] text-[var(--muted)]">
                {data.levelName} · 规则修订 v{data.rulesRevision}
              </p>
            </div>
          </div>

          <div className="text-right">
            <div className="of-num text-[24px] font-semibold leading-8 text-[var(--text)]">
              {data.xp.toLocaleString()} XP
            </div>
            <div className="text-[12px] text-[var(--muted)]">
              {data.isMaxLevel
                ? "已达当前最高等级"
                : `距下一等级还差 ${data.xpToNext} XP`}
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[12px] text-[var(--muted)] of-num">
            <span>
              {data.isMaxLevel ? "已达当前最高等级" : `当前进度 ${data.progressPercent}%`}
            </span>
            <span>
              {data.isMaxLevel
                ? "继续记账"
                : `下一门槛 ${data.nextLevelXp?.toLocaleString() ?? 0} XP`}
            </span>
          </div>
          <div
            className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--soft)]"
            role="progressbar"
            aria-valuenow={data.progressPercent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="当前等级经验进度"
          >
            <div
              className="h-full rounded-full bg-[var(--accent)]"
              style={{ width: `${data.progressPercent}%` }}
            />
          </div>
        </div>

        <p className="m-0 rounded-[var(--radius-control)] bg-[var(--soft)] px-3 py-2 text-[12px] leading-5 text-[var(--muted)]">
          经验与等级仅决定外观及便利功能，不等同站内积分，不用于交易、提现、抽奖或后台授权。公开资料不会显示精确 XP。
        </p>
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="of-panel p-5 space-y-3" aria-label="今日经验分项">
          <div className="flex items-center justify-between">
            <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">
              今日经验分项（{data.todayDay}）
            </h2>
            <span className="of-num text-[14px] font-semibold text-[var(--good)]">
              +{data.todayXp} XP
            </span>
          </div>

          <div className="space-y-1 text-[12px] text-[var(--muted)]">
            <div className="flex items-center justify-between of-num">
              <span>自然贡献日上限</span>
              <span>
                {data.todayContributionXp} / {data.dailyContributionCap} XP
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--soft)]">
              <div
                className="h-full rounded-full bg-[var(--good)]"
                style={{ width: `${contribPercent}%` }}
              />
            </div>
            <p className="m-0 pt-0.5 text-[12px] text-[var(--muted)]">
              签到与任务奖金不占用 {data.dailyContributionCap} XP 贡献上限。
            </p>
          </div>

          <dl className="m-0 divide-y divide-[var(--border)] border-t border-[var(--border)] text-[13px]">
            {[
              { label: "每日签到与里程碑", val: data.todayBreakdown.checkin },
              { label: "有效主题", val: data.todayBreakdown.topic },
              { label: "有效获赞", val: data.todayBreakdown.like },
              { label: "答案被采纳", val: data.todayBreakdown.accepted },
              { label: "任务奖金", val: data.todayBreakdown.task },
              { label: "冲正与调整", val: data.todayBreakdown.other },
            ].map((row) => (
              <div key={row.label} className="flex items-center justify-between py-2">
                <dt className="text-[var(--muted)]">{row.label}</dt>
                <dd className="of-num m-0 font-medium text-[var(--text)]">
                  {row.val > 0 ? `+${row.val}` : row.val} XP
                </dd>
              </div>
            ))}
          </dl>

          <div className="pt-1">
            <Link
              href="/growth/history"
              className="text-[13px] font-medium text-[var(--link)] hover:underline"
            >
              查看完整经验账本明细 →
            </Link>
          </div>
        </section>

        <div className="space-y-4">
          <section className="of-panel p-5 space-y-3" aria-label="当前等级权益">
            <div className="flex items-center gap-2">
              <Award className="h-4 w-4 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
              <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">
                当前等级权益
              </h2>
            </div>
            <ul className="m-0 list-none space-y-2 p-0 text-[13px]">
              <li className="flex items-center justify-between">
                <span className="text-[var(--muted)]">草稿上限</span>
                <span className="of-num font-medium text-[var(--text)]">
                  {data.benefits.maxDrafts} 篇
                </span>
              </li>
              <li className="flex items-center justify-between">
                <span className="text-[var(--muted)]">个人签名上限</span>
                <span className="of-num font-medium text-[var(--text)]">
                  {data.benefits.signatureMax > 0 ? `${data.benefits.signatureMax} 字` : "未解锁"}
                </span>
              </li>
              <li className="flex items-center justify-between">
                <span className="text-[var(--muted)]">个人页精选主题</span>
                <span className="of-num font-medium text-[var(--text)]">
                  {data.benefits.pins > 0 ? `${data.benefits.pins} 篇` : "未解锁"}
                </span>
              </li>
              <li className="flex items-center justify-between">
                <span className="text-[var(--muted)]">纪念头像框</span>
                <Badge tone={data.benefits.frame ? "good" : "neutral"}>
                  {data.benefits.frame ? "已解锁" : "Lv.8 解锁"}
                </Badge>
              </li>
              <li className="flex items-center justify-between">
                <span className="text-[var(--muted)]">申请发起活动</span>
                <Badge tone={data.benefits.applyGiveaway ? "good" : "neutral"}>
                  {data.benefits.applyGiveaway ? "已解锁（仍需审核）" : "Lv.3 解锁"}
                </Badge>
              </li>
              <li className="flex items-center justify-between">
                <span className="text-[var(--muted)]">专属等级配色</span>
                <Badge tone={data.benefits.customColor ? "good" : "neutral"}>
                  {data.benefits.customColor ? "已解锁" : "Lv.10 解锁"}
                </Badge>
              </li>
            </ul>
          </section>

          <section className="of-panel p-5 space-y-3" aria-label="公开展示与榜单隐私">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
              <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">
                展示与参榜隐私
              </h2>
            </div>

            <label className="flex min-h-[44px] items-start justify-between gap-3 cursor-pointer">
              <span>
                <span className="block text-[13px] font-medium text-[var(--text)]">
                  公开显示等级标识
                </span>
                <span className="block text-[12px] text-[var(--muted)]">
                  关闭后，个人页与楼层均隐藏等级并自动退出所有公开榜。
                </span>
              </span>
              <input
                type="checkbox"
                checked={data.showLevel}
                disabled={saving}
                onChange={(e) => void saveVisibility(e.target.checked, data.joinRanking)}
                className="mt-1 h-4 w-4 accent-[var(--accent)]"
              />
            </label>

            <label className="flex min-h-[44px] items-start justify-between gap-3 border-t border-[var(--border)] pt-3 cursor-pointer">
              <span>
                <span className="block text-[13px] font-medium text-[var(--text)]">
                  主动加入社区排行榜
                </span>
                <span className="block text-[12px] text-[var(--muted)]">
                  {features?.rankings === false
                    ? "社区排行榜当前暂未开放，你的参榜偏好仍会保存，开放后生效。"
                    : "参与后榜单将按统计规则公开对应分数；退出后立即在读取端排除。"}
                </span>
              </span>
              <input
                type="checkbox"
                checked={data.showLevel && data.joinRanking}
                disabled={saving || !data.showLevel}
                onChange={(e) => void saveVisibility(data.showLevel, e.target.checked)}
                className="mt-1 h-4 w-4 accent-[var(--accent)]"
              />
            </label>

            {feedback ? (
              <p
                role="status"
                className={`m-0 text-[12px] ${
                  feedback.tone === "ok" ? "text-[var(--good)]" : "text-[var(--danger)]"
                }`}
              >
                {feedback.text}
              </p>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
