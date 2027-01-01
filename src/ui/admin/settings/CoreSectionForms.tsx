"use client";

import * as React from "react";
import type {
  CommunitySection,
  FeaturesSection,
  ModerationSection,
  RegistrationSection,
  SeedSection,
  SiteSection,
} from "@/contracts/settings";
import { Button, Field, Input, Select, Textarea } from "@/ui/primitives";
import { fromDatetimeLocalValue, toDatetimeLocalValue } from "../format";
import { COMMON_TIMEZONES } from "./section-meta";
import { parseIntField, SectionGroup, ToggleSwitchRow } from "./FormControls";

const COMMON_TZ_SET = new Set(COMMON_TIMEZONES.map((t) => t.value));

export function SiteSectionForm({
  value,
  onChange,
}: {
  value: SiteSection;
  onChange: (next: SiteSection) => void;
}) {
  const [forceCustomTz, setForceCustomTz] = React.useState(false);
  const customTzMode = forceCustomTz || !COMMON_TZ_SET.has(value.timezone);
  const tzValid = /^[A-Za-z0-9_+\-/]+$/.test(value.timezone.trim());

  return (
    <div className="space-y-5">
      <SectionGroup title="基本标识" description="显示在导航栏、页脚、页面标题与社交分享卡片中。" first>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            id="site-name"
            label="站点名称"
            required
            hint="2–40 个字符，实时排字展示"
            error={value.name.trim().length < 2 || value.name.trim().length > 40 ? "站名须为 2–40 个字符" : undefined}
          >
            {(props) => (
              <Input
                {...props}
                maxLength={40}
                value={value.name}
                onChange={(e) => onChange({ ...value, name: e.target.value })}
              />
            )}
          </Field>
          <Field
            id="site-short-name"
            label="站点简称"
            required
            hint="1–12 个字符，用于窄屏与通知前缀"
            error={value.shortName.trim().length < 1 || value.shortName.trim().length > 12 ? "简称须为 1–12 个字符" : undefined}
          >
            {(props) => (
              <Input
                {...props}
                maxLength={12}
                value={value.shortName}
                onChange={(e) => onChange({ ...value, shortName: e.target.value })}
              />
            )}
          </Field>
        </div>
        <Field
          id="site-description"
          label="站点简介"
          required
          hint={`10–160 个字符，当前 ${value.description.trim().length} 字`}
          error={
            value.description.trim().length < 10 || value.description.trim().length > 160
              ? "简介须为 10–160 个字符"
              : undefined
          }
        >
          {(props) => (
            <Textarea
              {...props}
              rows={3}
              maxLength={160}
              value={value.description}
              onChange={(e) => onChange({ ...value, description: e.target.value })}
            />
          )}
        </Field>
      </SectionGroup>

      <SectionGroup title="语言、时区与访问权限" description="决定全站默认日期展示与访客可见性。">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="site-locale" label="默认语言" required>
            {(props) => (
              <Select
                {...props}
                value={value.locale}
                onChange={(e) => onChange({ ...value, locale: e.target.value as SiteSection["locale"] })}
              >
                <option value="zh-CN">简体中文（zh-CN）</option>
                <option value="en">English（en）</option>
              </Select>
            )}
          </Field>

          <Field
            id="site-timezone-select"
            label="默认时区"
            required
            hint="用于签到自然日、每日摘要与后台时间展示"
            error={customTzMode && !tzValid ? "请输入合法 IANA 时区标识，例如 Asia/Shanghai" : undefined}
          >
            {(props) => (
              <div className="space-y-2">
                <Select
                  {...props}
                  value={customTzMode ? "__custom__" : value.timezone}
                  onChange={(e) => {
                    if (e.target.value === "__custom__") {
                      setForceCustomTz(true);
                    } else {
                      setForceCustomTz(false);
                      onChange({ ...value, timezone: e.target.value });
                    }
                  }}
                >
                  {COMMON_TIMEZONES.map((tz) => (
                    <option key={tz.value} value={tz.value}>
                      {tz.label}
                    </option>
                  ))}
                  <option value="__custom__">自定义 IANA 时区…</option>
                </Select>
                {customTzMode ? (
                  <Input
                    aria-label="自定义时区标识"
                    placeholder="例如 Asia/Chongqing 或 UTC"
                    value={value.timezone}
                    onChange={(e) => onChange({ ...value, timezone: e.target.value })}
                  />
                ) : null}
              </div>
            )}
          </Field>
        </div>

        <ToggleSwitchRow
          id="site-public"
          label="公开访问社区"
          description="开启后未登录访客可浏览公开主题与板块；关闭后仅登录成员可访问。"
          checked={value.public}
          onChange={(checked) => onChange({ ...value, public: checked })}
        />
      </SectionGroup>

      <SectionGroup title="联系与合规备案" description="均可选填，展示在站点页脚与法律文档页面。">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field id="site-contact-email" label="公开联系邮箱" hint="留空则不展示">
            {(props) => (
              <Input
                {...props}
                type="email"
                placeholder="admin@example.com"
                value={value.contactEmail ?? ""}
                onChange={(e) =>
                  onChange({ ...value, contactEmail: e.target.value.trim() ? e.target.value : null })
                }
              />
            )}
          </Field>
          <Field id="site-icp" label="ICP 备案号" hint="最多 80 字符">
            {(props) => (
              <Input
                {...props}
                maxLength={80}
                placeholder="例如 京ICP备XXXXXXXX号"
                value={value.icp ?? ""}
                onChange={(e) => onChange({ ...value, icp: e.target.value.trim() ? e.target.value : null })}
              />
            )}
          </Field>
          <Field id="site-police" label="网安备案号" hint="最多 80 字符">
            {(props) => (
              <Input
                {...props}
                maxLength={80}
                placeholder="例如 京公网安备XXXXXXXX号"
                value={value.policeRecord ?? ""}
                onChange={(e) =>
                  onChange({ ...value, policeRecord: e.target.value.trim() ? e.target.value : null })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>
    </div>
  );
}

export function RegistrationSectionForm({
  value,
  onChange,
}: {
  value: RegistrationSection;
  onChange: (next: RegistrationSection) => void;
}) {
  return (
    <div className="space-y-5">
      <SectionGroup title="注册入口与模式" description="控制新用户加入方式，随时可切换或暂停注册。" first>
        <ToggleSwitchRow
          id="reg-enabled"
          label="启用新用户注册"
          description="关闭后所有新注册入口将暂停受理，不影响现有账号登录。"
          checked={value.enabled}
          onChange={(checked) => onChange({ ...value, enabled: checked })}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="reg-mode" label="注册模式" required hint="混合模式允许直接通道与邀请码并行">
            {(props) => (
              <Select
                {...props}
                value={value.mode}
                onChange={(e) =>
                  onChange({ ...value, mode: e.target.value as RegistrationSection["mode"] })
                }
              >
                <option value="open">开放注册</option>
                <option value="hybrid">混合模式（开放 + 邀请）</option>
                <option value="invite_only">仅限邀请</option>
                <option value="closed">关闭注册</option>
              </Select>
            )}
          </Field>
          <Field id="reg-pending-minutes" label="待验证账号保留分钟（5–120）" required hint="超时未验证邮箱需重新提交">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={5}
                max={120}
                value={value.pendingMinutes}
                onChange={(e) =>
                  onChange({ ...value, pendingMinutes: parseIntField(e.target.value, value.pendingMinutes) })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>

      <SectionGroup title="GitHub 老兵门槛" description="在仅邀请或混合模式下，满足条件的 GitHub 账号可免邀请加入。">
        <ToggleSwitchRow
          id="reg-github-veteran"
          label="开启 GitHub 老兵通道"
          description="根据账号注册时长与公开仓库数自动识别老兵资格。"
          checked={value.githubVeteran}
          onChange={(checked) => onChange({ ...value, githubVeteran: checked })}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="reg-min-days" label="GitHub 最少注册天数（0–3650）">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={3650}
                value={value.minDays}
                onChange={(e) => onChange({ ...value, minDays: parseIntField(e.target.value, value.minDays) })}
              />
            )}
          </Field>
          <Field id="reg-min-repos" label="最少公开仓库数（0–1000）">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={1000}
                value={value.minPublicRepos}
                onChange={(e) =>
                  onChange({ ...value, minPublicRepos: parseIntField(e.target.value, value.minPublicRepos) })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>

      <SectionGroup title="成员邀请配额" description="控制符合条件成员每月可签发的邀请码数量与有效期。">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="reg-monthly-invites" label="月度邀请配额（0–50）" hint="设为 0 表示暂停普通成员发码">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={50}
                value={value.monthlyInvites}
                onChange={(e) =>
                  onChange({ ...value, monthlyInvites: parseIntField(e.target.value, value.monthlyInvites) })
                }
              />
            )}
          </Field>
          <Field id="reg-invite-days" label="邀请码有效期（1–90 天）">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={90}
                value={value.inviteDays}
                onChange={(e) =>
                  onChange({ ...value, inviteDays: parseIntField(e.target.value, value.inviteDays) })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>
    </div>
  );
}

export function SeedSectionForm({
  value,
  onChange,
}: {
  value: SeedSection;
  onChange: (next: SeedSection) => void;
}) {
  return (
    <div className="space-y-5">
      <SectionGroup title="种子成员窗口" description="在社区启动初期加入的成员将自动获得专属标识与徽章。" first>
        <ToggleSwitchRow
          id="seed-enabled"
          label="启用种子成员窗口"
          description="开启后在启动时间起的窗口天数内注册并通过验证的成员将自动授予种子徽章。"
          checked={value.enabled}
          onChange={(checked) => onChange({ ...value, enabled: checked })}
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="seed-launch-at" label="窗口启动时间" hint="留空表示以站点首次上线时间为准">
            {(props) => (
              <div className="flex items-center gap-2">
                <Input
                  {...props}
                  type="datetime-local"
                  value={toDatetimeLocalValue(value.launchAt)}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      launchAt: e.target.value ? fromDatetimeLocalValue(e.target.value) : null,
                    })
                  }
                />
                {value.launchAt ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => onChange({ ...value, launchAt: null })}
                  >
                    清空
                  </Button>
                ) : null}
              </div>
            )}
          </Field>

          <Field id="seed-window-days" label="窗口持续天数（1–365 天）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={365}
                value={value.windowDays}
                onChange={(e) =>
                  onChange({ ...value, windowDays: parseIntField(e.target.value, value.windowDays) })
                }
              />
            )}
          </Field>

          <Field id="seed-badge" label="关联徽章标识（Slug）" required hint="小写字母、数字、连字符或下划线">
            {(props) => (
              <Input
                {...props}
                value={value.badge}
                onChange={(e) => onChange({ ...value, badge: e.target.value })}
              />
            )}
          </Field>

          <Field id="seed-label" label="种子标签展示文案（1–20 字）" required>
            {(props) => (
              <Input
                {...props}
                maxLength={20}
                value={value.label}
                onChange={(e) => onChange({ ...value, label: e.target.value })}
              />
            )}
          </Field>
        </div>
      </SectionGroup>
    </div>
  );
}

