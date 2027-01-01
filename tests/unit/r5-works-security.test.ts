import crypto from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/lib/http/errors";
import {
  ClamdScannerAdapter,
  EXTERNAL_REVERIFY_DAYS,
  EXTERNAL_SITE_WARNING_LABEL,
  LocalWorkMediaStorage,
  MAX_WORK_MEDIA_BYTES,
  UNVERIFIED_REPUTATION_LABEL,
  assertWorkMediaPassedTechnicalScan,
  buildWorkSecurityBadges,
  computeColorKeepWcagSummary,
  computeWavePeakAmplitude,
  computeWorkAllowedActions,
  evaluateWorkExternalGuardPure,
  evaluateWorkReviewPermission,
  getOfficialSamples,
  parseClamdVersionReply,
  precheckWorkMediaBuffer,
  processQuarantinedWorkMedia,
  recomputeCommentExperience,
  reencodeStaticWorkImage,
  reviewWorkVersion,
  validateControlledModuleManifest,
  validateInteractiveDemoGraph,
  validateInteractiveDemoManifest,
  validateWorkExternalUrlStatic,
  type WorkMediaScanResult,
  type WorkMediaScanner,
} from "@/modules/works";
import type { DbQueryable } from "@/modules/identity/session";

const tempDirs: string[] = [];

async function makeTempStorage(): Promise<LocalWorkMediaStorage> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "openforum-r5-media-"));
  tempDirs.push(root);
  return new LocalWorkMediaStorage({
    quarantineDir: path.join(root, "work-quarantine"),
    derivedDir: path.join(root, "work-derived"),
  });
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

