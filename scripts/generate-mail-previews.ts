/**
 * 生成全部 41 封邮件模板的 HTML / TXT 静态预览及可视化索引页 index.html。
 *
 * 用法：
 *   npx tsx scripts/generate-mail-previews.ts
 *   npx tsx scripts/generate-mail-previews.ts --out=artifacts/rc3-polished/mail-preview
 *   npx tsx scripts/generate-mail-previews.ts --site="山野同行" --app-url="https://forum.example.invalid"
 *   npx tsx scripts/generate-mail-previews.ts --send-mailpit=http://127.0.0.1:8027
 */
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import {
  escapeHtml,
  loadMailAssets,
  MAIL_TEMPLATE_IDS,
  renderMailTemplate,
  type MailTemplateId,
  type MailVariables,
} from "../src/modules/mail";

const DEFAULT_OUT_DIR = "artifacts/rc3-polished/mail-preview";
const DEFAULT_SITE_NAME = "山野同行";
const DEFAULT_APP_URL = "https://forum.example.invalid";
const DEFAULT_CONTACT_EMAIL = "support@example.invalid";

const SAMPLE_VARS: Record<string, string | number> = {
  token: "preview_tok_a1b2c3d4e5f6g7h8",
  time: "2026-12-29T09:30:00Z",
  action: "绑定二步验证（TOTP）",
  siteName: DEFAULT_SITE_NAME,
  username: "lin_zhou",
  badge: "种子用户",
  inviter: "chen_yu",
  expiresAt: "2026-12-30T09:30:00Z",
  code: "INV_DEMO_9876",
  actor: "zhou_min",
  title: "冬季轻量化徒步装备清单（虚构示例）",
  floor: 12,
  id: 42,
  page: 2,
  count: 5,
  decision: "维持原判",
  effectiveDate: "2027-01-15T00:00:00Z",
  slug: "privacy",
  version: "1.2.1",
  result: "成功",
  level: 3,
};

