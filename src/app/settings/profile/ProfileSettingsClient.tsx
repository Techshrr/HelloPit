"use client";

import * as React from "react";
import Link from "next/link";
import type { OwnProfileResult } from "@/modules/account/profile";
import { Button, Field, Input, Textarea } from "@/ui/primitives";

export function ProfileSettingsClient({
  initialProfile,
}: {
  initialProfile: OwnProfileResult;
}) {
  const [profile, setProfile] = React.useState(initialProfile);
  const [displayName, setDisplayName] = React.useState(initialProfile.displayName);
  const [bio, setBio] = React.useState(initialProfile.bio ?? "");
  const [signature, setSignature] = React.useState(initialProfile.signature ?? "");
  const [csrf, setCsrf] = React.useState<string>("");
  const [saving, setSaving] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    async function loadCsrf() {
      try {
        const res = await fetch("/api/account/profile", { cache: "no-store" });
        const token = res.headers.get("X-CSRF-Token");
        const json = (await res.json()) as { ok?: boolean; data?: OwnProfileResult };
        if (!active) return;
        if (token) setCsrf(token);
        if (json.ok && json.data) {
          setProfile(json.data);
          setDisplayName(json.data.displayName);
          setBio(json.data.bio ?? "");
          setSignature(json.data.signature ?? "");
        }
      } catch {
        // 保持 SSR 数据
      }
    }
    void loadCsrf();
    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(e: React.FormEvent) {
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
          "If-Match": `"${profile.version}"`,
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({
          displayName: displayName.trim(),
          bio: bio.trim() ? bio.trim() : null,
          signature: signature.trim() ? signature.trim() : null,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: OwnProfileResult;
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data) {
        throw new Error(json.error?.message || "保存失败，请检查输入后重试");
      }
      setProfile(json.data);
      setMessage("资料已保存。");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="m-0 text-[20px] font-semibold text-[var(--text)]">个人资料</h1>
          <p className="m-0 mt-1 text-[13px] text-[var(--muted)]">
            用户名 @{profile.username} 创建后已锁定；
            <Link href={`/u/${profile.username}`} className="underline underline-offset-2">
              查看公开主页
            </Link>
          </p>
        </div>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="flex max-w-[520px] flex-col gap-4">
        <Field id="profile-display-name" label="显示名" hint="1–40 个字符，不能冒充官方身份" required>
          {(props) => (
            <Input
              {...props}
              value={displayName}
              maxLength={40}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          )}
        </Field>

        <Field id="profile-bio" label="个人简介" hint="最多 500 个字符，会公开展示在个人主页">
          {(props) => (
            <Textarea
              {...props}
              rows={4}
              maxLength={500}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
            />
          )}
        </Field>

        <Field id="profile-signature" label="个性签名" hint="最多 80 个字符">
          {(props) => (
            <Input
              {...props}
              maxLength={80}
              value={signature}
              onChange={(e) => setSignature(e.target.value)}
            />
          )}
        </Field>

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
            保存资料
          </Button>
        </div>
      </form>
    </div>
  );
}