const FEATURE_GROUPS: ReadonlyArray<{
  title: string;
  description: string;
  items: ReadonlyArray<{ key: keyof FeaturesSection; label: string; desc: string; note?: string }>;
}> = [
  {
    title: "身份与登录",
    description: "第三方 OAuth 与反机器人验证，需在「登录与认证」中配置对应密钥后生效。",
    items: [
      { key: "google", label: "Google 登录", desc: "允许用户使用 Google 账号登录或绑定" },
      { key: "github", label: "GitHub 登录", desc: "允许使用 GitHub 登录与老兵门槛校验" },
      { key: "oneTap", label: "Google 一键登录", desc: "访客页展示 Google One Tap 快捷弹窗" },
      { key: "turnstile", label: "Turnstile 人机验证", desc: "在注册、发帖等敏感入口启用人机挑战" },
    ],
  },
  {
    title: "搜索与运维",
    description: "全文检索引擎、匿名统计与受控升级能力。",
    items: [
      { key: "meilisearch", label: "Meilisearch 全文检索", desc: "关闭或不可用时自动平滑回退数据库检索" },
      { key: "analytics", label: "站内匿名统计", desc: "统计页面浏览趋势，不收集第三方追踪 Cookie" },
      { key: "editorTelemetry", label: "编辑器性能遥测", desc: "采集编辑器渲染耗时以辅助排障" },
      { key: "onlineUpgrade", label: "受控在线升级", desc: "开放所有者端签名预检与升级操作入口" },
    ],
  },
  {
    title: "成长与签到",
    description: "社区等级、签到日历、任务系统与排行榜总开关。",
    items: [
      { key: "growth", label: "成长与等级体系", desc: "启用 XP 成长值与 Lv.1–10 等级权益" },
      { key: "checkin", label: "每日签到", desc: "允许成员每日签到累计实签天数与经验" },
      { key: "repair", label: "签到补签", desc: "允许消耗月度补签额度补齐历史漏签日期" },
      { key: "tasks", label: "社区任务", desc: "展示并结算一次性、每日与终身成就任务" },
      { key: "rankings", label: "社区排行榜", desc: "公开展示等级、实签、贡献与活跃榜单" },
    ],
  },
  {
    title: "抽奖活动",
    description: "控制官方抽奖、成员发起抽奖与实物奖品发货能力。",
    items: [
      { key: "giveaways", label: "抽奖活动总开关", desc: "关闭后隐藏全站抽奖入口并停止新报名" },
      { key: "memberGiveaways", label: "允许成员发起抽奖", desc: "达到门槛的普通成员可提交活动审核" },
      { key: "physicalPrizes", label: "允许实物奖品", desc: "开放实物类奖品及私密收件信息履约流程" },
    ],
  },
  {
    title: "互动作品扩展",
    description: "控制互动作品展区、投稿审核、受控模块运行、精选展位与作品图片安全上传。",
    items: [
      { key: "works", label: "互动作品总开关", desc: "关闭后隐藏前台作品与发现入口，历史记录保持只读" },
      { key: "workSubmissions", label: "允许会员提交作品", desc: "允许登录成员提交作品草稿及新版本进入审核队列" },
      { key: "workRuntime", label: "允许站内受控模块运行", desc: "启用维护者审过源码与依赖的 4 个固定模块" },
      { key: "workFeatured", label: "发现页精选展位", desc: "在发现页展示由管理员显式设置的精选作品" },
      { key: "workSampleGallery", label: "官方体验示例页", desc: "展示官方内置模块体验示例，不含虚构用户或数据" },
      {
        key: "workImageUpload",
        label: "作品图片安全上传",
        desc: "新上传静态图先隔离、查毒、重编码并经人工复核后展示派生副本",
        note: "需独立 ClamAV 扫描服务且病毒库龄 ≤ 48 小时；未配置扫描服务时保持关闭并支持纯文字演示与官方模块。",
      },
    ],
  },
];

