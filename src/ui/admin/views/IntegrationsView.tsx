"use client";

import * as React from "react";
import Link from "next/link";
import { RefreshCw, CheckCircle2, AlertCircle } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  ErrorState,
  Field,
  Input,
  Select,
  useToast,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import { formatAdminDateTime } from "../format";

export type IntegrationServiceKey =
  | "smtp"
  | "google"
  | "github"
  | "turnstile"
  | "storage"
  | "meilisearch";

interface IntegrationStatus {
  service: IntegrationServiceKey;
  enabled: boolean;
  configured: boolean;
  lastCheckedAt: string | null;
  errorCode: string | null;
  host?: string;
  port?: number;
  tlsMode?: "implicit_tls" | "starttls";
  fromName?: string;
  fromEmail?: string;
}

const INTEGRATION_ERROR_LABELS: Record<string, string> = {
  AUTH_FAILED: "认证凭据无效或被拒绝",
  TIMEOUT: "连接超时，请检查主机地址与防火墙",
  CONNECTION_REFUSED: "连接被目标服务拒绝",
  NOT_CONFIGURED: "尚未配置必需的环境变量或密钥",
  DNS_ERROR: "域名解析失败",
  TLS_ERROR: "TLS 握手失败，请核对端口与加密模式",
  UNREACHABLE: "目标服务不可达",
};

function formatIntegrationError(code: string): string {
  return INTEGRATION_ERROR_LABELS[code] ? `${INTEGRATION_ERROR_LABELS[code]}（${code}）` : code;
}

const SERVICE_META: Record<IntegrationServiceKey, { title: string; desc: string }> = {
  smtp: {
    title: "SMTP 邮件服务",
    desc: "密钥仅写不回显（留空保留原值）。更改配置或测试发送需近期二步认证。",
  },
  google: {
    title: "Google 登录集成",
    desc: "客户端凭据由服务端环境变量注入，此处仅查看连通状态与控制启停。",
  },
  github: {
    title: "GitHub 登录集成",
    desc: "用于第三方登录与老兵门槛验证，密钥只读脱敏、不回显。",
  },
  turnstile: {
    title: "Cloudflare Turnstile 人机验证",
    desc: "用于注册、发帖等敏感入口的防自动化人机验证开关与状态检查。",
  },
  storage: {
    title: "对象存储",
    desc: "检查当前媒体上传存储后端连通性；切换存储需走离线迁移流程。",
  },
  meilisearch: {
    title: "Meilisearch 全文检索",
    desc: "检查全文检索引擎连通状态，未启用或不可用时自动平滑回退数据库检索。",
  },
};

