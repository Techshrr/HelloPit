"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Bell, BellOff } from "lucide-react";
import { Button, useToast } from "@/ui/primitives";
import { apiRequest } from "./api-client";

export interface FollowToggleButtonProps {
  targetType: "topic" | "comment" | "category" | "tag";
  targetId: string;
  initialFollowing: boolean;
  labelFollow?: string;
  labelFollowing?: string;
  isAuthenticated: boolean;
  size?: "sm" | "md";
}

export function FollowToggleButton({
  targetType,
  targetId,
  initialFollowing,
  labelFollow = "关注",
  labelFollowing = "已关注",
  isAuthenticated,
  size = "sm",
}: FollowToggleButtonProps) {
  const router = useRouter();
  const { push } = useToast();
  const [following, setFollowing] = React.useState(initialFollowing);
  const [busy, setBusy] = React.useState(false);

  const handleToggle = async () => {
    if (!isAuthenticated) {
      router.push(`/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`);
      return;
    }
    const next = !following;
    setBusy(true);
    const res = await apiRequest<{ ok: boolean }>("/api/account/following", {
      method: "PUT",
      body: { targetType, targetId, enabled: next },
    });
    setBusy(false);
    if (!res.ok) {
      push({ tone: "danger", title: "操作失败", description: res.message });
      return;
    }
    setFollowing(next);
    push({ tone: "success", title: next ? "已加入关注" : "已取消关注" });
  };

  return (
    <Button
      type="button"
      variant={following ? "secondary" : "ghost"}
      size={size}
      loading={busy}
      onClick={handleToggle}
      aria-pressed={following}
      className="border border-[var(--border)]"
    >
      {following ? (
        <BellOff className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
      ) : (
        <Bell className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
      )}
      <span>{following ? labelFollowing : labelFollow}</span>
    </Button>
  );
}
