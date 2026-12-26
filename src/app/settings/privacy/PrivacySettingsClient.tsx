"use client";

import * as React from "react";
import Link from "next/link";
import { Badge, buttonClasses } from "@/ui/primitives";

export function PrivacySettingsClient({
  showLevel,
  joinRanking,
}: {
  showLevel: boolean;
  joinRanking: boolean;
}) {
  return (
    <div className="flex flex-col gap-5">
      <section className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-6">
        <h1 className="m-0 text-[20px] font-semibold text-[var(--text)]">隐私与数据</h1>
        <p className="m-0 mt-1 mb-4 text-[13px] text-[var(--muted)]">
          你的邮箱、IP、设备与邀请关系绝不会在公开个人主页展示。
        </p>

        <div className="flex flex-col gap-3 text-[14px]">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--border)] px-4 py-3">
            <div>
              <p className="m-0 font-medium text-[var(--text)]">在公开主页展示成长等级</p>
              <p className="m-0 mt-0.5 text-[12px] text-[var(--muted)]">
                关闭后他人将无法看到你的等级标签。可在成长中心调整。
              </p>
            </div>
            <Badge tone={showLevel ? "accent" : "neutral"}>
              {showLevel ? "已公开" : "已隐藏"}
            </Badge>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--border)] px-4 py-3">
            <div>
              <p className="m-0 font-medium text-[var(--text)]">参与公开社区排行榜</p>
              <p className="m-0 mt-0.5 text-[12px] text-[var(--muted)]">
                默认关闭，避免在未授权的情况下将你列入公开榜单。
              </p>
            </div>
            <Badge tone={joinRanking ? "accent" : "neutral"}>
              {joinRanking ? "已参与" : "未参与"}
            </Badge>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          <Link href="/legal/privacy" className={buttonClasses({ variant: "secondary", size: "sm" })}>
            查看隐私政策
          </Link>
          <Link href="/legal/cookies" className={buttonClasses({ variant: "ghost", size: "sm" })}>
            Cookie 与存储说明
          </Link>
        </div>
      </section>

      <section className="rounded-[var(--radius-card)] border border-[var(--danger-border)] bg-[var(--surface)] p-6">
        <h2 className="m-0 text-[16px] font-semibold text-[var(--danger)]">数据导出与账号注销（危险区）</h2>
        <p className="m-0 mt-1 text-[13px] text-[var(--muted)]">
          如需申请个人数据导出或发起账号注销冷静期流程，请前往隐私确认页面完成近期认证与二次确认。
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link
            href="/settings/privacy/confirm"
            className={buttonClasses({ variant: "danger", size: "sm" })}
          >
            前往数据导出与注销确认
          </Link>
        </div>
      </section>
    </div>
  );
}
