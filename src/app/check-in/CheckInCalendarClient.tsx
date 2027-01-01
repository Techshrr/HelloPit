"use client";

import * as React from "react";
import Link from "next/link";
import { CalendarCheck, ChevronLeft, ChevronRight } from "lucide-react";
import type { CalendarDayDto, CheckInCalendarDto, CheckInReceiptDto } from "@/modules/checkins";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import { Button, Dialog } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"] as const;

function leadingBlankCount(firstDay: string): number {
  const [y, m, d] = firstDay.split("-").map(Number);
  const utcDay = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  return (utcDay + 6) % 7;
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function CheckInCalendarClient({
  initial,
  checkinEnabled = true,
  repairEnabled = true,
  tasksEnabled = true,
}: {
  initial: CheckInCalendarDto;
  checkinEnabled?: boolean;
  repairEnabled?: boolean;
  tasksEnabled?: boolean;
}) {
  const [calendar, setCalendar] = React.useState(initial);
  const [selectedDay, setSelectedDay] = React.useState(initial.todayDay);
  const [checkingIn, setCheckingIn] = React.useState(false);
  const [loadingMonth, setLoadingMonth] = React.useState(false);
  const [repairTarget, setRepairTarget] = React.useState<CalendarDayDto | null>(null);
  const [repairing, setRepairing] = React.useState(false);
  const [statusMsg, setStatusMsg] = React.useState<{
    tone: "ok" | "error" | "warn";
    text: string;
  } | null>(null);

  // 保存幂等键直至收到明确响应，防止跨午夜重试误签次日
  const pendingCheckInKeyRef = React.useRef<string | null>(null);
  const dayButtonRefs = React.useRef<Map<string, HTMLButtonElement | null>>(new Map());

  const blanks = calendar.days[0] ? leadingBlankCount(calendar.days[0].day) : 0;
  const selectedMeta =
    calendar.days.find((d) => d.day === selectedDay) ?? null;
  const isRepairEnabled = checkinEnabled && repairEnabled && calendar.repairEnabled;

  async function refreshCalendar(month = calendar.month) {
    setLoadingMonth(true);
    const res = await apiRequest<CheckInCalendarDto>(
      `/api/check-ins?month=${encodeURIComponent(month)}`,
      { method: "GET" },
    );
    setLoadingMonth(false);
    if (!res.ok) {
      setStatusMsg({ tone: "error", text: res.message });
      return;
    }
    setCalendar(res.data);
    if (!res.data.days.some((d) => d.day === selectedDay)) {
      const todayMatch = res.data.days.find((d) => d.day === res.data.todayDay);
      setSelectedDay(todayMatch?.day ?? res.data.days[0]?.day ?? selectedDay);
    }
  }

  async function handleActualCheckIn() {
    setCheckingIn(true);
    setStatusMsg(null);
    if (!pendingCheckInKeyRef.current) {
      pendingCheckInKeyRef.current = makeIdempotencyKey("ck");
    }
    const res = await apiRequest<CheckInReceiptDto>("/api/check-ins", {
      method: "POST",
      idempotencyKey: pendingCheckInKeyRef.current,
    });
    setCheckingIn(false);

    if (!res.ok) {
      if (res.code === "NETWORK_ERROR" || res.status >= 500) {
        setStatusMsg({
          tone: "warn",
          text: `${res.message}。建议先刷新月历确认结果后再重试。`,
        });
      } else {
        // 明确业务拒绝（如受限/限流）时清空幂等键，允许用户处理后重试
        pendingCheckInKeyRef.current = null;
        setStatusMsg({ tone: "error", text: res.message });
      }
      return;
    }

    pendingCheckInKeyRef.current = null;
    if (res.data.already) {
      setStatusMsg({
        tone: "ok",
        text: `今天（${res.data.day}）已签到，无需重复操作。`,
      });
    } else if (res.data.milestoneBonus && res.data.milestoneBonus > 0) {
      setStatusMsg({
        tone: "ok",
        text: `今天已签到，经验 +${res.data.xp}（含连续 ${res.data.actualStreak} 天里程碑奖励 +${res.data.milestoneBonus}）${res.data.leveledUp ? `，恭喜升至 Lv.${res.data.level}` : ""}。`,
      });
    } else {
      setStatusMsg({
        tone: "ok",
        text: `今天已签到，经验 +${res.data.xp}${res.data.leveledUp ? `，恭喜升至 Lv.${res.data.level}` : ""}。`,
      });
    }
    await refreshCalendar(calendar.month);
  }

  async function handleConfirmRepair() {
    if (!repairTarget) return;
    setRepairing(true);
    setStatusMsg(null);
    const res = await apiRequest<CheckInReceiptDto>("/api/check-ins/repair", {
      method: "POST",
      idempotencyKey: makeIdempotencyKey("rp"),
      body: { day: repairTarget.day, confirm: true },
    });
    setRepairing(false);

    if (!res.ok) {
      setStatusMsg({ tone: "error", text: res.message });
      setRepairTarget(null);
      return;
    }

    setRepairTarget(null);
    setStatusMsg({
      tone: "ok",
      text: `已补签 ${res.data.day}，展示连续记录已恢复为 ${res.data.streak} 天（不补发 XP 与奖励）。`,
    });
    await refreshCalendar(calendar.month);
  }

  function handleCalendarKeyDown(event: React.KeyboardEvent, idx: number) {
    let nextIdx: number | null = null;
    if (event.key === "ArrowLeft") nextIdx = idx - 1;
    else if (event.key === "ArrowRight") nextIdx = idx + 1;
    else if (event.key === "ArrowUp") nextIdx = idx - 7;
    else if (event.key === "ArrowDown") nextIdx = idx + 7;
    if (nextIdx === null) return;
    if (nextIdx < 0 || nextIdx >= calendar.days.length) return;
    event.preventDefault();
    const target = calendar.days[nextIdx];
    if (!target) return;
    setSelectedDay(target.day);
    dayButtonRefs.current.get(target.day)?.focus();
  }

  return (
    <div className="space-y-4">
      {!checkinEnabled ? (
        <div
          role="status"
          className="rounded-[var(--radius-panel)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-[13px] text-[var(--warn-text)]"
        >
          每日签到功能当前已暂停，以下历史签到日历仅供只读查看。
        </div>
      ) : null}

      <section className="of-panel p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[12px] text-[var(--muted)] of-num">
              站点日期 {calendar.todayDay} · {calendar.timezone}
            </div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <span className="of-num text-[22px] font-semibold text-[var(--text)]">
                连续 {calendar.displayStreak} 天
              </span>
              <span className="of-num text-[13px] text-[var(--muted)]">
                实签累计 {calendar.totalActual} 天 · 实际连签 {calendar.actualStreak} 天 · 最长 {calendar.longest} 天
              </span>
            </div>
            {checkinEnabled ? (
              <div className="mt-1 text-[13px] text-[var(--muted)]">
                今日实签 +{calendar.todayRewardXp} XP
                {calendar.nextMilestone
                  ? ` · 再连续实签 ${calendar.nextMilestone.remaining} 天可获里程碑 +${calendar.nextMilestone.bonusXp} XP`
                  : " · 已达成 30 天实签里程碑"}
              </div>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="md"
              disabled={loadingMonth}
              onClick={() => void refreshCalendar(calendar.month)}
            >
              刷新月历
            </Button>
            <Button
              variant={!checkinEnabled || calendar.checkedInToday ? "secondary" : "primary"}
              size="md"
              loading={checkingIn}
              disabled={!checkinEnabled}
              onClick={() => {
                if (checkinEnabled) void handleActualCheckIn();
              }}
            >
              <CalendarCheck className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
              <span>
                {!checkinEnabled
                  ? "签到已暂停"
                  : calendar.checkedInToday
                    ? "今日已签到"
                    : "今日签到"}
              </span>
            </Button>
          </div>
        </div>

        {isRepairEnabled ? (
          <p className="m-0 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3 py-2 text-[12px] leading-5 text-[var(--muted)]">
            本月剩余补签次数：<strong className="of-num text-[var(--text)]">{calendar.repairRemaining}</strong> / {calendar.repairQuota}（近 {calendar.repairLookbackDays} 个已结束日期，允许跨月）。补签仅恢复连续记录，不补发奖励，不计入累计实签、里程碑、签到榜与任务。
          </p>
        ) : null}

        {statusMsg ? (
          <div
            role="status"
            className={cn(
              "rounded-[var(--radius-control)] border px-3 py-2 text-[13px]",
              statusMsg.tone === "ok" &&
                "border-[var(--mod-border)] bg-[var(--mod-bg)] text-[var(--mod-text)]",
              statusMsg.tone === "warn" &&
                "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]",
              statusMsg.tone === "error" &&
                "border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]",
            )}
          >
            {statusMsg.text}
          </div>
        ) : null}
      </section>

      <section className="of-panel p-3 sm:p-5 space-y-3" aria-label="签到月历">
        <div className="flex items-center justify-between">
          <Button
            variant="ghost"
            size="sm"
            aria-label="上一月"
            disabled={loadingMonth}
            onClick={() => void refreshCalendar(shiftMonth(calendar.month, -1))}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            <span>上月</span>
          </Button>
          <h2 className="of-num m-0 text-[16px] font-semibold text-[var(--text)]">
            {calendar.month}
          </h2>
          <Button
            variant="ghost"
            size="sm"
            aria-label="下一月"
            disabled={loadingMonth}
            onClick={() => void refreshCalendar(shiftMonth(calendar.month, 1))}
          >
            <span>下月</span>
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>

        <div className="grid grid-cols-7 gap-1 sm:gap-1.5 text-center text-[12px] font-medium text-[var(--muted)]">
          {WEEKDAYS.map((w) => (
            <div key={w} className="py-1">
              {w}
            </div>
          ))}
        </div>

        <div
          role="grid"
          aria-label={`${calendar.month} 签到月历`}
          className="grid grid-cols-7 gap-1 sm:gap-1.5"
        >
          {Array.from({ length: blanks }).map((_, i) => (
            <div key={`blank-${i}`} aria-hidden="true" />
          ))}

          {calendar.days.map((item, idx) => {
            const dayNum = Number(item.day.slice(8, 10));
            const isSelected = item.day === selectedDay;
            const isToday = item.day === calendar.todayDay;
            const canRepairCell = isRepairEnabled && item.canRepair;
            const mark =
              item.kind === "actual"
                ? "✓ 实签"
                : item.kind === "repair"
                  ? "补"
                  : canRepairCell
                    ? "可补"
                    : item.kind === "today"
                      ? "今日"
                      : item.kind === "locked"
                        ? "不可签"
                        : item.kind === "missed"
                          ? "缺签"
                          : "";
            const cellReason =
              !isRepairEnabled && item.kind === "missed" ? undefined : item.reason;

            return (
              <button
                key={item.day}
                ref={(el) => {
                  dayButtonRefs.current.set(item.day, el);
                }}
                type="button"
                role="gridcell"
                tabIndex={isSelected ? 0 : -1}
                aria-selected={isSelected}
                aria-label={`${item.day} ${mark || "未来日期"}${cellReason ? `，${cellReason}` : ""}`}
                onClick={() => setSelectedDay(item.day)}
                onKeyDown={(e) => handleCalendarKeyDown(e, idx)}
                className={cn(
                  "of-press flex min-h-[50px] sm:min-h-[56px] flex-col items-center justify-center rounded-[var(--radius-control)] border px-0.5 py-1 sm:px-1 sm:py-1.5 text-center cursor-pointer",
                  item.kind === "actual" &&
                    "border-[var(--mod-border)] bg-[var(--mod-bg)] text-[var(--mod-text)]",
                  item.kind === "repair" &&
                    "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]",
                  item.kind === "today" &&
                    "border-[var(--accent)] bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--accent)]",
                  item.kind === "missed" && canRepairCell &&
                    "border-dashed border-[var(--link)] bg-[var(--op-bg)] text-[var(--op-text)]",
                  item.kind === "missed" && !canRepairCell &&
                    "border-[var(--border)] bg-[var(--soft)] text-[var(--muted)]",
                  (item.kind === "future" || item.kind === "locked") &&
                    "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] opacity-75",
                  isSelected && !isToday && "ring-2 ring-[var(--focus)]",
                )}
              >
                <span className="of-num text-[13px] sm:text-[14px] font-semibold leading-5">
                  {dayNum}
                </span>
                <span className="text-[10px] sm:text-[11px] leading-4 whitespace-nowrap">
                  {mark || "\u00A0"}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3 text-[13px]">
          <div className="text-[var(--muted)]">
            已选日期：<strong className="of-num text-[var(--text)]">{selectedDay}</strong>
            {selectedMeta?.reason && (isRepairEnabled || selectedMeta.kind !== "missed")
              ? ` · ${selectedMeta.reason}`
              : ""}
            {selectedMeta?.kind === "actual" ? " · 已完成实签" : ""}
            {checkinEnabled && selectedMeta?.kind === "today" && !calendar.checkedInToday
              ? " · 可点击上方「今日签到」"
              : ""}
          </div>
          {isRepairEnabled && selectedMeta?.canRepair ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setRepairTarget(selectedMeta)}
            >
              申请补签 {selectedMeta.day}
            </Button>
          ) : null}
        </div>
      </section>

      {checkinEnabled && tasksEnabled ? (
        <div className="text-[13px] text-[var(--muted)]">
          签到后可在 <Link href="/tasks" className="text-[var(--link)] hover:underline">任务中心</Link> 领取「今日签到」任务奖励。
        </div>
      ) : null}

      <Dialog
        open={Boolean(repairTarget)}
        onOpenChange={(open) => {
          if (!open && !repairing) setRepairTarget(null);
        }}
        title="确认补签"
        description={`将使用本月 1 次补签配额，补签日期：${repairTarget?.day ?? ""}`}
        footer={
          <>
            <Button
              variant="secondary"
              disabled={repairing}
              onClick={() => setRepairTarget(null)}
            >
              取消
            </Button>
            <Button
              variant="primary"
              loading={repairing}
              onClick={() => void handleConfirmRepair()}
            >
              确认补签
            </Button>
          </>
        }
      >
        <div className="rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2.5 text-[13px] leading-5 text-[var(--warn-text)]">
          <strong>补签仅恢复连续记录，不补发奖励。</strong>
          不会发放经验 XP、不计入累计实签天数、不触发 7/30 天实签里程碑，也不计入签到排行榜或任务进度。
        </div>
      </Dialog>
    </div>
  );
}
