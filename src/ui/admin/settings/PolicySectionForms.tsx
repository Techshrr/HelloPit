"use client";

import * as React from "react";
import Link from "next/link";
import type {
  GiveawaysSection,
  MailSection,
  ModeratorsSection,
  OutboundSection,
  PrivacySection,
  SeoSection,
  TopicAuthorSection,
} from "@/contracts/settings";
import { Field, Input, Select } from "@/ui/primitives";
import { giveawayEntryModeLabel, MOD_PERMISSION_LABELS } from "../format";
import {
  parseIntField,
  ReadonlySecurityNotice,
  SectionGroup,
  TagListEditor,
  ToggleSwitchRow,
} from "./FormControls";

export function SeoSectionForm({
  value,
  onChange,
}: {
  value: SeoSection;
  onChange: (next: SeoSection) => void;
}) {
  return (
    <div className="space-y-5">
      <SectionGroup title="爬虫抓取策略" description="控制 robots.txt 中面向搜索引擎与模型训练爬虫的指令。" first>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="seo-search-bots" label="搜索引擎爬虫" required>
            {(props) => (
              <Select
                {...props}
                value={value.searchBots}
                onChange={(e) =>
                  onChange({ ...value, searchBots: e.target.value as SeoSection["searchBots"] })
                }
              >
                <option value="allow">允许索引公开页面</option>
                <option value="disallow">禁止索引全站页面</option>
              </Select>
            )}
          </Field>
          <Field id="seo-training-bots" label="AI 模型训练爬虫" required>
            {(props) => (
              <Select
                {...props}
                value={value.trainingBots}
                onChange={(e) =>
                  onChange({ ...value, trainingBots: e.target.value as SeoSection["trainingBots"] })
                }
              >
                <option value="disallow">禁止抓取用于训练（推荐）</option>
                <option value="allow">允许抓取用于训练</option>
              </Select>
            )}
          </Field>
        </div>

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          <ToggleSwitchRow
            id="seo-markdown"
            label="启用公开 Markdown 镜像"
            description="允许按标准路径读取公开主题的纯 Markdown 文本镜像。"
            checked={value.markdown}
            onChange={(checked) => onChange({ ...value, markdown: checked })}
          />
          <ToggleSwitchRow
            id="seo-feed"
            label="启用 RSS / Atom 订阅源"
            description="提供公开板块与全站最新主题的订阅输出。"
            checked={value.feed}
            onChange={(checked) => onChange({ ...value, feed: checked })}
          />
        </div>
      </SectionGroup>

      <SectionGroup title="禁用域名列表" description="列入清单的域名在 SEO 引用与外链校验中将被拒绝，最多 500 条。">
        <TagListEditor
          id="seo-blocked-domains"
          label="新增禁用域名"
          placeholder="例如 spam-example.com"
          addLabel="添加域名"
          emptyText="当前未配置任何禁用域名"
          maxItems={500}
          items={value.blockedDomains}
          validateAndNormalize={(raw) => {
            const clean = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
            if (!clean) return { ok: false, error: "请输入域名" };
            if (clean.length > 253 || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(clean)) {
              return { ok: false, error: "请输入合法域名，例如 example.com" };
            }
            return { ok: true, value: clean };
          }}
          onChange={(blockedDomains) => onChange({ ...value, blockedDomains })}
        />
      </SectionGroup>
    </div>
  );
}

const SUPPORTED_LANGUAGES: ReadonlyArray<{ code: "zh-CN" | "en"; label: string; hint: string }> = [
  { code: "zh-CN", label: "简体中文", hint: "zh-CN" },
  { code: "en", label: "English", hint: "en" },
];