export function IntegrationsView({
  title,
  description,
  services,
}: {
  title: string;
  description: string;
  services: ReadonlyArray<IntegrationServiceKey>;
}) {
  const toast = useToast();
  const [statuses, setStatuses] = React.useState<Record<string, IntegrationStatus>>({});
  const [errors, setErrors] = React.useState<Record<string, { message: string; code?: string }>>({});
  const [loading, setLoading] = React.useState(true);
  const [busyService, setBusyService] = React.useState<string | null>(null);

  // SMTP 表单（密钥只写）
  const [smtpForm, setSmtpForm] = React.useState({
    enabled: true,
    host: "",
    port: "465",
    tlsMode: "implicit_tls" as "implicit_tls" | "starttls",
    username: "",
    password: "",
    clearPassword: false,
    fromName: "",
    fromEmail: "",
  });

  const [confirmState, setConfirmState] = React.useState<{
    service: IntegrationServiceKey;
    fields: Record<string, unknown>;
    label: string;
  } | null>(null);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  const loadAll = React.useCallback(async () => {
    setLoading(true);
    const nextStatuses: Record<string, IntegrationStatus> = {};
    const nextErrors: Record<string, { message: string; code?: string }> = {};
    await Promise.all(
      services.map(async (svc) => {
        const res = await apiRequest<IntegrationStatus>(`/api/admin/integrations/${svc}`, {
          method: "GET",
        });
        if (res.ok) {
          nextStatuses[svc] = res.data;
          if (svc === "smtp") {
            setSmtpForm((prev) => ({
              ...prev,
              enabled: res.data.enabled,
              host: res.data.host ?? prev.host,
              port: String(res.data.port ?? prev.port),
              tlsMode: res.data.tlsMode ?? prev.tlsMode,
              fromName: res.data.fromName ?? prev.fromName,
              fromEmail: res.data.fromEmail ?? prev.fromEmail,
              password: "",
              clearPassword: false,
            }));
          }
        } else {
          nextErrors[svc] = { message: res.message, code: res.code };
        }
      }),
    );
    setStatuses(nextStatuses);
    setErrors(nextErrors);
    setLoading(false);
  }, [services]);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void loadAll();
    });
    return () => {
      cancelled = true;
    };
  }, [loadAll]);

  const handleTest = async (service: IntegrationServiceKey) => {
    setBusyService(service);
    const res = await apiRequest<{ status?: string; reason?: string }>(
      `/api/admin/integrations/${service}/test`,
      {
        method: "POST",
        body: {},
        idempotencyKey: makeIdempotencyKey("itest"),
      },
    );
    setBusyService(null);
    if (!res.ok) {
      toast.push({ title: `${SERVICE_META[service].title}测试失败：${res.message}`, tone: "danger" });
      return;
    }
    if (res.data.status === "failed") {
      toast.push({
        title: `${SERVICE_META[service].title}测试未通过：${res.data.reason ?? "请检查配置与网络"}`,
        tone: "danger",
      });
      await loadAll();
      return;
    }
    toast.push({ title: `${SERVICE_META[service].title}测试通过`, tone: "success" });
    await loadAll();
  };

  const handleConfirmSave = async (reason: string) => {
    if (!confirmState) return;
    setBusyService(confirmState.service);
    setDialogError(null);
    const res = await apiRequest(`/api/admin/integrations/${confirmState.service}`, {
      method: "PUT",
      body: { fields: confirmState.fields, reason },
      idempotencyKey: makeIdempotencyKey("isave"),
    });
    setBusyService(null);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    toast.push({ title: `${confirmState.label}已保存`, tone: "success" });
    setConfirmState(null);
    await loadAll();
  };

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title={title}
        description={description}
        actions={
          <Button variant="secondary" size="sm" onClick={() => void loadAll()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新状态</span>
          </Button>
        }
      />

      <div className="space-y-4">
        {services.map((svc) => {
          const meta = SERVICE_META[svc];
          const st = statuses[svc];
          const err = errors[svc];

          return (
            <section key={svc} className="of-panel space-y-4 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">{meta.title}</h2>
                    {st ? (
                      <>
                        <Badge tone={st.enabled ? "good" : "neutral"}>
                          {st.enabled ? "已启用" : "已停用"}
                        </Badge>
                        <Badge tone={st.configured ? "link" : "warn"}>
                          {st.configured ? "凭据已设置" : "未配置"}
                        </Badge>
                      </>
                    ) : null}
                  </div>
                  <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">{meta.desc}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={busyService === svc}
                    onClick={() => void handleTest(svc)}
                  >
                    {svc === "smtp" ? "发送测试邮件" : "测试连通性"}
                  </Button>
                  {svc !== "smtp" && st ? (
                    <Button
                      variant={st.enabled ? "danger" : "primary"}
                      size="sm"
                      onClick={() => {
                        setDialogError(null);
                        setConfirmState({
                          service: svc,
                          fields: { enabled: !st.enabled },
                          label: meta.title,
                        });
                      }}
                    >
                      {st.enabled ? "停用" : "启用"}
                    </Button>
                  ) : null}
                </div>
              </div>

              {err ? (
                <ErrorState
                  title={`读取${meta.title}状态失败`}
                  reason={err.message}
                  action={
                    err.code === "REAUTH_REQUIRED" ? (
                      <Link
                        href="/settings/security/confirm"
                        className="inline-flex h-9 items-center rounded-[var(--radius-control)] bg-[var(--accent)] px-4 text-[14px] font-medium text-[var(--on)]"
                      >
                        前往完成二次认证
                      </Link>
                    ) : (
                      <Button variant="secondary" size="sm" onClick={() => void loadAll()}>
                        重试读取
                      </Button>
                    )
                  }
                />
              ) : st ? (
                <div className="flex flex-wrap items-center gap-4 text-[13px] text-[var(--muted)]">
                  <span className="inline-flex items-center gap-1">
                    {st.errorCode ? (
                      <AlertCircle className="h-4 w-4 text-[var(--danger)]" strokeWidth={1.8} aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4 text-[var(--good)]" strokeWidth={1.8} aria-hidden="true" />
                    )}
                    {st.errorCode ? `最近异常：${formatIntegrationError(st.errorCode)}` : "连通状态正常"}
                  </span>
                  <span>最近检查：{formatAdminDateTime(st.lastCheckedAt)}</span>
                </div>
              ) : loading ? (
                <div className="text-[13px] text-[var(--muted)]">正在检查服务连通状态…</div>
              ) : null}

              {svc === "smtp" ? (
                <form
                  className="grid grid-cols-1 gap-4 border-t border-[var(--border)] pt-4 sm:grid-cols-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setDialogError(null);
                    const fields: Record<string, unknown> = {
                      enabled: smtpForm.enabled,
                      tlsMode: smtpForm.tlsMode,
                      clearPassword: smtpForm.clearPassword,
                    };
                    if (smtpForm.host.trim()) fields.host = smtpForm.host.trim();
                    if (smtpForm.port.trim()) fields.port = Number(smtpForm.port) || 465;
                    if (smtpForm.username.trim()) fields.username = smtpForm.username.trim();
                    if (smtpForm.password) fields.password = smtpForm.password;
                    if (smtpForm.fromName.trim()) fields.fromName = smtpForm.fromName.trim();
                    if (smtpForm.fromEmail.trim()) fields.fromEmail = smtpForm.fromEmail.trim();
                    setConfirmState({ service: "smtp", fields, label: "SMTP 邮件服务配置" });
                  }}
                >
                  <Field id="smtp-host" label="SMTP 主机">
                    {(props) => <Input {...props} value={smtpForm.host} onChange={(e) => setSmtpForm({ ...smtpForm, host: e.target.value })} placeholder="smtp.example.com" />}
                  </Field>
                  <Field id="smtp-port" label="端口">
                    {(props) => <Input {...props} type="number" min={1} max={65535} value={smtpForm.port} onChange={(e) => setSmtpForm({ ...smtpForm, port: e.target.value })} />}
                  </Field>
                  <Field id="smtp-tls" label="TLS 模式">
                    {(props) => (
                      <Select {...props} value={smtpForm.tlsMode} onChange={(e) => setSmtpForm({ ...smtpForm, tlsMode: e.target.value as "implicit_tls" | "starttls" })}>
                        <option value="implicit_tls">隐式 TLS（推荐 465）</option>
                        <option value="starttls">STARTTLS（587）</option>
                      </Select>
                    )}
                  </Field>
                  <Field id="smtp-user" label="SMTP 用户名">
                    {(props) => <Input {...props} value={smtpForm.username} onChange={(e) => setSmtpForm({ ...smtpForm, username: e.target.value })} />}
                  </Field>
                  <Field id="smtp-pass" label="SMTP 密码/密钥（只写不回显，留空保留原值）">
                    {(props) => (
                      <Input
                        {...props}
                        type="password"
                        autoComplete="new-password"
                        value={smtpForm.password}
                        onChange={(e) => setSmtpForm({ ...smtpForm, password: e.target.value })}
                        placeholder={st?.configured ? "已设置（留空保留）" : "请输入密钥"}
                      />
                    )}
                  </Field>
                  <Field id="smtp-from-name" label="发件人显示名">
                    {(props) => <Input {...props} value={smtpForm.fromName} onChange={(e) => setSmtpForm({ ...smtpForm, fromName: e.target.value })} />}
                  </Field>
                  <Field id="smtp-from-email" label="发件邮箱">
                    {(props) => <Input {...props} type="email" value={smtpForm.fromEmail} onChange={(e) => setSmtpForm({ ...smtpForm, fromEmail: e.target.value })} />}
                  </Field>
                  <div className="flex flex-col justify-end gap-2">
                    <label className="inline-flex items-center gap-2 text-[14px] cursor-pointer">
                      <input type="checkbox" checked={smtpForm.enabled} onChange={(e) => setSmtpForm({ ...smtpForm, enabled: e.target.checked })} className="h-4 w-4" />
                      <span>启用 SMTP 发信</span>
                    </label>
                    <label className="inline-flex items-center gap-2 text-[14px] cursor-pointer">
                      <input type="checkbox" checked={smtpForm.clearPassword} onChange={(e) => setSmtpForm({ ...smtpForm, clearPassword: e.target.checked })} className="h-4 w-4" />
                      <span>显式清除已存密码</span>
                    </label>
                  </div>
                  <div className="sm:col-span-2">
                    <Button type="submit" variant="primary">保存 SMTP 配置</Button>
                  </div>
                </form>
              ) : null}
            </section>
          );
        })}
      </div>

      <ReasonConfirmDialog
        open={Boolean(confirmState)}
        onOpenChange={(open) => {
          if (!open) setConfirmState(null);
        }}
        title={`更新 ${confirmState?.label ?? ""}`}
        targetSummary={confirmState ? SERVICE_META[confirmState.service].title : ""}
        impactCount={1}
        reversibleNote="变更密钥与集成启停需近期二步认证并记录审计"
        destructive
        loading={Boolean(busyService)}
        error={dialogError}
        onConfirm={handleConfirmSave}
      />
    </div>
  );
}
