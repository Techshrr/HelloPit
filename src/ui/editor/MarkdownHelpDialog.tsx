"use client";

import * as React from "react";
import { Check, Copy, CornerDownLeft } from "lucide-react";
import { Dialog } from "@/ui/primitives";

interface HelpExample {
  id: string;
  title: string;
  syntax: string;
  effect: string;
}

const HELP_SECTIONS: ReadonlyArray<{ heading: string; items: readonly HelpExample[] }> = [
  {
    heading: "基础排版与结构",
    items: [
      {
        id: "headings",
        title: "标题层级",
        syntax: "## 二级标题\n### 三级标题",
        effect: "自动生成右侧本帖目录与锚点（一级标题会安全映射为二级）。",
      },
      {
        id: "emphasis",
        title: "粗体、斜体与删除线",
        syntax: "**加粗重点**  *斜体说明*  ~~已废弃内容~~",
        effect: "支持常规强调标记，可组合使用。",
      },
      {
        id: "quote",
        title: "引用与嵌套引用",
        syntax: "> 一级引用\n>> 嵌套补充说明",
        effect: "呈现浅底引用卡片，适合摘录报错或回复段落。",
      },
      {
        id: "callout",
        title: "提示块",
        syntax: "> [!NOTE]\n> 这是一条补充说明。\n\n> [!WARNING]\n> 操作前请先备份配置。",
        effect: "支持 NOTE / TIP / IMPORTANT / WARNING / CAUTION 五种提示块。",
      },
    ],
  },
  {
    heading: "列表、任务与表格",
    items: [
      {
        id: "lists",
        title: "无序与非 1 起点有序列表",
        syntax: "- 项目一\n- 项目二\n\n3. 第三步\n4. 第四步",
        effect: "完整保留有序列表起始编号。",
      },
      {
        id: "tasks",
        title: "任务清单（只读）",
        syntax: "- [x] 已完成校验\n- [ ] 待补齐回归测试",
        effect: "渲染为清晰勾选/未勾选状态标记。",
      },
      {
        id: "table",
        title: "表格与列对齐",
        syntax: "| 配置项 | 默认值 | 说明 |\n| :--- | :---: | ---: |\n| timeout | 30s | 超时时间 |",
        effect: "支持左对齐、居中、右对齐与转义竖线 `\\|`。",
      },
    ],
  },
  {
    heading: "代码、公式、图表与脚注",
    items: [
      {
        id: "codeblock",
        title: "代码块（支持自动避让反引号）",
        syntax: "```typescript\nconst count: number = 42;\nconsole.log(count);\n```",
        effect: "服务端双主题高亮，超过 24 行自动折叠，复制按钮只复制纯源码。",
      },
      {
        id: "math",
        title: "数学公式与金额转义",
        syntax: "行内公式：$E = mc^2$，金额写法：\\$20\n\n$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n$$",
        effect: "使用 KaTeX 安全渲染；普通金额请加反斜杠写成 \\$20 避免误解析。",
      },
      {
        id: "mermaid-flow",
        title: "Mermaid 流程图",
        syntax: "```mermaid\nflowchart LR\n  A[请求进入] --> B{校验权限}\n  B -->|通过| C[处理业务]\n  B -->|拒绝| D[返回 403]\n```",
        effect: "服务端安全光栅化为静态图片，同时保留可折叠原始源码。",
      },
      {
        id: "mermaid-seq",
        title: "Mermaid 时序图",
        syntax: "```mermaid\nsequenceDiagram\n  participant U as 成员\n  participant S as 服务端\n  U->>S: 提交表单\n  S-->>U: 返回结果\n```",
        effect: "支持 flowchart 与 sequenceDiagram 两种图表，零外链请求。",
      },
      {
        id: "footnote",
        title: "脚注",
        syntax: "这里有一条参考结论[^1]。\n\n[^1]: 脚注说明内容，支持点击往返跳转。",
        effect: "正文中生成角标，文末统一列出脚注并支持回跳。",
      },
    ],
  },
];

export interface MarkdownHelpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onInsertSnippet: (snippet: string) => void;
}

/**
 * 中文 Markdown 语法帮助弹窗：
 * - 源文与效果对照说明
 * - 支持一键复制或直接插入示例到编辑器当前光标处
 */
export function MarkdownHelpDialog({
  open,
  onOpenChange,
  onInsertSnippet,
}: MarkdownHelpDialogProps) {
  const [copiedId, setCopiedId] = React.useState<string | null>(null);

  const handleCopy = async (item: HelpExample) => {
    try {
      await navigator.clipboard.writeText(item.syntax);
      setCopiedId(item.id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === item.id ? null : prev));
      }, 1600);
    } catch {
      // 忽略无剪贴板权限环境
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Markdown 排版指南"
      description="常用语法对照。可复制源文，或点击「插入示例」直接放入正文光标处。快捷键：Ctrl/⌘+K 插入链接，Ctrl/⌘+Enter 发布。"
      size="lg"
    >
      <div className="space-y-5">
        {HELP_SECTIONS.map((section) => (
          <section key={section.heading} className="space-y-2.5">
            <h3 className="m-0 border-b border-[var(--border)] pb-1.5 text-[14px] font-semibold text-[var(--text)]">
              {section.heading}
            </h3>
            <div className="space-y-2.5">
              {section.items.map((item) => (
                <div
                  key={item.id}
                  className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-[var(--text)]">{item.title}</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleCopy(item)}
                        className="of-press inline-flex items-center gap-1 rounded-[5px] border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[12px] text-[var(--muted)] of-hover-surface cursor-pointer"
                      >
                        {copiedId === item.id ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-[var(--good)]" aria-hidden="true" />
                            <span className="text-[var(--good)]">已复制</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>复制</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onInsertSnippet(item.syntax);
                          onOpenChange(false);
                        }}
                        className="of-press inline-flex items-center gap-1 rounded-[5px] border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[12px] font-medium text-[var(--link)] of-hover-surface cursor-pointer"
                      >
                        <CornerDownLeft className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>插入示例</span>
                      </button>
                    </div>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <pre className="m-0 overflow-x-auto rounded-[5px] border border-[var(--border)] bg-[var(--surface)] p-2 font-mono text-[12px] leading-5 text-[var(--text)] whitespace-pre-wrap">
                      {item.syntax}
                    </pre>
                    <p className="m-0 flex items-center text-[13px] leading-5 text-[var(--muted)]">
                      {item.effect}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