export function PrivacySectionForm({
  value,
  onChange,
}: {
  value: PrivacySection;
  onChange: (next: PrivacySection) => void;
}) {
  const [langWarn, setLangWarn] = React.useState<string | null>(null);

  const toggleLanguage = (code: "zh-CN" | "en") => {
    setLangWarn(null);
    const exists = value.languages.includes(code);
    if (exists) {
      if (value.languages.length <= 1) {
        setLangWarn("至少需保留一种支持语言");
        return;
      }
      onChange({ ...value, languages: value.languages.filter((l) => l !== code) });
    } else {
      onChange({ ...value, languages: [...value.languages, code] });
    }
  };

  return (
    <div className="space-y-5">
      <SectionGroup title="隐私默认偏好与数据周期" description="控制新用户的可选隐私默认状态与个人数据导出/注销保护周期。" first>
        <ToggleSwitchRow
          id="privacy-optional-default"
          label="新用户可选隐私同意默认开启"
          description="遵循最小必要原则，默认建议保持关闭，由用户自行勾选授权。"
          checked={value.optionalDefault}
          onChange={(checked) => onChange({ ...value, optionalDefault: checked })}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="privacy-grace-days" label="账号注销冷静期（1–30 天）" required hint="冷静期内用户可自行撤销注销申请">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={30}
                value={value.deletionGraceDays}
                onChange={(e) =>
                  onChange({
                    ...value,
                    deletionGraceDays: parseIntField(e.target.value, value.deletionGraceDays),
                  })
                }
              />
            )}
          </Field>
          <Field id="privacy-export-hours" label="数据导出文件保留时长（1–168 小时）" required hint="到期自动清理打包文件">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={168}
                value={value.exportHours}
                onChange={(e) =>
                  onChange({ ...value, exportHours: parseIntField(e.target.value, value.exportHours) })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>

      <SectionGroup title="站点支持语言" description="至少勾选 1 种语言，决定隐私条款与界面可选语言范围。">
        <div className="flex flex-wrap gap-3">
          {SUPPORTED_LANGUAGES.map((lang) => {
            const checked = value.languages.includes(lang.code);
            return (
              <label
                key={lang.code}
                className="inline-flex min-h-[44px] items-center gap-2.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]/45 px-3.5 py-2 text-[14px] cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleLanguage(lang.code)}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                <span className="font-medium text-[var(--text)]">{lang.label}</span>
                <span className="font-mono text-[12px] text-[var(--muted)]">{lang.hint}</span>
              </label>
            );
          })}
        </div>
        {langWarn ? (
          <p role="alert" className="m-0 text-[13px] text-[var(--danger)]">
            {langWarn}
          </p>
        ) : null}
      </SectionGroup>
    </div>
  );
}