function parseArg(prefix: string): string | undefined {
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

function buildVarsForTemplate(templateId: MailTemplateId, siteName: string): MailVariables {
  const { catalog } = loadMailAssets();
  const entry = catalog[templateId];
  const vars: MailVariables = {};
  for (const key of entry.variables) {
    if (key === "siteName") {
      vars[key] = siteName;
    } else {
      vars[key] = SAMPLE_VARS[key] ?? `sample_${key}`;
    }
  }
  return vars;
}

interface PreviewRecord {
  id: MailTemplateId;
  event: string;
  category: string;
  optional: boolean;
  subject: string;
  url: string;
  htmlFile: string;
  txtFile: string;
}

function buildIndexHtml(records: PreviewRecord[], siteName: string): string {
  const payloadJson = JSON.stringify(records).replaceAll("<", "\\u003c");
  const totalCount = records.length;
  const necessaryCount = records.filter((r) => !r.optional).length;
  const optionalCount = records.filter((r) => r.optional).length;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(siteName)} · 邮件模板预览（${totalCount} 封）</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f3f5f7;
      --surface: #ffffff;
      --soft: #edf1f5;
      --text: #192633;
      --muted: #586777;
      --border: #dfe5ea;
      --accent: #334155;
      --on: #ffffff;
      --good: #116746;
      --good-bg: #e7f5ee;
      --warn: #7c4a08;
      --warn-bg: #fbf4e4;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #10161d;
        --surface: #19212b;
        --soft: #263342;
        --text: #ecf1f7;
        --muted: #acbaca;
        --border: #354352;
        --accent: #c4d4e9;
        --on: #111b28;
        --good: #76d2aa;
        --good-bg: #1b332b;
        --warn: #ffd190;
        --warn-bg: #332717;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--text);
      height: 100dvh;
      display: grid;
      grid-template-columns: 320px minmax(0, 1fr);
    }
    aside {
      border-right: 1px solid var(--border);
      background: var(--surface);
      display: flex;
      flex-direction: column;
      min-height: 0;
    }
    .aside-head {
      padding: 16px;
      border-bottom: 1px solid var(--border);
    }
    .aside-head h1 {
      margin: 0 0 6px;
      font-size: 16px;
      font-weight: 700;
    }
    .stats {
      margin: 0 0 12px;
      font-size: 12px;
      color: var(--muted);
    }
    .search {
      width: 100%;
      height: 36px;
      padding: 0 10px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--bg);
      color: var(--text);
      font-size: 13px;
    }
    .filters {
      display: flex;
      gap: 6px;
      margin-top: 8px;
    }
    .pill {
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--muted);
      border-radius: 6px;
      padding: 4px 10px;
      font-size: 12px;
      cursor: pointer;
    }
    .pill.active {
      background: var(--accent);
      color: var(--on);
      border-color: var(--accent);
    }
    .list {
      flex: 1;
      overflow-y: auto;
      padding: 8px;
    }
    .item {
      width: 100%;
      text-align: left;
      border: 1px solid transparent;
      border-radius: 6px;
      background: transparent;
      color: var(--text);
      padding: 10px;
      margin-bottom: 4px;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .item:hover { background: var(--soft); }
    .item.active {
      background: var(--soft);
      border-color: var(--border);
    }
    .item-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .item-id {
      font-family: ui-monospace, Menlo, Consolas, monospace;
      font-size: 12px;
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .badge {
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 999px;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .badge-req { background: var(--warn-bg); color: var(--warn); }
    .badge-opt { background: var(--good-bg); color: var(--good); }
    .item-sub {
      font-size: 12px;
      color: var(--muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    main {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border);
      background: var(--surface);
    }
    .meta {
      min-width: 0;
    }
    .meta-title {
      font-size: 14px;
      font-weight: 600;
      margin: 0;
    }
    .meta-sub {
      font-size: 12px;
      color: var(--muted);
      margin: 2px 0 0;
      font-family: ui-monospace, Menlo, Consolas, monospace;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .stage {
      flex: 1;
      overflow: auto;
      padding: 20px;
      display: flex;
      justify-content: center;
      align-items: flex-start;
    }
    .frame-wrap {
      width: 100%;
      max-width: 640px;
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
      background: #ffffff;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
      transition: max-width 0.18s ease;
    }
    .frame-wrap.mobile { max-width: 375px; }
    iframe {
      display: block;
      width: 100%;
      height: 680px;
      border: 0;
      background: transparent;
    }
    pre.txt-view {
      margin: 0;
      width: 100%;
      max-width: 640px;
      padding: 20px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--surface);
      color: var(--text);
      font-family: ui-monospace, Menlo, Consolas, monospace;
      font-size: 13px;
      line-height: 1.65;
      white-space: pre-wrap;
      word-break: break-word;
    }
    @media (max-width: 820px) {
      body { grid-template-columns: 1fr; grid-template-rows: 260px 1fr; }
      aside { border-right: 0; border-bottom: 1px solid var(--border); }
    }
  </style>
</head>
<body>
  <aside>
    <div class="aside-head">
      <h1>${escapeHtml(siteName)} · 邮件预览</h1>
      <p class="stats">共 ${totalCount} 封（必要 ${necessaryCount} · 可选 ${optionalCount}）</p>
      <input id="q" class="search" type="search" placeholder="搜索模板 ID、场景或主题…">
      <div class="filters" role="group" aria-label="筛选类型">
        <button class="pill active" data-filter="all">全部 (${totalCount})</button>
        <button class="pill" data-filter="required">必要 (${necessaryCount})</button>
        <button class="pill" data-filter="optional">可选 (${optionalCount})</button>
      </div>
    </div>
    <div id="list" class="list"></div>
  </aside>
  <main>
    <div class="toolbar">
      <div class="meta">
        <p id="meta-title" class="meta-title">请选择左侧模板</p>
        <p id="meta-sub" class="meta-sub"></p>
      </div>
      <div class="controls">
        <button id="btn-html" class="pill active">HTML</button>
        <button id="btn-txt" class="pill">TXT</button>
        <button id="btn-desktop" class="pill active">桌面 640px</button>
        <button id="btn-mobile" class="pill">手机 375px</button>
      </div>
    </div>
    <div class="stage">
      <div id="frame-wrap" class="frame-wrap">
        <iframe id="preview-frame" title="邮件 HTML 预览"></iframe>
      </div>
      <pre id="txt-view" class="txt-view" hidden></pre>
    </div>
  </main>
  <script>
    const RECORDS = ${payloadJson};
    let filter = 'all';
    let query = '';
    let view = 'html';
    let activeId = RECORDS[0]?.id || null;

    const listEl = document.getElementById('list');
    const qEl = document.getElementById('q');
    const metaTitle = document.getElementById('meta-title');
    const metaSub = document.getElementById('meta-sub');
    const frameWrap = document.getElementById('frame-wrap');
    const frameEl = document.getElementById('preview-frame');
    const txtEl = document.getElementById('txt-view');

    function visibleRecords() {
      const q = query.trim().toLowerCase();
      return RECORDS.filter(r => {
        if (filter === 'required' && r.optional) return false;
        if (filter === 'optional' && !r.optional) return false;
        if (!q) return true;
        return r.id.toLowerCase().includes(q) || r.event.toLowerCase().includes(q) || r.subject.toLowerCase().includes(q);
      });
    }

    async function renderPreview() {
      const rec = RECORDS.find(r => r.id === activeId);
      if (!rec) return;
      metaTitle.textContent = rec.subject + ' — ' + rec.event;
      metaSub.textContent = rec.id + ' · ' + rec.category + (rec.optional ? ' · 可选通知' : ' · 必要邮件');
      if (view === 'html') {
        frameWrap.hidden = false;
        txtEl.hidden = true;
        frameEl.src = rec.htmlFile;
      } else {
        frameWrap.hidden = true;
        txtEl.hidden = false;
        try {
          const res = await fetch(rec.txtFile);
          txtEl.textContent = await res.text();
        } catch {
          txtEl.textContent = '无法通过 file:// 读取 TXT，请直接打开 ' + rec.txtFile + ' 或用本地静态服务器访问 index.html。';
        }
      }
    }

    function renderList() {
      const rows = visibleRecords();
      listEl.innerHTML = '';
      for (const r of rows) {
        const btn = document.createElement('button');
        btn.className = 'item' + (r.id === activeId ? ' active' : '');
        btn.innerHTML =
          '<div class="item-top">' +
            '<span class="item-id"></span>' +
            '<span class="badge ' + (r.optional ? 'badge-opt' : 'badge-req') + '">' + (r.optional ? '可选' : '必要') + '</span>' +
          '</div>' +
          '<div class="item-sub"></div>';
        btn.querySelector('.item-id').textContent = r.id;
        btn.querySelector('.item-sub').textContent = r.event + ' · ' + r.subject;
        btn.addEventListener('click', () => {
          activeId = r.id;
          renderList();
          renderPreview();
        });
        listEl.appendChild(btn);
      }
    }

    qEl.addEventListener('input', () => {
      query = qEl.value;
      renderList();
    });
    document.querySelectorAll('[data-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        filter = btn.dataset.filter;
        document.querySelectorAll('[data-filter]').forEach(b => b.classList.toggle('active', b === btn));
        renderList();
      });
    });
    document.getElementById('btn-html').addEventListener('click', () => {
      view = 'html';
      document.getElementById('btn-html').classList.add('active');
      document.getElementById('btn-txt').classList.remove('active');
      renderPreview();
    });
    document.getElementById('btn-txt').addEventListener('click', () => {
      view = 'txt';
      document.getElementById('btn-txt').classList.add('active');
      document.getElementById('btn-html').classList.remove('active');
      renderPreview();
    });
    document.getElementById('btn-desktop').addEventListener('click', () => {
      frameWrap.classList.remove('mobile');
      document.getElementById('btn-desktop').classList.add('active');
      document.getElementById('btn-mobile').classList.remove('active');
    });
    document.getElementById('btn-mobile').addEventListener('click', () => {
      frameWrap.classList.add('mobile');
      document.getElementById('btn-mobile').classList.add('active');
      document.getElementById('btn-desktop').classList.remove('active');
    });

    renderList();
    renderPreview();
  </script>
</body>
</html>
`;
}

function encodeBase64Lines(str: string): string {
  const b64 = Buffer.from(str, "utf8").toString("base64");
  return b64.replace(/.{1,76}/g, "$&\r\n").trimEnd();
}

function sendViaRawSmtp(
  host: string,
  port: number,
  from: string,
  to: string,
  subject: string,
  text: string,
  html: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const boundary = `of_preview_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const encodedSubject = `=?UTF-8?B?${Buffer.from(subject, "utf8").toString("base64")}?=`;
    const mime = [
      `From: ${from}`,
      `To: ${to}`,
      `Subject: ${encodedSubject}`,
      "MIME-Version: 1.0",
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      encodeBase64Lines(text),
      `--${boundary}`,
      "Content-Type: text/html; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      encodeBase64Lines(html),
      `--${boundary}--`,
      "",
    ].join("\r\n");

    const socket = net.createConnection({ host, port });
    const steps = [
      "EHLO preview.local",
      `MAIL FROM:<${from}>`,
      `RCPT TO:<${to}>`,
      "DATA",
      `${mime}\r\n.`,
      "QUIT",
    ];
    let stepIdx = 0;
    let buf = "";

    socket.setTimeout(5000, () => {
      socket.destroy();
      reject(new Error(`SMTP timeout connecting to ${host}:${port}`));
    });
    socket.on("error", reject);
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      if (!buf.includes("\n")) return;
      const lines = buf.split(/\r?\n/).filter(Boolean);
      buf = "";
      const last = lines[lines.length - 1] ?? "";
      if (/^[45]\d\d/.test(last)) {
        socket.destroy();
        reject(new Error(`SMTP error: ${last}`));
        return;
      }
      if (/^\d{3}-/.test(last)) return;
      if (stepIdx < steps.length) {
        socket.write(`${steps[stepIdx++]}\r\n`);
      } else {
        socket.end();
        resolve();
      }
    });
  });
}

