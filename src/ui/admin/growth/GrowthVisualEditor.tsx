"use client";

import * as React from "react";
import { AlertTriangle, Plus, ShieldAlert, Trash2 } from "lucide-react";
import {
  GrowthEventsSchema,
  GrowthLevelsArraySchema,
  GrowthRepairSchema,
  type GrowthSection,
} from "@/contracts/settings";
import { Button, Field, Input } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";
import { parseIntField, SectionGroup } from "../settings/FormControls";

export interface GrowthRulesValue {
  levels: GrowthSection["levels"];
  events: GrowthSection["events"];
  repair: GrowthSection["repair"];
}

export interface GrowthValidationResult {
  ok: boolean;
  errors: string[];
  rowErrors: Record<number, string[]>;
}

export function validateGrowthRules(value: GrowthRulesValue): GrowthValidationResult {
  const errors: string[] = [];
  const rowErrors: Record<number, string[]> = {};

  const pushRowErr = (idx: number, msg: string) => {
    if (!rowErrors[idx]) rowErrors[idx] = [];
    rowErrors[idx].push(msg);
    errors.push(`Lv.${idx + 1}：${msg}`);
  };

  if (value.levels.length === 0) {
    errors.push("至少需要配置 1 个等级档位（Lv.1）");
  }

  for (let i = 0; i < value.levels.length; i++) {
    const cur = value.levels[i]!;
    if (!cur.name.trim() || cur.name.trim().length > 20) {
      pushRowErr(i, "等级名称须为 1–20 个字符");
    }
    if (i === 0) {
      if (cur.level !== 1) pushRowErr(i, "首档等级编号必须为 1");
      if (cur.minXp !== 0) pushRowErr(i, "首档 Lv.1 的最低 XP 必须为 0");
    } else {
      const prev = value.levels[i - 1]!;
      if (cur.level !== prev.level + 1) {
        pushRowErr(i, "等级编号必须连续递增");
      }
      if (cur.minXp <= prev.minXp) {
        pushRowErr(i, `最低 XP（${cur.minXp}）必须严格高于上一档（${prev.minXp}）`);
      }
      if (
        cur.benefits.maxDrafts < prev.benefits.maxDrafts ||
        cur.benefits.signatureMax < prev.benefits.signatureMax ||
        cur.benefits.pins < prev.benefits.pins
      ) {
        pushRowErr(i, "草稿上限、签名长度与置顶数须单调不降，不得低于上一档");
      }
    }
  }

  const levelsCheck = GrowthLevelsArraySchema.safeParse(value.levels);
  if (!levelsCheck.success) {
    for (const issue of levelsCheck.error.issues) {
      const msg = `等级配置：${issue.message}`;
      if (!errors.some((e) => e.includes(issue.message))) {
        errors.push(msg);
      }
    }
  }

  const eventsCheck = GrowthEventsSchema.safeParse(value.events);
  if (!eventsCheck.success) {
    for (const issue of eventsCheck.error.issues) {
      errors.push(`经验奖励（${issue.path.join(".")}）：${issue.message}`);
    }
  }

  const repairCheck = GrowthRepairSchema.safeParse(value.repair);
  if (!repairCheck.success) {
    for (const issue of repairCheck.error.issues) {
      errors.push(`补签配额（${issue.path.join(".")}）：${issue.message}`);
    }
  }

  return { ok: errors.length === 0, errors, rowErrors };
}