export function FeaturesSectionForm({
  value,
  onChange,
}: {
  value: FeaturesSection;
  onChange: (next: FeaturesSection) => void;
}) {
  return (
    <div className="space-y-5">
      {FEATURE_GROUPS.map((group, idx) => (
        <SectionGroup
          key={group.title}
          title={group.title}
          description={group.description}
          first={idx === 0}
        >
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {group.items.map((item) => (
              <div key={item.key} className="space-y-1.5">
                <ToggleSwitchRow
                  id={`feat-${item.key}`}
                  label={item.label}
                  description={item.desc}
                  checked={value[item.key]}
                  onChange={(checked) => onChange({ ...value, [item.key]: checked })}
                />
                {item.note ? (
                  <p className="m-0 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-[12px] leading-5 text-[var(--warn-text)]">
                    {item.note}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        </SectionGroup>
      ))}
    </div>
  );
}

const MIN_IMAGE_BYTES = 102_400; // 0.1 MB (100 KiB)
const MAX_IMAGE_BYTES = 10_485_760; // 10 MB

export function CommunitySectionForm({
  value,
  onChange,
}: {
  value: CommunitySection;
  onChange: (next: CommunitySection) => void;
}) {
  const imageMb = Number((value.maxImageBytes / (1024 * 1024)).toFixed(2));

  const setImageMb = (mb: number) => {
    if (!Number.isFinite(mb)) return;
    const rawBytes = Math.round(mb * 1024 * 1024);
    const clamped = Math.min(MAX_IMAGE_BYTES, Math.max(MIN_IMAGE_BYTES, rawBytes));
    onChange({ ...value, maxImageBytes: clamped });
  };

  return (
    <div className="space-y-5">
      <SectionGroup title="列表与阅读分页" description="控制主题列表和楼层详情单页加载条数。" first>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field id="comm-topics-per-page" label="每页主题数（10–50）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={10}
                max={50}
                value={value.topicsPerPage}
                onChange={(e) =>
                  onChange({ ...value, topicsPerPage: parseIntField(e.target.value, value.topicsPerPage) })
                }
              />
            )}
          </Field>
          <Field id="comm-replies-per-page" label="每页回复数（10–50）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={10}
                max={50}
                value={value.repliesPerPage}
                onChange={(e) =>
                  onChange({ ...value, repliesPerPage: parseIntField(e.target.value, value.repliesPerPage) })
                }
              />
            )}
          </Field>
          <Field id="comm-max-tags" label="每帖标签上限（1–3）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={3}
                value={value.maxTags}
                onChange={(e) => onChange({ ...value, maxTags: parseIntField(e.target.value, value.maxTags) })}
              />
            )}
          </Field>
        </div>
      </SectionGroup>

      <SectionGroup title="热评与置顶" description="达到点赞阈值的回复将摘录为热评展示。">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field id="comm-hot-threshold" label="热评点赞阈值（1–100）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={100}
                value={value.hotThreshold}
                onChange={(e) =>
                  onChange({ ...value, hotThreshold: parseIntField(e.target.value, value.hotThreshold) })
                }
              />
            )}
          </Field>
          <Field id="comm-hot-limit" label="热评展示上限（1–10）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={10}
                value={value.hotLimit}
                onChange={(e) => onChange({ ...value, hotLimit: parseIntField(e.target.value, value.hotLimit) })}
              />
            )}
          </Field>
          <Field id="comm-max-pin" label="全局置顶上限（0–10）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={10}
                value={value.maxPinCount}
                onChange={(e) =>
                  onChange({ ...value, maxPinCount: parseIntField(e.target.value, value.maxPinCount) })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>

      <SectionGroup title="图片上传体积限制" description="单张附件上传允许的最大体积，内部精确换算为字节保存。">
        <div className="space-y-3 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]/45 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="comm-max-image-range" className="text-[14px] font-medium text-[var(--text)]">
              单张图片上限（0.1 – 10 MB）
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="comm-max-image-number"
                aria-label="单张图片上限（MB）"
                type="number"
                step={0.1}
                min={0.1}
                max={10}
                value={imageMb}
                onChange={(e) => setImageMb(Number.parseFloat(e.target.value))}
                className="w-24"
              />
              <span className="text-[13px] text-[var(--muted)]">MB</span>
            </div>
          </div>
          <input
            id="comm-max-image-range"
            type="range"
            min={0.1}
            max={10}
            step={0.1}
            value={imageMb}
            onChange={(e) => setImageMb(Number.parseFloat(e.target.value))}
            className="w-full accent-[var(--accent)] cursor-pointer"
          />
          <div className="flex flex-wrap items-center justify-between text-[12px] text-[var(--muted)]">
            <span>最小 0.1 MB（102,400 字节）</span>
            <span className="of-num font-mono">当前精确值：{value.maxImageBytes.toLocaleString("zh-CN")} 字节</span>
            <span>最大 10 MB（10,485,760 字节）</span>
          </div>
        </div>
      </SectionGroup>
    </div>
  );
}