export function MailSectionForm({
  value,
  onChange,
}: {
  value: MailSection;
  onChange: (next: MailSection) => void;
}) {
  return (
    <div className="space-y-5">
      <ReadonlySecurityNotice
        title="发信密钥隔离说明"
        items={[
          "本分区仅管理发件人展示偏好与投递节奏，不包含任何 SMTP 密码或密钥。",
          "如需修改 SMTP 主机、账号密码或发送测试邮件，请前往「系统与安全 → SMTP 邮件服务」。",
        ]}
      />

      <SectionGroup title="发件人展示信息" description="留空则自动沿用站点名称或 SMTP 服务默认发件信息。">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field id="mail-from-name" label="发件人显示名覆盖" hint="最多 60 字符，留空使用站名">
            {(props) => (
              <Input
                {...props}
                maxLength={60}
                placeholder="例如 OpenForum 社区通知"
                value={value.fromNameOverride ?? ""}
                onChange={(e) =>
                  onChange({
                    ...value,
                    fromNameOverride: e.target.value.trim() ? e.target.value : null,
                  })
                }
              />
            )}
          </Field>
          <Field id="mail-from-email" label="发件邮箱" hint="留空沿用 SMTP 配置">
            {(props) => (
              <Input
                {...props}
                type="email"
                placeholder="noreply@example.com"
                value={value.fromEmail ?? ""}
                onChange={(e) =>
                  onChange({ ...value, fromEmail: e.target.value.trim() ? e.target.value : null })
                }
              />
            )}
          </Field>
          <Field id="mail-reply-to" label="回复邮箱（Reply-To）" hint="用户直接回复通知邮件的收件地址">
            {(props) => (
              <Input
                {...props}
                type="email"
                placeholder="support@example.com"
                value={value.replyTo ?? ""}
                onChange={(e) =>
                  onChange({ ...value, replyTo: e.target.value.trim() ? e.target.value : null })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>

      <SectionGroup title="投递时机与默认频次" description="用户仍可在个人通知设置中覆盖自己的接收频次。">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="mail-digest-hour" label="每日摘要发送时刻（0–23 点）" required hint="按站点默认时区整点触发">
            {(props) => (
              <Select
                {...props}
                value={String(value.digestHour)}
                onChange={(e) =>
                  onChange({ ...value, digestHour: parseIntField(e.target.value, value.digestHour) })
                }
              >
                {Array.from({ length: 24 }, (_, hour) => (
                  <option key={hour} value={String(hour)}>
                    {String(hour).padStart(2, "0")}:00
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field id="mail-interaction-default" label="互动通知默认频次" required>
            {(props) => (
              <Select
                {...props}
                value={value.interactionDefault}
                onChange={(e) =>
                  onChange({
                    ...value,
                    interactionDefault: e.target.value as MailSection["interactionDefault"],
                  })
                }
              >
                <option value="off">默认关闭（推荐）</option>
                <option value="daily">每日汇总一次</option>
                <option value="instant">实时逐条发送</option>
              </Select>
            )}
          </Field>
        </div>
        <p className="m-0 text-[13px] text-[var(--muted)]">
          查看或配置 SMTP 密钥请前往{" "}
          <Link href="/admin/smtp" className="text-[var(--link)] underline">
            SMTP 邮件服务
          </Link>
          。
        </p>
      </SectionGroup>
    </div>
  );
}

const ALL_ENTRY_MODES: ReadonlyArray<GiveawaysSection["entryModes"][number]> = [
  "button",
  "comment",
  "phrase",
  "keyword",
];

export function GiveawaysSectionForm({
  value,
  onChange,
}: {
  value: GiveawaysSection;
  onChange: (next: GiveawaysSection) => void;
}) {
  const [modeWarn, setModeWarn] = React.useState<string | null>(null);

  const toggleMode = (mode: GiveawaysSection["entryModes"][number]) => {
    setModeWarn(null);
    const exists = value.entryModes.includes(mode);
    if (exists) {
      if (value.entryModes.length <= 1) {
        setModeWarn("至少保留 1 种允许的参与方式");
        return;
      }
      const nextModes = value.entryModes.filter((m) => m !== mode);
      const nextDefault = nextModes.includes(value.defaultLinkedMode)
        ? value.defaultLinkedMode
        : nextModes[0]!;
      onChange({
        ...value,
        entryCost: 0,
        entriesPerUser: 1,
        requireExplicitConsent: true,
        entryModes: nextModes,
        defaultLinkedMode: nextDefault,
      });
    } else {
      onChange({
        ...value,
        entryCost: 0,
        entriesPerUser: 1,
        requireExplicitConsent: true,
        entryModes: [...value.entryModes, mode],
      });
    }
  };

  return (
    <div className="space-y-5">
      <ReadonlySecurityNotice
        title="生产固定安全基线（不可关闭）"
        items={[
          "免费参与：所有抽奖报名费用固定为 0，禁止向参与者收费或消耗成长值。",
          "一人一票：每名用户在同一场活动中固定最多参与 1 次，杜绝刷票。",
          "显式同意：报名与领奖前必须由用户显式同意活动规则，禁止静默自动报名。",
        ]}
      />

      <SectionGroup title="发起人门槛与规模上限" description="限制成员发起抽奖的最低资质，并控制单场活动规模。">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field id="gw-min-level" label="发起人最低等级（1–10）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={10}
                value={value.minHostLevel}
                onChange={(e) =>
                  onChange({ ...value, minHostLevel: parseIntField(e.target.value, value.minHostLevel) })
                }
              />
            )}
          </Field>
          <Field id="gw-min-days" label="发起人最少注册天数（1–365 天）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={365}
                value={value.minHostDays}
                onChange={(e) =>
                  onChange({ ...value, minHostDays: parseIntField(e.target.value, value.minHostDays) })
                }
              />
            )}
          </Field>
          <Field id="gw-max-entries" label="单场参与人数上限（1–10000）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={10000}
                value={value.maxEntries}
                onChange={(e) =>
                  onChange({ ...value, maxEntries: parseIntField(e.target.value, value.maxEntries) })
                }
              />
            )}
          </Field>
          <Field id="gw-max-units" label="奖品总份数上限（1–100）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={100}
                value={value.maxUnits}
                onChange={(e) =>
                  onChange({ ...value, maxUnits: parseIntField(e.target.value, value.maxUnits) })
                }
              />
            )}
          </Field>
          <Field id="gw-max-kinds" label="奖品种类上限（1–10）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={10}
                value={value.maxPrizeKinds}
                onChange={(e) =>
                  onChange({ ...value, maxPrizeKinds: parseIntField(e.target.value, value.maxPrizeKinds) })
                }
              />
            )}
          </Field>
          <Field id="gw-claim-days" label="中奖领奖期限（1–30 天）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={30}
                value={value.claimDays}
                onChange={(e) =>
                  onChange({ ...value, claimDays: parseIntField(e.target.value, value.claimDays) })
                }
              />
            )}
          </Field>
          <Field id="gw-replacement-rounds" label="递补轮数上限（0–2 轮）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={2}
                value={value.maxReplacementRounds}
                onChange={(e) =>
                  onChange({
                    ...value,
                    maxReplacementRounds: parseIntField(e.target.value, value.maxReplacementRounds),
                  })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>

      <SectionGroup title="参与方式与公示策略" description="控制主题关联抽奖的默认报名方式及评论字数门槛。">
        <div className="space-y-2">
          <div className="text-[14px] font-medium text-[var(--text)]">允许的参与方式（至少勾选 1 项）</div>
          <div className="flex flex-wrap gap-2.5">
            {ALL_ENTRY_MODES.map((mode) => (
              <label
                key={mode}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]/45 px-3.5 py-2 text-[14px] cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={value.entryModes.includes(mode)}
                  onChange={() => toggleMode(mode)}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                <span>{giveawayEntryModeLabel(mode)}</span>
              </label>
            ))}
          </div>
          {modeWarn ? (
            <p role="alert" className="m-0 text-[13px] text-[var(--danger)]">
              {modeWarn}
            </p>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field id="gw-default-linked" label="主题关联默认参与方式" required>
            {(props) => (
              <Select
                {...props}
                value={value.defaultLinkedMode}
                onChange={(e) =>
                  onChange({
                    ...value,
                    defaultLinkedMode: e.target.value as GiveawaysSection["defaultLinkedMode"],
                  })
                }
              >
                {ALL_ENTRY_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {giveawayEntryModeLabel(mode)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field id="gw-min-chars" label="最少有效字素（1–200）" required hint="用于评论/口令类报名的最小有效长度">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={200}
                value={value.minChars}
                onChange={(e) => onChange({ ...value, minChars: parseIntField(e.target.value, value.minChars) })}
              />
            )}
          </Field>
          <Field id="gw-result-vis" label="中奖结果公示方式" required>
            {(props) => (
              <Select
                {...props}
                value={value.resultVisibility}
                onChange={(e) =>
                  onChange({
                    ...value,
                    resultVisibility: e.target.value as GiveawaysSection["resultVisibility"],
                  })
                }
              >
                <option value="masked">脱敏昵称公示</option>
                <option value="public_floor">公开中奖楼层公示</option>
              </Select>
            )}
          </Field>
        </div>

        <ToggleSwitchRow
          id="gw-allow-op"
          label="允许楼主参与关联主题抽奖"
          description="默认关闭以避免利益冲突；开启后仅在主题关联抽奖中允许楼主报名。"
          checked={value.allowOp}
          onChange={(checked) => onChange({ ...value, allowOp: checked })}
        />
      </SectionGroup>
    </div>
  );
}

export function OutboundSectionForm({
  value,
  onChange,
}: {
  value: OutboundSection;
  onChange: (next: OutboundSection) => void;
}) {
  return (
    <div className="space-y-5">
      <ReadonlySecurityNotice
        title="外链跳转安全基线（不可关闭）"
        items={[
          "始终启用人工确认跳转页（confirm），严禁开启任何形式的自动重定向跳转。",
          "所有站外链接跳转前均须经过风险提示与域名拦截校验。",
        ]}
      />

      <SectionGroup title="外链确认页与举报参数" description="控制外链 URL 长度上限、签名挑战有效期与举报留存周期。">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="out-max-url" label="最大 URL 字节数（256–2048）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={256}
                max={2048}
                value={value.maxUrlBytes}
                onChange={(e) =>
                  onChange({
                    ...value,
                    mode: "confirm",
                    allowAutomaticRedirect: false,
                    maxUrlBytes: parseIntField(e.target.value, value.maxUrlBytes),
                  })
                }
              />
            )}
          </Field>
          <Field id="out-challenge-sec" label="确认页有效秒数（60–900 秒）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={60}
                max={900}
                value={value.challengeSeconds}
                onChange={(e) =>
                  onChange({
                    ...value,
                    mode: "confirm",
                    allowAutomaticRedirect: false,
                    challengeSeconds: parseIntField(e.target.value, value.challengeSeconds),
                  })
                }
              />
            )}
          </Field>
          <Field id="out-legacy-sec" label="旧引用宽限秒数（60–1800 秒）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={60}
                max={1800}
                value={value.legacyRefSeconds}
                onChange={(e) =>
                  onChange({
                    ...value,
                    mode: "confirm",
                    allowAutomaticRedirect: false,
                    legacyRefSeconds: parseIntField(e.target.value, value.legacyRefSeconds),
                  })
                }
              />
            )}
          </Field>
          <Field id="out-retention-days" label="外链举报留存天数（7–90 天）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={7}
                max={90}
                value={value.reportRetentionDays}
                onChange={(e) =>
                  onChange({
                    ...value,
                    mode: "confirm",
                    allowAutomaticRedirect: false,
                    reportRetentionDays: parseIntField(e.target.value, value.reportRetentionDays),
                  })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>
    </div>
  );
}

