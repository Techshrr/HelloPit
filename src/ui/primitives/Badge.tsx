import * as React from "react";
import { Award, Shield, ShieldCheck } from "lucide-react";
import { cn } from "@/ui/utils/cn";

export type BadgeTone = "neutral" | "accent" | "link" | "good" | "danger" | "warn";

const BADGE_TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: "bg-[var(--soft)] text-[var(--muted)] border border-[var(--border)]",
  accent: "bg-[var(--accent)] text-[var(--on)] border border-transparent",
  link: "bg-[var(--op-bg)] text-[var(--op-text)] border border-[var(--op-border)]",
  good: "bg-[var(--mod-bg)] text-[var(--mod-text)] border border-[var(--mod-border)]",
  danger: "bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)]",
  warn: "bg-[var(--warn-bg)] text-[var(--warn-text)] border border-[var(--warn-border)]",
};

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
}

export function Badge({
  tone = "neutral",
  className,
  children,
  ...rest
}: BadgeProps) {
  return (
    <span
      className={cn(
        "of-num inline-flex h-5 items-center gap-1 rounded-[4px] px-1.5 text-[12px] font-medium leading-none whitespace-nowrap align-middle",
        BADGE_TONE_CLASSES[tone],
        className,
      )}
      {...rest}
    >
      {children}
    </span>
  );
}

export interface RoleTagProps {
  /** 是否为本主题发布者（楼主），必须由服务端实时派生 */
  isOp?: boolean;
  /** 是否为当前分区有效任期版主，必须由服务端实时派生 */
  isMod?: boolean;
  /** 可选：是否为站务管理员/站长（独立于楼主与分区版主，不合并授权） */
  isAdmin?: boolean;
  /** 可选：管理员文案，默认「管理员」 */
  adminLabel?: string;
  /** 可选：版主分区名称说明，例如 "问答求助" */
  modScopeLabel?: string;
  /** 可交互模式下保证触控热区 >= 44px */
  interactive?: boolean;
  onRoleClick?: (role: "op" | "mod") => void;
  className?: string;
}

/**
 * 1.2 身份标签（严格分离楼主、版主与管理员，禁止合并授权与语义）：
 * - 楼主签：浅蓝底+深蓝字（暗色深蓝底 + link 字），统一 20px 高度，最小 12px 字号
 * - 版主签：绿盾图标+文字（暗色深绿底 + good 字），统一 20px 高度
 * - 管理员签：靛紫盾牌+文字（仅后台/站务身份，与楼主/版主完全独立）
 * - 多重身份时同时渲染独立标签，并置于 role="group" 内，紧凑并列对齐
 */