export function GrowthVisualEditor({
  value,
  validation,
  onChange,
}: {
  value: GrowthRulesValue;
  validation: GrowthValidationResult;
  onChange: (next: GrowthRulesValue) => void;
}) {
  const updateLevel = (
    idx: number,
    updater: (cur: GrowthRulesValue["levels"][number]) => GrowthRulesValue["levels"][number],
  ) => {
    const nextLevels = value.levels.map((item, i) => (i === idx ? updater(item) : item));
    onChange({ ...value, levels: nextLevels });
  };

  const handleAddLevel = () => {
    if (value.levels.length >= 20) return;
    const last = value.levels[value.levels.length - 1];
    const nextLevelNum = last ? last.level + 1 : 1;
    const nextMinXp = last ? Math.max(last.minXp + 50, Math.round(last.minXp * 1.5)) : 0;
    const nextItem: GrowthRulesValue["levels"][number] = {
      level: nextLevelNum,
      name: `等级 ${nextLevelNum}`,
      minXp: nextLevelNum === 1 ? 0 : Math.min(1_000_000, nextMinXp),
      benefits: last
        ? { ...last.benefits }
        : {
            maxDrafts: 10,
            signatureMax: 0,
            pins: 0,
            frame: false,
            customColor: false,
            applyGiveaway: false,
          },
    };
    onChange({ ...value, levels: [...value.levels, nextItem] });
  };

  const handleRemoveLastLevel = () => {
    if (value.levels.length <= 1) return;
    onChange({ ...value, levels: value.levels.slice(0, -1) });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)]/65 px-4 py-3 text-[13px] text-[var(--muted)]">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text)]" strokeWidth={1.8} aria-hidden="true" />
        <div>
          <span className="font-semibold text-[var(--text)]">成长边界约束：</span>
          成长值（XP）仅用于记录社区活跃与解锁基础体验权益，严禁将成长值等同于货币/钱包，亦不得按等级自动授予版主或后台管理角色。
        </div>
      </div>

      {!validation.ok ? (
        <div
          role="alert"
          className="rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3.5 text-[13px] text-[var(--danger)]"
        >
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>当前成长规则存在 {validation.errors.length} 项待修正问题</span>
          </div>
          <ul className="mt-1.5 mb-0 list-disc space-y-0.5 pl-5">
            {validation.errors.slice(0, 8).map((err) => (
              <li key={err}>{err}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* 等级规则可视化表格 */}
      <SectionGroup
        title={`等级门槛与权益（共 ${value.levels.length} 档）`}
        description="等级编号连续递增、首档 Lv.1 最低 XP 固定为 0，后续最低 XP 严格递增，草稿/签名/置顶权益须单调不降。"
        first
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={value.levels.length >= 20}
            onClick={handleAddLevel}
          >
            <Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>添加下一档（Lv.{value.levels.length + 1}）</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={value.levels.length <= 1}
            onClick={handleRemoveLastLevel}
          >
            <Trash2 className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>删除末档</span>
          </Button>
        </div>

        <div className="of-table-scroll rounded-[var(--radius-control)] border border-[var(--border)]">
          <table className="w-full min-w-[820px] border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-[var(--border)] bg-[var(--soft)]/80 text-left text-[12px] font-semibold text-[var(--muted)]">
                <th className="px-3 py-2.5">等级</th>
                <th className="px-3 py-2.5">等级名称</th>
                <th className="px-3 py-2.5">最低 XP</th>
                <th className="px-3 py-2.5">草稿上限</th>
                <th className="px-3 py-2.5">签名长度</th>
                <th className="px-3 py-2.5">置顶数</th>
                <th className="px-3 py-2.5 text-center">头像框</th>
                <th className="px-3 py-2.5 text-center">自定义色</th>
                <th className="px-3 py-2.5 text-center">可发起抽奖</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {value.levels.map((lv, idx) => {
                const rowErrs = validation.rowErrors[idx];
                const hasRowErr = Boolean(rowErrs && rowErrs.length > 0);
                return (
                  <React.Fragment key={lv.level}>
                    <tr className={cn(hasRowErr && "bg-[var(--danger-soft)]/35")}>
                      <td className="of-num px-3 py-2 font-semibold text-[var(--text)] whitespace-nowrap">
                        Lv.{lv.level}
                      </td>
                      <td className="px-2 py-2">
                        <Input
                          aria-label={`Lv.${lv.level} 等级名称`}
                          maxLength={20}
                          value={lv.name}
                          onChange={(e) =>
                            updateLevel(idx, (cur) => ({ ...cur, name: e.target.value }))
                          }
                          className="h-9 min-w-[116px]"
                        />
                      </td>
                      <td className="px-2 py-2">
                        <Input
                          aria-label={`Lv.${lv.level} 最低 XP`}
                          type="number"
                          min={0}
                          max={1_000_000}
                          disabled={idx === 0}
                          value={lv.minXp}
                          onChange={(e) =>
                            updateLevel(idx, (cur) => ({
                              ...cur,
                              minXp: idx === 0 ? 0 : parseIntField(e.target.value, cur.minXp),
                            }))
                          }
                          className="of-num h-9 w-24"
                        />
                      </td>
                      <td className="px-2 py-2">
                        <Input
                          aria-label={`Lv.${lv.level} 草稿上限`}
                          type="number"
                          min={1}
                          max={500}
                          value={lv.benefits.maxDrafts}
                          onChange={(e) =>
                            updateLevel(idx, (cur) => ({
                              ...cur,
                              benefits: {
                                ...cur.benefits,
                                maxDrafts: parseIntField(e.target.value, cur.benefits.maxDrafts),
                              },
                            }))
                          }
                          className="of-num h-9 w-20"
                        />
                      </td>
                      <td className="px-2 py-2">
                        <Input
                          aria-label={`Lv.${lv.level} 签名长度`}
                          type="number"
                          min={0}
                          max={80}
                          value={lv.benefits.signatureMax}
                          onChange={(e) =>
                            updateLevel(idx, (cur) => ({
                              ...cur,
                              benefits: {
                                ...cur.benefits,
                                signatureMax: parseIntField(e.target.value, cur.benefits.signatureMax),
                              },
                            }))
                          }
                          className="of-num h-9 w-20"
                        />
                      </td>
                      <td className="px-2 py-2">
                        <Input
                          aria-label={`Lv.${lv.level} 置顶数`}
                          type="number"
                          min={0}
                          max={5}
                          value={lv.benefits.pins}
                          onChange={(e) =>
                            updateLevel(idx, (cur) => ({
                              ...cur,
                              benefits: {
                                ...cur.benefits,
                                pins: parseIntField(e.target.value, cur.benefits.pins),
                              },
                            }))
                          }
                          className="of-num h-9 w-20"
                        />
                      </td>
                      <td className="px-2 py-2 text-center">
                        <input
                          type="checkbox"
                          aria-label={`Lv.${lv.level} 允许头像框`}
                          checked={lv.benefits.frame}
                          onChange={(e) =>
                            updateLevel(idx, (cur) => ({
                              ...cur,
                              benefits: { ...cur.benefits, frame: e.target.checked },
                            }))
                          }
                          className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
                        />
                      </td>
                      <td className="px-2 py-2 text-center">
                        <input
                          type="checkbox"
                          aria-label={`Lv.${lv.level} 允许自定义色`}
                          checked={lv.benefits.customColor}
                          onChange={(e) =>
                            updateLevel(idx, (cur) => ({
                              ...cur,
                              benefits: { ...cur.benefits, customColor: e.target.checked },
                            }))
                          }
                          className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
                        />
                      </td>
                      <td className="px-2 py-2 text-center">
                        <input
                          type="checkbox"
                          aria-label={`Lv.${lv.level} 可发起抽奖`}
                          checked={lv.benefits.applyGiveaway}
                          onChange={(e) =>
                            updateLevel(idx, (cur) => ({
                              ...cur,
                              benefits: { ...cur.benefits, applyGiveaway: e.target.checked },
                            }))
                          }
                          className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
                        />
                      </td>
                    </tr>
                    {hasRowErr ? (
                      <tr className="bg-[var(--danger-soft)]/50">
                        <td colSpan={9} className="px-3 py-1.5 text-[12px] text-[var(--danger)]">
                          {rowErrs!.join("；")}
                        </td>
                      </tr>
                    ) : null}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </SectionGroup>

      {/* 签到与经验奖励 */}
      <SectionGroup
        title="签到与连续签到奖励"
        description="按站点默认时区自然日结算；仅实签计入连续签到阶梯奖励。"
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field id="gr-checkin" label="每日签到奖励 XP（0–100）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={100}
                value={value.events.checkin}
                onChange={(e) =>
                  onChange({
                    ...value,
                    events: {
                      ...value.events,
                      checkin: parseIntField(e.target.value, value.events.checkin),
                    },
                  })
                }
              />
            )}
          </Field>
          <Field id="gr-streak-7" label="连续 7 日额外奖励 XP（0–200）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={200}
                value={value.events.streak["7"]}
                onChange={(e) =>
                  onChange({
                    ...value,
                    events: {
                      ...value.events,
                      streak: {
                        ...value.events.streak,
                        "7": parseIntField(e.target.value, value.events.streak["7"]),
                      },
                    },
                  })
                }
              />
            )}
          </Field>
          <Field id="gr-streak-30" label="连续 30 日额外奖励 XP（0–500）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={500}
                value={value.events.streak["30"]}
                onChange={(e) =>
                  onChange({
                    ...value,
                    events: {
                      ...value.events,
                      streak: {
                        ...value.events.streak,
                        "30": parseIntField(e.target.value, value.events.streak["30"]),
                      },
                    },
                  })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>

      <SectionGroup
        title="内容贡献与防刷上限"
        description="控制发帖、获赞、采纳的单次 XP 与每日次数封顶，以及点赞反刷成熟时长。"
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field id="gr-topic-xp" label="发帖单次奖励 XP（0–100）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={100}
                value={value.events.topic.xp}
                onChange={(e) =>
                  onChange({
                    ...value,
                    events: {
                      ...value.events,
                      topic: {
                        ...value.events.topic,
                        xp: parseIntField(e.target.value, value.events.topic.xp),
                      },
                    },
                  })
                }
              />
            )}
          </Field>
          <Field id="gr-topic-cap" label="发帖每日计奖次数上限（0–20）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={20}
                value={value.events.topic.cap}
                onChange={(e) =>
                  onChange({
                    ...value,
                    events: {
                      ...value.events,
                      topic: {
                        ...value.events.topic,
                        cap: parseIntField(e.target.value, value.events.topic.cap),
                      },
                    },
                  })
                }
              />
            )}
          </Field>
          <Field id="gr-like-xp" label="获赞单次奖励 XP（0–50）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={50}
                value={value.events.like.xp}
                onChange={(e) =>
                  onChange({
                    ...value,
                    events: {
                      ...value.events,
                      like: {
                        ...value.events.like,
                        xp: parseIntField(e.target.value, value.events.like.xp),
                      },
                    },
                  })
                }
              />
            )}
          </Field>
          <Field id="gr-like-cap" label="获赞每日计奖次数上限（0–50）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={50}
                value={value.events.like.cap}
                onChange={(e) =>
                  onChange({
                    ...value,
                    events: {
                      ...value.events,
                      like: {
                        ...value.events.like,
                        cap: parseIntField(e.target.value, value.events.like.cap),
                      },
                    },
                  })
                }
              />
            )}
          </Field>
          <Field id="gr-accepted-xp" label="回答被采纳单次 XP（0–100）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={100}
                value={value.events.accepted.xp}
                onChange={(e) =>
                  onChange({
                    ...value,
                    events: {
                      ...value.events,
                      accepted: {
                        ...value.events.accepted,
                        xp: parseIntField(e.target.value, value.events.accepted.xp),
                      },
                    },
                  })
                }
              />
            )}
          </Field>
          <Field id="gr-accepted-cap" label="回答采纳每日计奖次数上限（0–20）" required>
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={20}
                value={value.events.accepted.cap}
                onChange={(e) =>
                  onChange({
                    ...value,
                    events: {
                      ...value.events,
                      accepted: {
                        ...value.events.accepted,
                        cap: parseIntField(e.target.value, value.events.accepted.cap),
                      },
                    },
                  })
                }
              />
            )}
          </Field>
          <Field
            id="gr-daily-cap"
            label="每日贡献总 XP 封顶（0–500）"
            required
            hint="所有发帖、获赞与采纳贡献的每日总计上限"
          >
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={500}
                value={value.events.dailyContributionCap}
                onChange={(e) =>
                  onChange({
                    ...value,
                    events: {
                      ...value.events,
                      dailyContributionCap: parseIntField(
                        e.target.value,
                        value.events.dailyContributionCap,
                      ),
                    },
                  })
                }
              />
            )}
          </Field>
          <Field
            id="gr-mature-hours"
            label="点赞成熟等待小时数（1–168 小时）"
            required
            hint="点赞保持超过该时长才正式入账，撤赞将自动冲正"
          >
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={168}
                value={value.events.matureHours}
                onChange={(e) =>
                  onChange({
                    ...value,
                    events: {
                      ...value.events,
                      matureHours: parseIntField(e.target.value, value.events.matureHours),
                    },
                  })
                }
              />
            )}
          </Field>
        </div>
      </SectionGroup>

      {/* 补签配额 */}
      <SectionGroup
        title="签到补签配额"
        description="补签可弥补漏签日期的展示连续记录，但不补发已过期的实签活动奖励。"
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="gr-repair-quota" label="每月免费补签次数（0–5 次）" required hint="设为 0 表示暂停补签">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={0}
                max={5}
                value={value.repair.monthlyQuota}
                onChange={(e) =>
                  onChange({
                    ...value,
                    repair: {
                      ...value.repair,
                      monthlyQuota: parseIntField(e.target.value, value.repair.monthlyQuota),
                    },
                  })
                }
              />
            )}
          </Field>
          <Field id="gr-repair-lookback" label="允许回溯补签天数（1–30 天）" required hint="仅允许补签最近指定天数内的漏签日">
            {(props) => (
              <Input
                {...props}
                type="number"
                min={1}
                max={30}
                value={value.repair.lookbackDays}
                onChange={(e) =>
                  onChange({
                    ...value,
                    repair: {
                      ...value.repair,
                      lookbackDays: parseIntField(e.target.value, value.repair.lookbackDays),
                    },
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
