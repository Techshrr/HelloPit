import {
  SETTINGS_SECTION_SCHEMAS,
  type CommunitySection,
  type FeaturesSection,
  type GiveawaysSection,
  type MailSection,
  type ModerationSection,
  type ModeratorsSection,
  type OutboundSection,
  type PrivacySection,
  type RegistrationSection,
  type SeedSection,
  type SeoSection,
  type SiteSection,
  type TopicAuthorSection,
} from "@/contracts/settings";

export type EditableSettingsSection =
  | "site"
  | "registration"
  | "seed"
  | "features"
  | "community"
  | "moderation"
  | "seo"
  | "privacy"
  | "mail"
  | "giveaways"
  | "outbound"
  | "moderators"
  | "topicAuthor";

export interface SettingsSectionValueMap {
  site: SiteSection;
  registration: RegistrationSection;
  seed: SeedSection;
  features: FeaturesSection;
  community: CommunitySection;
  moderation: ModerationSection;
  seo: SeoSection;
  privacy: PrivacySection;
  mail: MailSection;
  giveaways: GiveawaysSection;
  outbound: OutboundSection;
  moderators: ModeratorsSection;
  topicAuthor: TopicAuthorSection;
}

export interface SettingsSectionMeta {
  key: EditableSettingsSection;
  label: string;
  description: string;
}

export const SETTINGS_SECTIONS: ReadonlyArray<SettingsSectionMeta> = [
  { key: "site", label: "站点基础", description: "站名、简称、简介、默认语言、时区、公开性与备案信息" },
  { key: "registration", label: "注册策略", description: "注册开关、注册模式、GitHub 老兵门槛与邀请配额" },
  { key: "seed", label: "种子窗口", description: "种子成员发放时间窗口、关联徽章与展示文案" },
  { key: "features", label: "功能开关", description: "身份登录、搜索运维、成长签到、抽奖活动与互动作品模块启停" },
  { key: "community", label: "社区参数", description: "分页条数、标签上限、热评门槛、图片体积与置顶上限" },
  { key: "moderation", label: "风控与审核", description: "新用户沙盒、发帖冷却、举报折叠阈值与风险分数线" },
  { key: "seo", label: "SEO 与爬虫", description: "搜索与训练爬虫策略、禁用域名、Markdown 镜像与 RSS" },
  { key: "privacy", label: "隐私与数据", description: "可选隐私默认值、账号注销冷静期、导出保留时长与支持语言" },
  { key: "mail", label: "发信偏好", description: "发件人名称、回复邮箱、每日摘要时刻与互动通知默认频次" },
  { key: "giveaways", label: "抽奖全局规则", description: "发起门槛、参与与奖品上限、领奖期限、参与方式与公示策略" },
  { key: "outbound", label: "外链安全", description: "外链确认页有效时间、URL 上限与举报留存周期" },
  { key: "moderators", label: "版主默认策略", description: "默认任期、基础与可选权限、禁言时长档位与置顶期限" },
  { key: "topicAuthor", label: "楼主工具", description: "主题作者每日追加次数、单次字数与推荐楼层上限" },
];

export function isEditableSettingsSection(value: string): value is EditableSettingsSection {
  return SETTINGS_SECTIONS.some((s) => s.key === value);
}

export const COMMON_TIMEZONES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "Asia/Shanghai", label: "中国标准时间（Asia/Shanghai · UTC+8）" },
  { value: "Asia/Hong_Kong", label: "香港时间（Asia/Hong_Kong · UTC+8）" },
  { value: "Asia/Taipei", label: "台北时间（Asia/Taipei · UTC+8）" },
  { value: "Asia/Singapore", label: "新加坡时间（Asia/Singapore · UTC+8）" },
  { value: "Asia/Tokyo", label: "东京时间（Asia/Tokyo · UTC+9）" },
  { value: "UTC", label: "协调世界时（UTC）" },
  { value: "Europe/London", label: "伦敦时间（Europe/London）" },
  { value: "Europe/Berlin", label: "柏林时间（Europe/Berlin）" },
  { value: "America/New_York", label: "美东时间（America/New_York）" },
  { value: "America/Los_Angeles", label: "美西时间（America/Los_Angeles）" },
];