async function main() {
  const outArg = parseArg("--out=") || DEFAULT_OUT_DIR;
  const siteName = parseArg("--site=") || DEFAULT_SITE_NAME;
  const appUrl = parseArg("--app-url=") || DEFAULT_APP_URL;
  const contactEmail = parseArg("--contact=") || DEFAULT_CONTACT_EMAIL;
  const mailpitArg = parseArg("--send-mailpit=");
  const outDir = path.resolve(process.cwd(), outArg);

  fs.mkdirSync(outDir, { recursive: true });
  const { catalog } = loadMailAssets();
  const records: PreviewRecord[] = [];
  const renderedMap: Array<{ id: MailTemplateId; subject: string; html: string; text: string }> = [];

  for (const id of MAIL_TEMPLATE_IDS) {
    const rendered = renderMailTemplate({
      template: id,
      variables: buildVarsForTemplate(id, siteName),
      appUrl,
      siteName,
      contactEmail,
      timezone: "Asia/Shanghai",
    });

    const htmlFile = `${id}.html`;
    const txtFile = `${id}.txt`;
    fs.writeFileSync(path.join(outDir, htmlFile), rendered.html, "utf8");
    fs.writeFileSync(path.join(outDir, txtFile), rendered.text, "utf8");

    records.push({
      id,
      event: catalog[id].event,
      category: rendered.category,
      optional: rendered.optional,
      subject: rendered.subject,
      url: rendered.url,
      htmlFile,
      txtFile,
    });
    renderedMap.push({ id, subject: rendered.subject, html: rendered.html, text: rendered.text });
  }

  fs.writeFileSync(path.join(outDir, "index.html"), buildIndexHtml(records, siteName), "utf8");
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(records, null, 2), "utf8");

  console.log(`已生成 ${records.length}/${MAIL_TEMPLATE_IDS.length} 封邮件预览 -> ${outDir}`);
  console.log(`可视化索引：${path.join(outDir, "index.html")}`);

  if (mailpitArg) {
    const parsed = new URL(mailpitArg);
    const smtpHost = parsed.hostname;
    const smtpPort = Number(parseArg("--smtp-port=") || (parsed.protocol === "smtp:" ? parsed.port || 1025 : 1027));
    if (smtpHost !== "127.0.0.1" && smtpHost !== "localhost" && smtpHost !== "mailpit") {
      throw new Error(`出于安全限制，--send-mailpit 仅允许投递至本地隔离 Mailpit，当前主机为 ${smtpHost}`);
    }
    let sent = 0;
    for (const item of renderedMap) {
      await sendViaRawSmtp(
        smtpHost,
        smtpPort,
        "noreply@openforum.local",
        "preview@example.invalid",
        `[${item.id}] ${item.subject}`,
        item.text,
        item.html,
      );
      sent += 1;
    }
    console.log(`已投递 ${sent} 封预览邮件至隔离 Mailpit (${smtpHost}:${smtpPort})`);
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