/** 启动一个本地测试用 mock clamd TCP 服务器（仅用于验证协议解析，绝不使用 EICAR 样本） */
async function startMockClamdServer(handlers: {
  versionReply: string;
  instreamReply: string;
  delayMs?: number;
  closeImmediately?: boolean;
}): Promise<{ port: number; close: () => Promise<void> }> {
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    let mode: "init" | "instream" = "init";

    socket.on("data", (chunk: Buffer) => {
      if (handlers.closeImmediately) {
        socket.destroy();
        return;
      }
      buffer = Buffer.concat([buffer, chunk]);

      if (mode === "init") {
        const nul = buffer.indexOf(0x00);
        if (nul === -1) return;
        const cmd = buffer.subarray(0, nul).toString("ascii");
        buffer = buffer.subarray(nul + 1);

        if (cmd === "zVERSION") {
          const send = () => socket.end(Buffer.from(handlers.versionReply, "utf8"));
          if (handlers.delayMs) setTimeout(send, handlers.delayMs);
          else send();
          return;
        }
        if (cmd === "zINSTREAM") {
          mode = "instream";
        }
      }

      if (mode === "instream") {
        while (buffer.byteLength >= 4) {
          const chunkLen = buffer.readUInt32BE(0);
          if (chunkLen === 0) {
            const send = () => socket.end(Buffer.from(handlers.instreamReply, "utf8"));
            if (handlers.delayMs) setTimeout(send, handlers.delayMs);
            else send();
            return;
          }
          if (buffer.byteLength < 4 + chunkLen) return;
          buffer = buffer.subarray(4 + chunkLen);
        }
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

describe("R5 作品受控模块注册表与确定性服务端重算", () => {
  it("提供 4 个受控官方示例模块且无假用户/假评论/假计数", () => {
    const samples = getOfficialSamples();
    expect(samples.map((s) => s.key)).toEqual([
      "paper-wing",
      "tide-lab",
      "note-pick",
      "color-keep",
    ]);
    for (const sample of samples) {
      expect(sample.buildVersion).toBeTruthy();
      expect(sample.privacyNote.length).toBeGreaterThan(5);
      expect(sample.runtimeNote.length).toBeGreaterThan(5);
    }
  });

  it("tide-lab 频率 3Hz + 相位 180° 确定性重算峰值必须为 0.00", () => {
    const peak180 = computeWavePeakAmplitude(3, 180);
    expect(peak180.peakNumber).toBe(0);
    expect(peak180.peakFormatted).toBe("0.00");

    const peak0 = computeWavePeakAmplitude(3, 0);
    expect(peak0.peakFormatted).toBe("2.00");

    const peak90 = computeWavePeakAmplitude(4, 90);
    expect(peak90.peakFormatted).toBe("1.41");

    const recomputed = recomputeCommentExperience(
      {
        versionId: "101",
        schemaVersion: 1,
        kind: "wave",
        values: { frequency: 3, phaseDegrees: 180 },
      },
      {
        versionId: "101",
        label: "v1.0",
        delivery: "local_module",
        moduleKey: "tide-lab",
        manifest: { moduleKey: "tide-lab", schemaVersion: 1, defaultFreq: 4, defaultPhase: 40 },
      },
    );
    expect(recomputed.selfReported).toBe(true);
    expect(recomputed.values.peakFormatted).toBe("0.00");
    expect(recomputed.summaryText).toContain("0.00");
    expect(recomputed.summaryText).toContain("3Hz");
    expect(recomputed.summaryText).toContain("180°");
  });

  it("paper-wing 校验 v1.2 (lateGateRadius=71) 与 v1.3 (lateGateRadius=92) 参数范围与摘要差异", () => {
    const v12 = validateControlledModuleManifest("paper-wing", {
      lateGateRadius: 71,
      earlyGateRadius: 92,
    });
    const v13 = validateControlledModuleManifest("paper-wing", {
      lateGateRadius: 92,
      earlyGateRadius: 92,
    });
    expect(v12.lateGateRadius).toBe(71);
    expect(v13.lateGateRadius).toBe(92);

    expect(() =>
      validateControlledModuleManifest("paper-wing", { lateGateRadius: 64, earlyGateRadius: 92 }),
    ).toThrow(AppError);
    expect(() =>
      validateControlledModuleManifest("paper-wing", { lateGateRadius: 106, earlyGateRadius: 92 }),
    ).toThrow(AppError);

    const expV12 = recomputeCommentExperience(
      {
        versionId: "201",
        schemaVersion: 1,
        kind: "paper_wing",
        values: { ringsPassed: 9, durationSeconds: 28, routeIndex: 2 },
      },
      {
        versionId: "201",
        label: "v1.2",
        delivery: "local_module",
        moduleKey: "paper-wing",
        manifest: v12,
      },
    );
    const expV13 = recomputeCommentExperience(
      {
        versionId: "202",
        schemaVersion: 1,
        kind: "paper_wing",
        values: { ringsPassed: 12, durationSeconds: 31 },
      },
      {
        versionId: "202",
        label: "v1.3",
        delivery: "local_module",
        moduleKey: "paper-wing",
        manifest: v13,
      },
    );
    expect(expV12.summaryText).toContain("71px");
    expect(expV13.summaryText).toContain("92px");
  });

  it("note-pick 严格仅接受 itemCount 与 unassignedCount，拒绝任何原始文本或越界值", () => {
    const valid = recomputeCommentExperience(
      {
        versionId: "301",
        schemaVersion: 1,
        kind: "agent_rule",
        values: { itemCount: 10, unassignedCount: 2 },
      },
      {
        versionId: "301",
        label: "v1.0",
        delivery: "rule_demo",
        moduleKey: "note-pick",
        manifest: { moduleKey: "note-pick", schemaVersion: 1 },
      },
    );
    expect(valid.summaryText).toContain("共处理 10 条");
    expect(valid.summaryText).toContain("已归类 8 条");

    // 拒绝任何额外原始文本字段
    expect(() =>
      recomputeCommentExperience(
        {
          versionId: "301",
          schemaVersion: 1,
          kind: "agent_rule",
          values: { itemCount: 5, unassignedCount: 1, rawText: "绝不能上传的私密便签" },
        },
        {
          versionId: "301",
          label: "v1.0",
          delivery: "rule_demo",
          moduleKey: "note-pick",
          manifest: { moduleKey: "note-pick", schemaVersion: 1 },
        },
      ),
    ).toThrow(AppError);

    // 拒绝 unassignedCount > itemCount
    expect(() =>
      recomputeCommentExperience(
        {
          versionId: "301",
          schemaVersion: 1,
          kind: "agent_rule",
          values: { itemCount: 5, unassignedCount: 6 },
        },
        {
          versionId: "301",
          label: "v1.0",
          delivery: "rule_demo",
          moduleKey: "note-pick",
          manifest: { moduleKey: "note-pick", schemaVersion: 1 },
        },
      ),
    ).toThrow(AppError);
  });

  it("color-keep 确定性计算 WCAG 对比度与摘要文本", () => {
    const wcag = computeColorKeepWcagSummary(197, 26, 35);
    expect(wcag.hex).toMatch(/^#[0-9A-F]{6}$/);
    expect(wcag.contrastOnWhite).toBeGreaterThan(4.5);
    expect(wcag.wcagAaOnWhite).toBe(true);
    expect(wcag.summaryText).toContain("WCAG AA");

    const exp = recomputeCommentExperience(
      {
        versionId: "401",
        schemaVersion: 1,
        kind: "palette",
        values: { hue: 197, spread: 26, lum: 54 },
      },
      {
        versionId: "401",
        label: "v1.0",
        delivery: "local_module",
        moduleKey: "color-keep",
        manifest: { moduleKey: "color-keep", schemaVersion: 1, defaultHue: 197, defaultSpread: 26, defaultLum: 54 },
      },
    );
    expect(exp.summaryText).toContain("197°");
    expect(exp.values.contrastOnWhite).toBeTypeOf("number");
  });
});

describe("R5 无代码互动演示 DAG 校验器", () => {
  it("放行合法 2–8 步无环可达且有终态步骤的演示图", async () => {
    const manifest = {
      schemaVersion: 1 as const,
      startStepId: "start",
      steps: [
        {
          id: "start",
          title: "开始引导",
          description: "选择演示路线",
          imageAssetId: "501",
          choices: [
            { label: "走路线 A", nextStepId: "mid" },
            { label: "直接看结果", nextStepId: "end" },
          ],
        },
        {
          id: "mid",
          title: "中间步骤",
          description: "确认效果",
          choices: [{ label: "完成", nextStepId: "end" }],
        },
        {
          id: "end",
          title: "演示结束",
          description: "欢迎在下方留言讨论",
          choices: [],
        },
      ],
    };

    const validated = await validateInteractiveDemoManifest(manifest, {
      ownerId: "10",
      workId: "88",
      mediaAssets: [
        {
          id: "501",
          ownerId: "10",
          workId: "88",
          status: "ready",
          reviewState: "approved",
          blockedDigest: false,
        },
      ],
    });
    expect(validated.terminalStepIds).toEqual(["end"]);
    expect(validated.referencedImageAssetIds).toEqual(["501"]);
  });

  it("拒绝有向环、孤立节点、不存在目标、缺少终态及未过审图片", async () => {
    // 1. 有向环（即使有终态步骤也必须拒绝）
    expect(() =>
      validateInteractiveDemoGraph({
        schemaVersion: 1,
        startStepId: "a",
        steps: [
          {
            id: "a",
            title: "步骤 A",
            description: "描述 A",
            choices: [
              { label: "去 B", nextStepId: "b" },
              { label: "去终点", nextStepId: "end" },
            ],
          },
          {
            id: "b",
            title: "步骤 B",
            description: "描述 B",
            choices: [{ label: "回 A", nextStepId: "a" }],
          },
          { id: "end", title: "终点", description: "结束", choices: [] },
        ],
      }),
    ).toThrow(/循环/);

    // 2. 孤立节点
    expect(() =>
      validateInteractiveDemoGraph({
        schemaVersion: 1,
        startStepId: "a",
        steps: [
          { id: "a", title: "A", description: "起点", choices: [{ label: "去 B", nextStepId: "b" }] },
          { id: "b", title: "B", description: "终点", choices: [] },
          { id: "orphan", title: "孤立", description: "不可达", choices: [] },
        ],
      }),
    ).toThrow(/孤立/);

    // 3. 缺失目标
    expect(() =>
      validateInteractiveDemoGraph({
        schemaVersion: 1,
        startStepId: "a",
        steps: [
          { id: "a", title: "A", description: "起点", choices: [{ label: "去未知", nextStepId: "missing" }] },
          { id: "b", title: "B", description: "终点", choices: [] },
        ],
      }),
    ).toThrow(/不存在/);

    // 4. 无终态步骤
    expect(() =>
      validateInteractiveDemoGraph({
        schemaVersion: 1,
        startStepId: "a",
        steps: [
          { id: "a", title: "A", description: "A", choices: [{ label: "去 B", nextStepId: "b" }] },
          { id: "b", title: "B", description: "B", choices: [{ label: "去 A", nextStepId: "a" }] },
        ],
      }),
    ).toThrow(/终态/);

    // 5. 未通过审核的图片资产拒绝绑定
    await expect(
      validateInteractiveDemoManifest(
        {
          schemaVersion: 1,
          startStepId: "a",
          steps: [
            { id: "a", title: "A", description: "A", imageAssetId: "502", choices: [{ label: "结束", nextStepId: "b" }] },
            { id: "b", title: "B", description: "B", choices: [] },
          ],
        },
        {
          ownerId: "10",
          mediaAssets: [
            {
              id: "502",
              ownerId: "10",
              workId: null,
              status: "pending_scan",
              reviewState: "pending",
              blockedDigest: false,
            },
          ],
        },
      ),
    ).rejects.toThrow(AppError);
  });
});

describe("R5 ClamdScannerAdapter 真实 TCP 协议与失败关闭", () => {
  it("解析 clamd zVERSION 时间戳并在 clean / infected / db_stale / unavailable 场景准确判定", async () => {
    const fixedNow = new Date("2026-04-15T12:00:00Z");
    const freshDateStr = new Date("2026-04-15T06:00:00Z").toUTCString();
    const staleDateStr = new Date("2026-04-10T00:00:00Z").toUTCString(); // > 48h

    const parsed = parseClamdVersionReply(`ClamAV 1.3.1/27254/${freshDateStr}`);
    expect(parsed.engine).toBe("ClamAV 1.3.1");
    expect(parsed.signatureDbUpdatedAt).not.toBeNull();

    // 1. Clean
    const cleanServer = await startMockClamdServer({
      versionReply: `ClamAV 1.3.1/27254/${freshDateStr}\0`,
      instreamReply: "stream: OK\0",
    });
    try {
      const scanner = new ClamdScannerAdapter({
        host: "127.0.0.1",
        port: cleanServer.port,
        maxDbAgeHours: 48,
        now: () => fixedNow,
      });
      const res = await scanner.scan(Buffer.from("safe-image-payload"));
      expect(res.status).toBe("clean");
      expect(res.engine).toBe("ClamAV 1.3.1");
      expect(res.signatureDbUpdatedAt).not.toBeNull();
    } finally {
      await cleanServer.close();
    }

    // 2. Infected（使用无害合成协议响应，绝不写入 EICAR 样本字符串）
    const infectedServer = await startMockClamdServer({
      versionReply: `ClamAV 1.3.1/27254/${freshDateStr}\0`,
      instreamReply: "stream: SyntheticTest.Sig FOUND\0",
    });
    try {
      const scanner = new ClamdScannerAdapter({
        host: "127.0.0.1",
        port: infectedServer.port,
        maxDbAgeHours: 48,
        now: () => fixedNow,
      });
      const res = await scanner.scan(Buffer.from("synthetic-trigger-bytes"));
      expect(res.status).toBe("infected");
      expect(res.rawDetail).toContain("SyntheticTest.Sig FOUND");
    } finally {
      await infectedServer.close();
    }

    // 3. 病毒库超过 48 小时过期 -> 拒绝放行
    const staleServer = await startMockClamdServer({
      versionReply: `ClamAV 1.3.1/26000/${staleDateStr}\0`,
      instreamReply: "stream: OK\0",
    });
    try {
      const scanner = new ClamdScannerAdapter({
        host: "127.0.0.1",
        port: staleServer.port,
        maxDbAgeHours: 48,
        now: () => fixedNow,
      });
      const res = await scanner.scan(Buffer.from("safe-image-payload"));
      expect(res.status).toBe("db_stale");
    } finally {
      await staleServer.close();
    }

    // 4. 未配置 CLAMD_HOST -> 严格失败关闭 unavailable
    const unsetScanner = new ClamdScannerAdapter({ host: "", port: 3310, now: () => fixedNow });
    const unsetRes = await unsetScanner.scan(Buffer.from("safe-image-payload"));
    expect(unsetRes.status).toBe("unavailable");

    // 5. 不可达端口 -> 严格失败关闭 unavailable
    const unreachableScanner = new ClamdScannerAdapter({
      host: "127.0.0.1",
      port: 1,
      timeoutMs: 1000,
      now: () => fixedNow,
    });
    const unreachableRes = await unreachableScanner.scan(Buffer.from("safe-image-payload"));
    expect(unreachableRes.status).toBe("unavailable");
  });
});

describe("R5 作品图片静态校验、去 EXIF 重编码与双遍查毒流水线", () => {
  it("拒绝 SVG、伪装 MIME/扩展名、动态 WebP 与超大字节，接受合法静态 PNG 并剥离 EXIF", async () => {
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(
      precheckWorkMediaBuffer({
        buffer: svgBuf,
        declaredMime: "image/png",
        originalFilename: "fake.png",
      }).ok,
    ).toBe(false);

    // 构造带 EXIF 的合法静态 PNG
    const validPng = await sharp({
      create: { width: 120, height: 80, channels: 4, background: { r: 24, g: 120, b: 220, alpha: 1 } },
    })
      .withMetadata({ exif: { IFD0: { ImageDescription: "PRIVATE_EXIF_MARKER" } } })
      .png()
      .toBuffer();

    // 伪装为 jpeg -> 拒绝
    expect(
      precheckWorkMediaBuffer({
        buffer: validPng,
        declaredMime: "image/jpeg",
        originalFilename: "cover.jpg",
      }).ok,
    ).toBe(false);

    // 构造伪造动态 WebP 头部（RIFF....WEBPVP8X + 动画标志位 0x02）
    const animatedWebpFake = Buffer.alloc(32, 0);
    animatedWebpFake.write("RIFF", 0, "ascii");
    animatedWebpFake.write("WEBP", 8, "ascii");
    animatedWebpFake.write("VP8X", 12, "ascii");
    animatedWebpFake[20] = 0x02;
    expect(
      precheckWorkMediaBuffer({
        buffer: animatedWebpFake,
        declaredMime: "image/webp",
        originalFilename: "anim.webp",
      }).ok,
    ).toBe(false);

    // 超 5 MiB 拒绝
    const oversized = Buffer.alloc(MAX_WORK_MEDIA_BYTES + 1, 0xff);
    expect(
      precheckWorkMediaBuffer({
        buffer: oversized,
        declaredMime: "image/jpeg",
        originalFilename: "big.jpg",
      }).ok,
    ).toBe(false);

    // 合法静态 PNG 通过预检并剥离 EXIF 重编码
    const pre = precheckWorkMediaBuffer({
      buffer: validPng,
      declaredMime: "image/png",
      originalFilename: "cover.png",
    });
    expect(pre.ok).toBe(true);
    const derived = await reencodeStaticWorkImage(validPng, "png");
    expect(derived.mime).toBe("image/png");
    expect(derived.width).toBe(120);
    expect(derived.height).toBe(80);
    expect(derived.buffer.toString("latin1")).not.toContain("PRIVATE_EXIF_MARKER");
  });

  it("完整流水线执行双遍查毒后进入 pending_review（绝不跳过人工复核，且不可跳过技术检测）", async () => {
    const storage = await makeTempStorage();
    const rawPng = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 10, g: 160, b: 90 } },
    })
      .png()
      .toBuffer();
    const digest = crypto.createHash("sha256").update(rawPng).digest("hex");
    const qKey = "quarantine/2026/04/0123456789abcdef0123456789abcdef.png";
    await storage.putQuarantine(qKey, rawPng);

    const updates: Array<{ sql: string; values?: unknown[] }> = [];
    const mockDb: DbQueryable = {
      query: vi.fn(async (sql: string, values?: unknown[]) => {
        if (sql.includes('FROM "work_media_assets"')) {
          return {
            rows: [
              {
                id: "700",
                original_filename: "demo.png",
                declared_mime: "image/png",
                quarantine_key: qKey,
                digest,
                status: "pending_scan",
                retry_count: 0,
                blocked_digest: false,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes('FROM "work_module_controls"')) {
          return { rows: [], rowCount: 0 };
        }
        updates.push({ sql, values });
        return { rows: [], rowCount: 1 };
      }) as unknown as DbQueryable["query"],
    };

    let scanCalls = 0;
    const dualCleanScanner: WorkMediaScanner = {
      engine: "clamd-test",
      scan: async (): Promise<WorkMediaScanResult> => {
        scanCalls += 1;
        return {
          status: "clean",
          engine: "clamd-test",
          signatureDbUpdatedAt: new Date("2026-04-15T10:00:00Z"),
          rawDetail: "stream: OK",
          checkedAt: new Date("2026-04-15T12:00:00Z"),
        };
      },
    };

    const result = await processQuarantinedWorkMedia({
      db: mockDb,
      assetId: "700",
      scanner: dualCleanScanner,
      storage,
      now: new Date("2026-04-15T12:00:00Z"),
    });

    expect(scanCalls).toBe(2); // 严格执行原件 + 派生副本双遍扫描
    expect(result.status).toBe("pending_review");
    expect(result.derivedKey).toBeTruthy();
    expect(await storage.getDerived(result.derivedKey!)).not.toBeNull();

    // 审核员不可跳过技术检测
    expect(() =>
      assertWorkMediaPassedTechnicalScan({
        id: "700",
        status: "pending_scan",
        scannedAt: null,
        derivedKey: null,
        derivedDigest: null,
        scanResult: null,
        blockedDigest: false,
      }),
    ).toThrow(AppError);

    expect(() =>
      assertWorkMediaPassedTechnicalScan({
        id: "700",
        status: "pending_review",
        scannedAt: new Date(),
        derivedKey: result.derivedKey,
        derivedDigest: result.derivedDigest,
        scanResult: "clean",
        blockedDigest: false,
      }),
    ).not.toThrow();

    // 当扫描器不可用时，必须返回 scan_unavailable 且不写 derived
    const unavailableScanner: WorkMediaScanner = {
      engine: "clamd-test",
      scan: async () => ({
        status: "unavailable",
        engine: "clamd-test",
        signatureDbUpdatedAt: null,
        rawDetail: "连接被拒绝",
        checkedAt: new Date("2026-04-15T12:00:00Z"),
      }),
    };
    const failClosed = await processQuarantinedWorkMedia({
      db: mockDb,
      assetId: "700",
      scanner: unavailableScanner,
      storage,
      now: new Date("2026-04-15T12:00:00Z"),
    });
    expect(failClosed.status).toBe("scan_unavailable");
    expect(failClosed.uiCategory).toBe("temporarily_unavailable");
    expect(failClosed.derivedKey).toBeNull();
    expect(failClosed.retryable).toBe(true);
    expect(updates.length).toBeGreaterThan(0);
  });
});

describe("R5 外部链接安全守卫与 7 天复核有效期", () => {
  it("仅允许 HTTPS，拒绝 HTTP/短链/私有IP/安装包，并返回明确未检测信誉文案", () => {
    const ok = validateWorkExternalUrlStatic("https://example.org/demo-app");
    expect(ok.allowed).toBe(true);
    expect(ok.hostAscii).toBe("example.org");
    expect(ok.reputationLabel).toBe(UNVERIFIED_REPUTATION_LABEL);
    expect(ok.warningLabel).toBe(EXTERNAL_SITE_WARNING_LABEL);

    expect(validateWorkExternalUrlStatic("http://example.org/demo").allowed).toBe(false);
    expect(validateWorkExternalUrlStatic("javascript:alert(1)").allowed).toBe(false);
    expect(validateWorkExternalUrlStatic("data:text/html,hi").allowed).toBe(false);
    expect(validateWorkExternalUrlStatic("file:///etc/passwd").allowed).toBe(false);
    expect(validateWorkExternalUrlStatic("https://127.0.0.1/app").allowed).toBe(false);
    expect(validateWorkExternalUrlStatic("https://10.0.0.1/app").allowed).toBe(false);
    expect(validateWorkExternalUrlStatic("https://bit.ly/abc123").reasonCode).toBe(
      "shortener_disallowed",
    );
    expect(validateWorkExternalUrlStatic("https://t.co/xyz").reasonCode).toBe(
      "shortener_disallowed",
    );
    expect(validateWorkExternalUrlStatic("https://example.org/setup.exe").reasonCode).toBe(
      "installer_disallowed",
    );
    expect(validateWorkExternalUrlStatic("https://example.org/app.dmg").reasonCode).toBe(
      "installer_disallowed",
    );
    expect(validateWorkExternalUrlStatic("https://example.org/release.zip").reasonCode).toBe(
      "installer_disallowed",
    );
  });

  it("强制执行域名停用策略与 7 天复核过期暂停", () => {
    const now = new Date("2026-04-20T00:00:00Z");
    const verified6DaysAgo = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
    const verified8DaysAgo = new Date(
      now.getTime() - (EXTERNAL_REVERIFY_DAYS + 1) * 24 * 60 * 60 * 1000,
    );

    const fresh = evaluateWorkExternalGuardPure({
      rawUrl: "https://example.org/tool",
      verifiedAt: verified6DaysAgo,
      enforceExpiry: true,
      now,
    });
    expect(fresh.allowed).toBe(true);
    expect(fresh.expired).toBe(false);
    expect(fresh.reputationLabel).toBe(UNVERIFIED_REPUTATION_LABEL);

    const expired = evaluateWorkExternalGuardPure({
      rawUrl: "https://example.org/tool",
      verifiedAt: verified8DaysAgo,
      enforceExpiry: true,
      now,
    });
    expect(expired.allowed).toBe(false);
    expect(expired.expired).toBe(true);
    expect(expired.reasonCode).toBe("external_expired");

    const disabledDomain = evaluateWorkExternalGuardPure({
      rawUrl: "https://sub.blocked.org/tool",
      verifiedAt: verified6DaysAgo,
      enforceExpiry: true,
      rules: {
        disabledDomains: ["blocked.org"],
        deniedDomainRules: [],
      },
      now,
    });
    expect(disabledDomain.allowed).toBe(false);
    expect(disabledDomain.reasonCode).toBe("domain_disabled");
  });
});

describe("R5 权限、开关交集、禁止自审与准确安全徽章策略", () => {
  it("严格禁止自审（含 owner/admin/moderator），版主严格按辖区与 MFA 鉴权", () => {
    // 即使是 owner，审核自己的作品也必须拒绝 RECUSAL_REQUIRED
    const selfOwner = evaluateWorkReviewPermission({
      actor: { id: "1", role: "owner", status: "active", mfaEnabled: true },
      topicAuthorId: "1",
      versionCreatedBy: "1",
      hasCategoryReviewScope: true,
    });
    expect(selfOwner.allowed).toBe(false);
    expect(selfOwner.code).toBe("RECUSAL_REQUIRED");

    // 管理员审核他人作品但未开启 MFA -> MFA_REQUIRED
    const adminNoMfa = evaluateWorkReviewPermission({
      actor: { id: "2", role: "admin", status: "active", mfaEnabled: false },
      topicAuthorId: "1",
      versionCreatedBy: "1",
      hasCategoryReviewScope: false,
    });
    expect(adminNoMfa.allowed).toBe(false);
    expect(adminNoMfa.code).toBe("MFA_REQUIRED");

    // 版主无该分类权限 -> SCOPE_DENIED
    const modWrongCat = evaluateWorkReviewPermission({
      actor: { id: "3", role: "moderator", status: "active", mfaEnabled: true },
      topicAuthorId: "1",
      versionCreatedBy: "1",
      hasCategoryReviewScope: false,
    });
    expect(modWrongCat.allowed).toBe(false);
    expect(modWrongCat.code).toBe("SCOPE_DENIED");

    // 版主有该分类权限 + MFA + 非本人 -> 通过
    const modValid = evaluateWorkReviewPermission({
      actor: { id: "3", role: "moderator", status: "active", mfaEnabled: true },
      topicAuthorId: "1",
      versionCreatedBy: "1",
      hasCategoryReviewScope: true,
    });
    expect(modValid.allowed).toBe(true);
  });

  it("功能开关与模块停用实时取交集控制运行与投稿能力", () => {
    const baseFeatures = {
      works: true,
      workSubmissions: true,
      workRuntime: true,
      workFeatured: true,
      workSampleGallery: false,
      workImageUpload: false,
    };

    const guestActions = computeWorkAllowedActions({
      features: baseFeatures,
      actor: { id: null, role: "guest" },
      topicAuthorId: "10",
      workDisplayStatus: "published",
      activeVersion: {
        delivery: "local_module",
        moduleKey: "paper-wing",
        reviewState: "approved",
        createdBy: "10",
      },
      moduleDisabled: false,
      externalGuard: null,
      hasCategoryReviewScope: false,
    });
    expect(guestActions.canView).toBe(true);
    expect(guestActions.canRun).toBe(true);

    // 关闭 workRuntime -> 停用运行但仍可读讨论
    const runtimeOff = computeWorkAllowedActions({
      features: { ...baseFeatures, workRuntime: false },
      actor: { id: null, role: "guest" },
      topicAuthorId: "10",
      workDisplayStatus: "published",
      activeVersion: {
        delivery: "local_module",
        moduleKey: "paper-wing",
        reviewState: "approved",
        createdBy: "10",
      },
      moduleDisabled: false,
      externalGuard: null,
      hasCategoryReviewScope: false,
    });
    expect(runtimeOff.canView).toBe(true);
    expect(runtimeOff.canRun).toBe(false);

    // 模块被应急停用 -> canRun=false
    const modDisabled = computeWorkAllowedActions({
      features: baseFeatures,
      actor: { id: null, role: "guest" },
      topicAuthorId: "10",
      workDisplayStatus: "published",
      activeVersion: {
        delivery: "local_module",
        moduleKey: "paper-wing",
        reviewState: "approved",
        createdBy: "10",
      },
      moduleDisabled: true,
      externalGuard: null,
      hasCategoryReviewScope: false,
    });
    expect(modDisabled.canRun).toBe(false);

    // 徽章文案严格准确，不含夸大安全承诺
    const badges = buildWorkSecurityBadges({
      delivery: "local_module",
      hasApprovedReadyImages: true,
      externalGuard: null,
    });
    expect(badges.accessBadge).toBe("本地互动演示");
    expect(badges.mediaScanBadge).toBe("图片检测未发现已知威胁");
    expect(JSON.stringify(badges)).not.toContain("绝对安全");
    expect(JSON.stringify(badges)).not.toContain("无毒认证");
  });

  it("reviewWorkVersion 强制乐观锁 409 VERSION_CONFLICT，撤销当前版本绝不自动回退旧版本", async () => {
    const createMockPool = (rowOverride: Record<string, unknown> = {}) => {
      const queries: Array<{ sql: string; values?: unknown[] }> = [];
      const mockClient = {
        query: vi.fn(async (sql: string, values?: unknown[]) => {
          queries.push({ sql, values });
          if (sql.includes('FROM "settings"')) {
            return { rows: [{ value: { works: true, workSubmissions: true, workRuntime: true } }], rowCount: 1 };
          }
          if (sql.includes('FROM "work_versions" v')) {
            return {
              rows: [
                {
                  version_id: "302",
                  work_id: "99",
                  topic_id: "500",
                  category_id: "2",
                  topic_author_id: "10",
                  work_current_version_id: "302",
                  work_display_status: "published",
                  work_revision: "5",
                  label: "v1.3",
                  delivery: "local_module",
                  module_key: "paper-wing",
                  external_url: null,
                  manifest: { moduleKey: "paper-wing", schemaVersion: 1, lateGateRadius: 92, earlyGateRadius: 92 },
                  media_asset_ids: [],
                  cover_asset_id: null,
                  review_state: "approved",
                  created_by: "10",
                  rights_confirmed: true,
                  ...rowOverride,
                },
              ],
              rowCount: 1,
            };
          }
          if (sql.includes('UPDATE "works"') && sql.includes('RETURNING "revision"')) {
            return { rows: [{ revision: "6" }], rowCount: 1 };
          }
          return { rows: [], rowCount: 1 };
        }),
        release: vi.fn(),
      };
      return {
        queries,
        pool: {
          connect: vi.fn(async () => mockClient),
        } as unknown as Parameters<typeof reviewWorkVersion>[0]["pool"],
      };
    };

    // 1. 乐观锁冲突：当前 revision=5，请求传 expectedVersion=4 -> 抛 409 VERSION_CONFLICT
    const conflictMock = createMockPool({ review_state: "submitted" });
    await expect(
      reviewWorkVersion({
        versionId: "302",
        actor: { id: "2", role: "admin", status: "active", mfaEnabled: true },
        action: "approve",
        reason: "审批并发测试",
        expectedVersion: 4,
        requestId: "req_test_conflict",
        pool: conflictMock.pool,
      }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT", status: 409 });

    // 2. 撤销当前生效版本：不自动回退旧版本，置 current_version_id = NULL 且 display_status = 'paused'
    const revokeMock = createMockPool({ review_state: "approved", work_current_version_id: "302" });
    const revoked = await reviewWorkVersion({
      versionId: "302",
      actor: { id: "2", role: "admin", status: "active", mfaEnabled: true },
      action: "revoke",
      reason: "发现异常撤销当前版本",
      expectedVersion: 5,
      requestId: "req_test_revoke",
      pool: revokeMock.pool,
    });
    expect(revoked.reviewState).toBe("revoked");
    expect(revoked.currentVersionId).toBeNull();
    expect(revoked.workDisplayStatus).toBe("paused");
    expect(revoked.workRevision).toBe(6);

    const updateWorkSql = revokeMock.queries.find((q) => q.sql.includes('UPDATE "works"'));
    expect(updateWorkSql?.sql).toContain('"current_version_id" = NULL');
    expect(updateWorkSql?.sql).toContain('"display_status" = \'paused\'');

    // 3. 确认写入了 audit 审计日志
    const auditSql = revokeMock.queries.find((q) => q.sql.includes('INSERT INTO "audit"'));
    expect(auditSql).toBeDefined();
  });
});