export function ModerationSectionForm({
  value,
  onChange,
}: {
  value: ModerationSection;
  onChange: (next: ModerationSection) => void;
}) {
  const scoreInvalid = value.inspectFrom > value.reviewAbove;

  return (
    <div className="space-y-5">
      <SectionGroup title="新用户沙盒与冷却" description="限制新注册账号的初始发帖频率，降低垃圾内容风险。" first>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field id="mod-sandbox-days" label="沙盒期天数（1–90 天）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={90}
                value={value.sandboxDays}
                onChange={(e) =>
                  onChange({ ...value, sandboxDays: parseIntField(e.target.value, value.sandboxDays) })
                }
              />
            )}
          </Field>
          <Field id="mod-required-likes" label="提前出沙盒所需点赞（1–50）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={50}
                value={value.requiredLikes}
                onChange={(e) =>
                  onChange({ ...value, requiredLikes: parseIntField(e.target.value, value.requiredLikes) })
                }
              />
            )}
          </Field>
          <Field id="mod-daily-replies" label="沙盒每日回复上限（1–100）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={100}
                value={value.dailyReplies}
                onChange={(e) =>
                  onChange({ ...value, dailyReplies: parseIntField(e.target.value, value.dailyReplies) })
                }
              />
            )}
          </Field>
          <Field id="mod-topic-cooldown" label="发帖冷却时长（60–86400 秒）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={60}
                max={86400}
                value={value.topicCooldownSeconds}
                onChange={(e) =>
                  onChange({
                    ...value,
                    topicCooldownSeconds: parseIntField(e.target.value, value.topicCooldownSeconds),
                  })
                }
              />
            )}
          </Field>
          <Field id="mod-reply-cooldown" label="回复冷却时长（10–3600 秒）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={10}
                max={3600}
                value={value.replyCooldownSeconds}
                onChange={(e) =>
                  onChange({
                    ...value,
                    replyCooldownSeconds: parseIntField(e.target.value, value.replyCooldownSeconds),
                  })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>

      <SectionGroup title="举报与信誉阈值" description="控制社区自治折叠门槛与高信誉免审基线。">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="mod-fold-reports" label="举报折叠人数阈值（2–20 人）" required hint="达到该独立举报人数后内容自动折叠待审">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={2}
                max={20}
                value={value.foldMinReports}
                onChange={(e) =>
                  onChange({ ...value, foldMinReports: parseIntField(e.target.value, value.foldMinReports) })
                }
              />
            )}
          </Field>
          <Field id="mod-trusted-rep" label="可信成员信誉值（10–10000）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={10}
                max={10000}
                value={value.trustedReputation}
                onChange={(e) =>
                  onChange({
                    ...value,
                    trustedReputation: parseIntField(e.target.value, value.trustedReputation),
                  })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>

      <SectionGroup
        title="风险评分分界线"
        description="抽检分值必须小于或等于复审分值（抽检分值 ≤ 复审分值）。"
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            id="mod-inspect-from"
            label="进入抽检队列分值（10–95）"
            required
            hint="高于此分值且低于复审线的内容进入事后抽检"
            error={scoreInvalid ? "抽检分值不得高于进入人工审核分值，请调低抽检分值或调高复审分值" : undefined}
          >
            {(props) => (
              <Input
                {...props}
                type="number"
                min={10}
                max={95}
                value={value.inspectFrom}
                onChange={(e) =>
                  onChange({ ...value, inspectFrom: parseIntField(e.target.value, value.inspectFrom) })
                }
              />
            )}
          </Field>
          <Field
            id="mod-review-above"
            label="进入人工审核分值（50–100）"
            required
            hint="达到或超过此分值的内容先审后发"
            error={scoreInvalid ? "人工审核分值须大于等于抽检分值" : undefined}
          >
            {(props) => (
              <Input
                {...props}
                type="number"
                min={50}
                max={100}
                value={value.reviewAbove}
                onChange={(e) =>
                  onChange({ ...value, reviewAbove: parseIntField(e.target.value, value.reviewAbove) })
                }
              />
            )}
          </Field>
        </div>

        <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]/50 px-3.5 py-2.5 text-[13px] text-[var(--muted)]">
          当前区间划分：
          <span className="of-num font-medium text-[var(--text)]"> 0–{Math.max(0, value.inspectFrom - 1)} 直接发布</span>
          {" · "}
          <span className="of-num font-medium text-[var(--warn-text)]">
            {value.inspectFrom}–{Math.max(value.inspectFrom, value.reviewAbove - 1)} 事后抽检
          </span>
          {" · "}
          <span className="of-num font-medium text-[var(--danger)]"> {value.reviewAbove}–100 人工审核</span>
        </div>
      </SectionGroup>
    </div>
  );
}