const BASE_MOD_PERMS: ReadonlyArray<ModeratorsSection["basePermissions"][number]> = [
  "review",
  "lock",
  "report",
];

const OPTIONAL_MOD_PERMS: ReadonlyArray<ModeratorsSection["optionalPermissions"][number]> = [
  "move",
  "pin",
  "feature",
  "resolve",
  "mute",
];

export function ModeratorsSectionForm({
  value,
  onChange,
}: {
  value: ModeratorsSection;
  onChange: (next: ModeratorsSection) => void;
}) {
  const [permWarn, setPermWarn] = React.useState<string | null>(null);

  const toggleBase = (perm: ModeratorsSection["basePermissions"][number]) => {
    setPermWarn(null);
    const exists = value.basePermissions.includes(perm);
    if (exists) {
      if (value.basePermissions.length <= 1) {
        setPermWarn("基础权限至少保留 1 项");
        return;
      }
      onChange({ ...value, basePermissions: value.basePermissions.filter((p) => p !== perm) });
    } else {
      onChange({ ...value, basePermissions: [...value.basePermissions, perm] });
    }
  };

  const toggleOptional = (perm: ModeratorsSection["optionalPermissions"][number]) => {
    const exists = value.optionalPermissions.includes(perm);
    if (exists) {
      onChange({ ...value, optionalPermissions: value.optionalPermissions.filter((p) => p !== perm) });
    } else {
      onChange({ ...value, optionalPermissions: [...value.optionalPermissions, perm] });
    }
  };

  return (
    <div className="space-y-5">
      <SectionGroup title="任期与置顶周期" description="新任命分区版主的默认任期、邀请接受窗口与最长置顶天数。" first>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field id="mods-term-days" label="默认任期天数（7–365 天）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={7}
                max={365}
                value={value.defaultTermDays}
                onChange={(e) =>
                  onChange({
                    ...value,
                    defaultTermDays: parseIntField(e.target.value, value.defaultTermDays),
                  })
                }
              />
            )}
          </Field>
          <Field id="mods-invite-days" label="任命邀请有效期（1–30 天）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={30}
                value={value.invitationDays}
                onChange={(e) =>
                  onChange({
                    ...value,
                    invitationDays: parseIntField(e.target.value, value.invitationDays),
                  })
                }
              />
            )}
          </Field>
          <Field id="mods-max-pin-days" label="最长置顶天数（1–30 天）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={30}
                value={value.maxPinDays}
                onChange={(e) =>
                  onChange({ ...value, maxPinDays: parseIntField(e.target.value, value.maxPinDays) })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>

      <SectionGroup title="默认权限模板" description="版主权限仅在其获任命的分区内生效，且不与楼主权限合并。">
        <div className="space-y-3">
          <div>
            <div className="mb-2 text-[14px] font-medium text-[var(--text)]">基础必选权限（至少 1 项）</div>
            <div className="flex flex-wrap gap-2.5">
              {BASE_MOD_PERMS.map((perm) => (
                <label
                  key={perm}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]/45 px-3.5 py-2 text-[14px] cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={value.basePermissions.includes(perm)}
                    onChange={() => toggleBase(perm)}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                  <span>{MOD_PERMISSION_LABELS[perm] ?? perm}</span>
                </label>
              ))}
            </div>
            {permWarn ? (
              <p role="alert" className="mt-1.5 mb-0 text-[13px] text-[var(--danger)]">
                {permWarn}
              </p>
            ) : null}
          </div>

          <div>
            <div className="mb-2 text-[14px] font-medium text-[var(--text)]">可选授予权限</div>
            <div className="flex flex-wrap gap-2.5">
              {OPTIONAL_MOD_PERMS.map((perm) => (
                <label
                  key={perm}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]/45 px-3.5 py-2 text-[14px] cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={value.optionalPermissions.includes(perm)}
                    onChange={() => toggleOptional(perm)}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                  <span>{MOD_PERMISSION_LABELS[perm] ?? perm}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
      </SectionGroup>

      <SectionGroup title="分区禁言时长档位" description="版主执行分区禁言时仅能从以下小时档位中选择（1–72 小时，1–10 个档位）。">
        <TagListEditor
          id="mods-mute-hours"
          label="新增禁言档位（小时）"
          placeholder="输入 1–72 之间的整数，例如 12"
          addLabel="添加档位"
          emptyText="请至少配置 1 个禁言小时档位"
          maxItems={10}
          items={value.muteHours.map(String)}
          formatItem={(item) => `${item} 小时`}
          validateAndNormalize={(raw) => {
            if (!/^\d+$/.test(raw.trim())) {
              return { ok: false, error: "请输入正整数小时数（1–72）" };
            }
            const n = Number.parseInt(raw.trim(), 10);
            if (n < 1 || n > 72) {
              return { ok: false, error: "禁言时长必须在 1 至 72 小时之间" };
            }
            return { ok: true, value: String(n) };
          }}
          onChange={(nextStrings) => {
            const nums = nextStrings
              .map((s) => Number.parseInt(s, 10))
              .filter((n) => Number.isInteger(n) && n >= 1 && n <= 72)
              .sort((a, b) => a - b);
            onChange({ ...value, muteHours: nums });
          }}
        />
        {value.muteHours.length === 0 ? (
          <p role="alert" className="m-0 text-[13px] text-[var(--danger)]">
            至少保留 1 个禁言时长档位才能保存或发布
          </p>
        ) : null}
      </SectionGroup>
    </div>
  );
}