export function RoleTag({
  isOp = false,
  isMod = false,
  isAdmin = false,
  adminLabel = "管理员",
  modScopeLabel,
  interactive = false,
  onRoleClick,
  className,
}: RoleTagProps) {
  if (!isOp && !isMod && !isAdmin) return null;

  const opTitle = "楼主：本主题发布者";
  const modLabel = modScopeLabel ? `${modScopeLabel}版主` : "版主";
  const modTitle = modScopeLabel
    ? `版主：在「${modScopeLabel}」分区当前任期内拥有治理权限`
    : "版主：在所属分区当前任期内拥有治理权限";
  const adminTitle = `${adminLabel}：站点治理团队成员`;

  const baseTagClass =
    "inline-flex h-5 items-center gap-1 rounded-[4px] border px-1.5 text-[12px] font-medium leading-none whitespace-nowrap align-middle";

  const renderOp = () => {
    const classes = cn(
      baseTagClass,
      "bg-[var(--op-bg)] text-[var(--op-text)] border-[var(--op-border)]",
    );
    if (interactive && onRoleClick) {
      return (
        <button
          type="button"
          onClick={() => onRoleClick("op")}
          title={opTitle}
          aria-label={opTitle}
          data-role-tag="op"
          className="of-press inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[6px] bg-transparent p-1 cursor-pointer"
        >
          <span className={classes}>楼主</span>
        </button>
      );
    }
    return (
      <span
        className={classes}
        title={opTitle}
        aria-label={opTitle}
        data-role-tag="op"
      >
        楼主
      </span>
    );
  };

  const renderMod = () => {
    const classes = cn(
      baseTagClass,
      "bg-[var(--mod-bg)] text-[var(--mod-text)] border-[var(--mod-border)]",
    );
    if (interactive && onRoleClick) {
      return (
        <button
          type="button"
          onClick={() => onRoleClick("mod")}
          title={modTitle}
          aria-label={modTitle}
          data-role-tag="mod"
          className="of-press inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[6px] bg-transparent p-1 cursor-pointer"
        >
          <span className={classes}>
            <ShieldCheck className="h-3 w-3 shrink-0" strokeWidth={2} aria-hidden="true" />
            <span>{modLabel}</span>
          </span>
        </button>
      );
    }
    return (
      <span
        className={classes}
        title={modTitle}
        aria-label={modTitle}
        data-role-tag="mod"
      >
        <ShieldCheck className="h-3 w-3 shrink-0" strokeWidth={2} aria-hidden="true" />
        <span>{modLabel}</span>
      </span>
    );
  };

  const renderAdmin = () => (
    <span
      className={cn(
        baseTagClass,
        "bg-[var(--admin-bg)] text-[var(--admin-text)] border-[var(--admin-border)]",
      )}
      title={adminTitle}
      aria-label={adminTitle}
      data-role-tag="admin"
    >
      <Shield className="h-3 w-3 shrink-0" strokeWidth={2} aria-hidden="true" />
      <span>{adminLabel}</span>
    </span>
  );

  const count = Number(isOp) + Number(isMod) + Number(isAdmin);

  if (count > 1) {
    return (
      <span
        role="group"
        aria-label={
          isOp && isMod
            ? "多重身份：同时为楼主和分区版主"
            : "多重身份标识"
        }
        data-role-dual="true"
        className={cn("inline-flex items-center gap-1 flex-wrap align-middle", className)}
      >
        {isOp ? renderOp() : null}
        {isMod ? renderMod() : null}
        {isAdmin ? renderAdmin() : null}
      </span>
    );
  }

  return (
    <span className={cn("inline-flex items-center align-middle", className)}>
      {isOp ? renderOp() : isMod ? renderMod() : renderAdmin()}
    </span>
  );
}

export interface LevelBadgeProps {
  level: number;
  label?: string;
  className?: string;
}

/**
 * 1.1 等级小号标识：信息密度高时仅保留 Lv. 数值（tabular-nums），视觉权重次于身份签。
 */
export function LevelBadge({ level, label, className }: LevelBadgeProps) {
  const safeLevel = Number.isFinite(level) && level >= 1 ? Math.trunc(level) : 1;
  const fullLabel = label ? `Lv.${safeLevel} ${label}` : `等级 ${safeLevel}`;
  return (
    <span
      title={fullLabel}
      aria-label={fullLabel}
      className={cn(
        "of-num inline-flex h-5 items-center rounded-[4px] border border-[var(--border)] bg-[var(--soft)] px-1.5 text-[11.5px] font-medium leading-none text-[var(--muted)] whitespace-nowrap align-middle",
        className,
      )}
    >
      Lv.{safeLevel}
    </span>
  );
}

export interface HonorBadgeProps {
  label: string;
  description?: string;
  className?: string;
}

/**
 * 社区荣誉徽章：暖琥珀低饱和语义色，紧凑 20px 高度，与等级与身份签清晰分层。
 */
export function HonorBadge({ label, description, className }: HonorBadgeProps) {
  const text = label.trim();
  if (!text) return null;
  const fullTitle = description ? `${text}：${description}` : text;
  return (
    <span
      title={fullTitle}
      aria-label={fullTitle}
      data-honor-badge="true"
      className={cn(
        "inline-flex h-5 items-center gap-1 rounded-[4px] border border-[var(--honor-border)] bg-[var(--honor-bg)] px-1.5 text-[12px] font-medium leading-none text-[var(--honor-text)] whitespace-nowrap align-middle",
        className,
      )}
    >
      <Award className="h-3 w-3 shrink-0" strokeWidth={2} aria-hidden="true" />
      <span>{text}</span>
    </span>
  );
}
