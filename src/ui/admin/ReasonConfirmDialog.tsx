"use client";

import * as React from "react";
import { Button, Dialog, Field, Textarea } from "@/ui/primitives";

export interface ReasonConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  /** 影响对象摘要 */
  targetSummary?: string;
  /** 影响数量 */
  impactCount?: number;
  /** 可撤销方式说明 */
  reversibleNote?: string;
  confirmLabel?: string;
  destructive?: boolean;
  loading?: boolean;
  error?: string | null;
  minLength?: number;
  maxLength?: number;
  defaultReason?: string;
  extraFields?: React.ReactNode;
  onConfirm: (reason: string) => void | Promise<void>;
}

/**
 * 后台通用危险/敏感动作确认弹窗：
 * - 必填原因 5–500 字，实时字数校验
 * - 破坏性操作默认聚焦“取消”按钮
 * - 明确展示影响对象、影响数量与撤销方式
 */
function ReasonConfirmDialogBody({
  reasonId,
  minLength,
  maxLength,
  defaultReason,
  targetSummary,
  impactCount,
  reversibleNote,
  extraFields,
  error,
  onValidityChange,
  onConfirm,
}: {
  reasonId: string;
  minLength: number;
  maxLength: number;
  defaultReason: string;
  targetSummary?: string;
  impactCount?: number;
  reversibleNote?: string;
  extraFields?: React.ReactNode;
  error?: string | null;
  onValidityChange: (valid: boolean) => void;
  onConfirm: (reason: string) => void | Promise<void>;
}) {
  const [reason, setReason] = React.useState(defaultReason);
  const [localError, setLocalError] = React.useState<string | null>(null);

  const trimmed = reason.trim();
  const isValid = trimmed.length >= minLength && trimmed.length <= maxLength;

  React.useEffect(() => {
    onValidityChange(isValid);
  }, [isValid, onValidityChange]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValid) {
      setLocalError(`操作原因须为 ${minLength}–${maxLength} 个字符`);
      return;
    }
    setLocalError(null);
    await onConfirm(trimmed);
  };

  const displayError = error ?? localError;

  return (
    <form id={`${reasonId}-form`} onSubmit={handleSubmit} className="space-y-4">
      {(targetSummary || impactCount !== undefined || reversibleNote) ? (
        <dl className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3 text-[13px]">
          {targetSummary ? (
            <div className="flex flex-wrap gap-2">
              <dt className="font-medium text-[var(--muted)]">影响对象：</dt>
              <dd className="m-0 break-all text-[var(--text)]">{targetSummary}</dd>
            </div>
          ) : null}
          {impactCount !== undefined ? (
            <div className="flex flex-wrap gap-2">
              <dt className="font-medium text-[var(--muted)]">影响数量：</dt>
              <dd className="of-num m-0 font-medium text-[var(--text)]">{impactCount} 项</dd>
            </div>
          ) : null}
          {reversibleNote ? (
            <div className="flex flex-wrap gap-2">
              <dt className="font-medium text-[var(--muted)]">撤销方式：</dt>
              <dd className="m-0 text-[var(--text)]">{reversibleNote}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      {extraFields}

      <Field
        id={reasonId}
        label="操作原因（将写入不可变审计日志）"
        required
        hint={`必填 ${minLength}–${maxLength} 字，当前 ${trimmed.length} 字`}
        error={displayError ?? undefined}
      >
        {(controlProps) => (
          <Textarea
            {...controlProps}
            rows={3}
            maxLength={maxLength}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              if (localError) setLocalError(null);
            }}
            placeholder="请填写明确的操作依据、案件号或处理原因…"
          />
        )}
      </Field>
    </form>
  );
}

export function ReasonConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  targetSummary,
  impactCount,
  reversibleNote,
  confirmLabel = "确认执行",
  destructive = true,
  loading = false,
  error,
  minLength = 5,
  maxLength = 500,
  defaultReason = "",
  extraFields,
  onConfirm,
}: ReasonConfirmDialogProps) {
  const reasonId = React.useId();
  const [valid, setValid] = React.useState(
    defaultReason.trim().length >= minLength && defaultReason.trim().length <= maxLength,
  );

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      destructive={destructive}
      cancelLabel="取消"
      footer={
        <>
          {!destructive ? (
            <Button
              variant="secondary"
              disabled={loading}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
          ) : null}
          <Button
            type="submit"
            form={`${reasonId}-form`}
            variant={destructive ? "danger" : "primary"}
            loading={loading}
            loadingLabel="正在提交…"
            disabled={!valid}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {open ? (
        <ReasonConfirmDialogBody
          key={defaultReason}
          reasonId={reasonId}
          minLength={minLength}
          maxLength={maxLength}
          defaultReason={defaultReason}
          targetSummary={targetSummary}
          impactCount={impactCount}
          reversibleNote={reversibleNote}
          extraFields={extraFields}
          error={error}
          onValidityChange={setValid}
          onConfirm={onConfirm}
        />
      ) : null}
    </Dialog>
  );
}