export function TopicAuthorSectionForm({
  value,
  onChange,
}: {
  value: TopicAuthorSection;
  onChange: (next: TopicAuthorSection) => void;
}) {
  return (
    <div className="space-y-5">
      <SectionGroup
        title="楼主自助维护额度"
        description="主题发布者可在自己名下的主题中追加补充说明与推荐高价值楼层，不影响版主治理权限。"
        first
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field id="ta-max-updates" label="每日追加次数上限（1–10 次）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={10}
                value={value.maxUpdatesPerDay}
                onChange={(e) =>
                  onChange({
                    ...value,
                    maxUpdatesPerDay: parseIntField(e.target.value, value.maxUpdatesPerDay),
                  })
                }
              />
            )}
          </Field>
          <Field id="ta-max-chars" label="单次追加字数上限（100–2000 字）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={100}
                max={2000}
                value={value.maxUpdateChars}
                onChange={(e) =>
                  onChange({
                    ...value,
                    maxUpdateChars: parseIntField(e.target.value, value.maxUpdateChars),
                  })
                }
              />
            )}
          </Field>
          <Field id="ta-max-rec" label="推荐楼层上限（0–3 层）" required hint="设为 0 表示关闭楼主推荐楼层功能">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={3}
                value={value.maxRecommendations}
                onChange={(e) =>
                  onChange({
                    ...value,
                    maxRecommendations: parseIntField(e.target.value, value.maxRecommendations),
                  })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>
    </div>
  );
}