const FIELD_LABELS_BY_SECTION: Record<EditableSettingsSection, Record<string, string>> = {
  site: {
    name: "站点名称",
    shortName: "站点简称",
    description: "站点简介",
    locale: "默认语言",
    timezone: "默认时区",
    public: "公开访问",
    contactEmail: "联系邮箱",
    icp: "ICP 备案号",
    policeRecord: "网安备案号",
  },
  registration: {
    enabled: "启用新用户注册",
    mode: "注册模式",
    githubVeteran: "启用 GitHub 老兵快速通道",
    minDays: "GitHub 账号最少注册天数",
    minPublicRepos: "GitHub 最少公开仓库数",
    monthlyInvites: "月度邀请配额",
    inviteDays: "邀请码有效天数",
    pendingMinutes: "待验证过期分钟",
  },
  seed: {
    enabled: "启用种子窗口",
    launchAt: "窗口启动时间",
    windowDays: "窗口持续天数",
    badge: "关联徽章标识",
    label: "种子标签文案",
  },
  features: {
    google: "Google 登录",
    github: "GitHub 登录",
    oneTap: "Google 一键登录",
    turnstile: "Turnstile 人机验证",
    editorTelemetry: "编辑器遥测",
    analytics: "站内匿名统计",
    onlineUpgrade: "受控在线升级",
    meilisearch: "Meilisearch 全文检索",
    growth: "成长与等级体系",
    checkin: "每日签到",
    repair: "签到补签",
    tasks: "社区任务",
    rankings: "社区排行榜",
    giveaways: "抽奖活动总开关",
    memberGiveaways: "允许成员发起抽奖",
    physicalPrizes: "允许实物奖品",
    works: "互动作品总开关",
    workSubmissions: "允许会员提交作品",
    workRuntime: "允许站内受控模块运行",
    workFeatured: "发现页精选展位",
    workSampleGallery: "官方体验示例页",
    workImageUpload: "作品图片安全上传",
  },
  community: {
    topicsPerPage: "每页主题数",
    repliesPerPage: "每页回复数",
    maxTags: "每帖标签上限",
    hotThreshold: "热评点赞阈值",
    hotLimit: "热评展示上限",
    maxImageBytes: "单张图片体积上限",
    maxPinCount: "置顶主题上限",
  },
  moderation: {
    sandboxDays: "新用户沙盒天数",
    requiredLikes: "出沙盒所需点赞数",
    topicCooldownSeconds: "发帖冷却秒数",
    replyCooldownSeconds: "回复冷却秒数",
    dailyReplies: "沙盒每日回复上限",
    foldMinReports: "举报自动折叠人数",
    trustedReputation: "可信成员信誉线",
    reviewAbove: "进入人工审核风险分",
    inspectFrom: "进入抽检风险分",
  },
  seo: {
    searchBots: "搜索引擎爬虫策略",
    trainingBots: "AI 训练爬虫策略",
    blockedDomains: "禁用引用域名列表",
    markdown: "公开 Markdown 镜像",
    feed: "公开 RSS / Atom Feed",
  },
  privacy: {
    optionalDefault: "可选隐私项默认开启",
    deletionGraceDays: "账号注销冷静期（天）",
    exportHours: "导出文件保留时长（小时）",
    languages: "支持语言列表",
  },
  mail: {
    fromNameOverride: "发件人显示名覆盖",
    fromEmail: "发件邮箱",
    replyTo: "回复邮箱",
    digestHour: "每日摘要发送时刻",
    interactionDefault: "互动通知默认频次",
  },
  giveaways: {
    minHostLevel: "发起人最低等级",
    minHostDays: "发起人最少注册天数",
    maxEntries: "单场参与人数上限",
    maxUnits: "单场奖品总份数上限",
    maxPrizeKinds: "单场奖品种类上限",
    claimDays: "中奖领奖期限（天）",
    maxReplacementRounds: "递补开奖轮数上限",
    entryCost: "报名费用",
    entriesPerUser: "每人参与次数上限",
    entryModes: "允许的参与方式",
    defaultLinkedMode: "主题关联默认方式",
    minChars: "评论/口令最少有效字数",
    allowOp: "允许楼主参与抽奖",
    resultVisibility: "中奖结果公示方式",
    requireExplicitConsent: "强制显式同意规则",
  },
  outbound: {
    mode: "跳转模式",
    allowAutomaticRedirect: "允许自动跳转",
    maxUrlBytes: "最大 URL 字节数",
    challengeSeconds: "确认页有效期（秒）",
    legacyRefSeconds: "旧引用兼容时长（秒）",
    reportRetentionDays: "外链举报留存天数",
  },
  moderators: {
    defaultTermDays: "默认任期天数",
    invitationDays: "任命邀请有效期（天）",
    basePermissions: "基础必选权限",
    optionalPermissions: "可选授予权限",
    muteHours: "禁言时长档位（小时）",
    maxPinDays: "版主最长置顶天数",
  },
  topicAuthor: {
    maxUpdatesPerDay: "每日追加补充次数",
    maxUpdateChars: "单次追加字数上限",
    maxRecommendations: "推荐楼层数量上限",
  },
};

export function settingsFieldLabel(section: EditableSettingsSection, fieldPath: string): string {
  const map = FIELD_LABELS_BY_SECTION[section];
  if (map[fieldPath]) return map[fieldPath];
  const prefix = `${section}.`;
  const normalized = fieldPath.startsWith(prefix) ? fieldPath.slice(prefix.length) : fieldPath;
  if (map[normalized]) return map[normalized];
  const head = normalized.split(".")[0] ?? normalized;
  if (map[head]) return `${map[head]}（${normalized}）`;
  return normalized;
}

export function formatDiffValue(raw: string): string {
  if (raw === "true") return "开启";
  if (raw === "false") return "关闭";
  if (raw === "null" || raw === "undefined" || raw === "") return "未设置";
  return raw;
}

export function validateSectionValues(
  section: EditableSettingsSection,
  values: unknown,
): { ok: true; data: Record<string, unknown> } | { ok: false; errors: string[] } {
  const schema = SETTINGS_SECTION_SCHEMAS[section];
  const parsed = schema.safeParse(values);
  if (parsed.success) {
    return { ok: true, data: parsed.data as Record<string, unknown> };
  }
  const errors = parsed.error.issues.map((issue) => {
    const pathKey = issue.path.join(".");
    const label = pathKey ? settingsFieldLabel(section, pathKey) : "当前分区";
    return `${label}：${issue.message}`;
  });
  return { ok: false, errors };
}
