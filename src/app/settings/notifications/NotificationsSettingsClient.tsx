"use client";

import * as React from "react";
import type { ProfilePrefs } from "@/contracts/account";
import type { OwnProfileResult } from "@/modules/account/profile";
import { Button, Field, Select } from "@/ui/primitives";

const FREQ_ITEMS: ReadonlyArray<{
  key: "reply" | "mention" | "accepted" | "featured" | "subscribed";
  label: string;
  hint: string;
}> = [
  { key: "reply", label: "主题新回复", hint: "有人回复你发起的主题时" },
  { key: "mention", label: "提及提醒", hint: "有人在讨论中 @ 你时" },
  { key: "accepted", label: "答案被采纳", hint: "你的回复被楼主采纳时" },
  { key: "featured", label: "主题入选精华", hint: "你的主题被设为精华时" },
  { key: "subscribed", label: "关注动态", hint: "你关注的主题或分区有更新时" },
];

const BINARY_ITEMS: ReadonlyArray<{
  key: "growth" | "giveaway" | "moderationUpdates";
  label: string;
  hint: string;
}> = [
  { key: "growth", label: "成长与等级动态", hint: "升级、任务可领取等提醒（默认关闭）" },
  { key: "giveaway", label: "抽奖与活动动态", hint: "活动审核、中奖与领奖提醒（默认关闭）" },
  { key: "moderationUpdates", label: "主题管理与版主通知", hint: "主题申请处理结果等可选通知（默认关闭）" },
];

export function NotificationsSettingsClient({
  initialProfile,
}: {
  initialProfile: OwnProfileResult;
}) {
  const [version, setVersion] = React.useState(initialProfile.version);
  const [prefs, setPrefs] = React.useState<Required<ProfilePrefs>>(initialProfile.prefs);
  const [csrf, setCsrf] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await fetch("/api/account/profile", { cache: "no-store" });
        const token = res.headers.get("X-CSRF-Token");
        const json = (await res.json()) as { ok?: boolean; data?: OwnProfileResult };
        if (!active) return;
        if (token) setCsrf(token);
        if (json.ok && json.data) {
          setVersion(json.data.version);
          setPrefs(json.data.prefs);
        }
      } catch {
        // ignore
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/account/profile", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "If-Match": `"${version}"`,
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({ prefs }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: OwnProfileResult;
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data) {
        throw new Error(json.error?.message || "保存通知偏好失败");
      }
      setVersion(json.data.version);
      setPrefs(json.data.prefs);
      setMessage("通知偏好已保存。安全与账号变更邮件不受这些开关影响。");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-6">
      <h1 className="m-0 text-[20px] font-semibold text-[var(--text)]">邮件与通知</h1>
      <p className="m-0 mt-1 mb-5 text-[13px] text-[var(--muted)]">
        必要安全与治理通知始终发送；以下可选类别默认关闭，可按需开启。
      </p>

      <form onSubmit={(e) => void handleSave(e)} className="flex max-w-[560px] flex-col gap-4">
        {FREQ_ITEMS.map((item) => (
          <Field key={item.key} id={`pref-${item.key}`} label={item.label} hint={item.hint}>
            {(props) => (
              <Select
                {...props}
                value={prefs[item.key]}
                onChange={(e) =>
                  setPrefs((prev) => ({
                    ...prev,
                    [item.key]: e.target.value as "off" | "instant" | "daily",
                  }))
                }
              >
                <option value="off">关闭</option>
                <option value="instant">即时发送</option>
                <option value="daily">每日摘要</option>
              </Select>
            )}
          </Field>
        ))}

        <div className="my-1 border-t border-[var(--border)]" />

        {BINARY_ITEMS.map((item) => (
          <Field key={item.key} id={`pref-${item.key}`} label={item.label} hint={item.hint}>
            {(props) => (
              <Select
                {...props}
                value={prefs[item.key]}
                onChange={(e) =>
                  setPrefs((prev) => ({
                    ...prev,
                    [item.key]: e.target.value as "off" | "instant",
                  }))
                }
              >
                <option value="off">关闭</option>
                <option value="instant">开启</option>
              </Select>
            )}
          </Field>
        ))}

        {message ? (
          <p role="status" aria-live="polite" className="m-0 text-[13px] text-[var(--accent-text)]">
            {message}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="m-0 text-[13px] text-[var(--danger)]">
            {error}
          </p>
        ) : null}

        <div className="pt-1">
          <Button type="submit" variant="primary" loading={saving} loadingLabel="正在保存…">
            保存偏好
          </Button>
        </div>
      </form>
    </div>
  );
}
