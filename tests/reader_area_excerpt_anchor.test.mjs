import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright-core';

const readerDir = join(import.meta.dirname, '../src/components/reader');
const executablePath = process.env.CHROME_PATH || (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  : chromium.executablePath());
const browserOptions = {
  skip: !existsSync(executablePath) && 'Set CHROME_PATH to run headless Chromium tests',
};

test('Markdown area excerpt follows centered shift AND reflows width/height when sidebar compresses text', browserOptions, async t => {
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--mute-audio', '--disable-background-networking'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

  const bundle = buildSync({
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    external: ['node:worker_threads'],
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      resolveDir: readerDir,
      loader: 'tsx',
      contents: `
        import { useEffect, useRef, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { useEpubInkGeometry, projectEpubRegion } from './epubInkGeometry';

        function Harness() {
          const paperRef = useRef<HTMLDivElement>(null);
          const [sidebarWidth, setSidebarWidth] = useState(0);
          const [anchor, setAnchor] = useState<ReturnType<ReturnType<typeof useEpubInkGeometry>['tryCapture']>>(undefined);
          const [rawRect, setRawRect] = useState({ x: 0, y: 0, width: 0, height: 0, isNormalized: true });
          const layoutSig = String(sidebarWidth);
          const geometry = useEpubInkGeometry(paperRef, true, 0, 0, [], layoutSig, false);

          useEffect(() => {
            (window as unknown as Record<string, unknown>).__harness = {
              captureTarget: () => {
                const paper = paperRef.current!;
                const target = paper.querySelector('#target-block')!.getBoundingClientRect();
                const box = paper.getBoundingClientRect();
                const pad = 10;
                const rect = {
                  x: (target.left - pad - box.left) / box.width,
                  y: (target.top - pad - box.top) / box.height,
                  width: (target.width + pad * 2) / box.width,
                  height: (target.height + pad * 2) / box.height,
                  isNormalized: true,
                };
                setRawRect(rect);
                const captured = geometry.tryCapture(rect);
                setAnchor(captured);
                return Boolean(captured);
              },
              setSidebarWidth,
              measure: () => {
                const paper = paperRef.current!;
                const box = paper.getBoundingClientRect();
                const target = paper.querySelector('#target-block')!.getBoundingClientRect();
                const projected = projectEpubRegion(paper, rawRect, anchor);
                return {
                  paper: { left: box.left, right: box.right, width: box.width },
                  target: { left: target.left, top: target.top, right: target.right, bottom: target.bottom, width: target.width, height: target.height },
                  overlay: {
                    left: box.left + projected.x * box.width,
                    top: box.top + projected.y * box.height,
                    right: box.left + (projected.x + projected.width) * box.width,
                    bottom: box.top + (projected.y + projected.height) * box.height,
                    width: projected.width * box.width,
                    height: projected.height * box.height,
                  },
                };
              },
              ready: () => geometry.revision > 0,
            };
          }, [geometry, rawRect, anchor]);

          return (
            <div style={{ display: 'flex', width: '1200px' }}>
              <div
                ref={paperRef}
                className="ar-reader-page"
                data-page-index="0"
                style={{ position: 'relative', flex: '1 1 0', minWidth: 0, background: '#fff' }}
              >
                <article
                  className="ar-reader-article"
                  style={{ maxWidth: '820px', margin: '0 auto', padding: '32px', fontSize: '16px', lineHeight: '24px', boxSizing: 'border-box' }}
                >
                  <h1>摘要</h1>
                  <div id="target-block">
                    <p>
                      白光内镜（WLI）模型可在训练阶段利用配对的苏木精-伊红（H&amp;E）组织学图像作为特权监督；受试者工作特征曲线下面积（AUROC）一旦升高，通常即被解读为组织信息已迁移至模型。本文以五项审计检查（C1-C5）检验这一解读，数据包括 1,692 例配对检查、三套患者互斥的五折划分与外部真值框。
                    </p>
                    <p>关键词：特权信息 · 内镜-病理 · 知识蒸馏 · 多示例学习 · 校准审计</p>
                  </div>
                  <h2>1 引言</h2>
                </article>
              </div>
              {sidebarWidth > 0 && <aside style={{ width: sidebarWidth + 'px', flex: 'none' }}>Sidebar</aside>}
            </div>
          );
        }

        createRoot(document.getElementById('root')!).render(<Harness />);
      `,
    },
  });

  await page.route('http://localhost/', route => route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: '<!doctype html><html><body style="margin:0"><div id="root"></div></body></html>',
  }));
  await page.goto('http://localhost/');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.waitForFunction(() => Boolean((window).__harness?.ready?.()));

  const captured = await page.evaluate(() => (window).__harness.captureTarget());
  assert.equal(captured, true, 'Markdown article should capture textGeometryAnchor for area excerpts');

  await page.waitForTimeout(30);
  const wide = await page.evaluate(() => (window).__harness.measure());

  // Compress the viewport hard enough that the article narrows AND text wraps onto extra lines.
  await page.evaluate(() => (window).__harness.setSidebarWidth(540));
  await page.waitForTimeout(60);
  const compressed = await page.evaluate(() => (window).__harness.measure());

  assert.ok(compressed.target.width < wide.target.width - 100, 'Compressed viewport must narrow the article');
  assert.ok(compressed.target.height > wide.target.height + 20, 'Compressed viewport must reflow text into extra lines');
  assert.ok(compressed.overlay.left <= compressed.target.left + 1, `Overlay left must cover target: ${compressed.overlay.left} vs ${compressed.target.left}`);
  assert.ok(compressed.overlay.top <= compressed.target.top + 1, `Overlay top must cover target: ${compressed.overlay.top} vs ${compressed.target.top}`);
  assert.ok(compressed.overlay.right >= compressed.target.right - 1, `Overlay right must cover target: ${compressed.overlay.right} vs ${compressed.target.right}`);
  assert.ok(compressed.overlay.bottom >= compressed.target.bottom - 1, `Overlay bottom must cover reflowed bottom lines: ${compressed.overlay.bottom} vs ${compressed.target.bottom}`);
  assert.ok(compressed.overlay.right <= compressed.paper.right + 1, `Overlay right must not overflow compressed paper: ${compressed.overlay.right} vs ${compressed.paper.right}`);
  assert.ok(Math.abs((compressed.overlay.bottom - compressed.target.bottom) - (wide.overlay.bottom - wide.target.bottom)) < 6, 'Bottom padding should stay consistent after reflow');
});

test('Markdown pen strokes (paragraph W-stroke, underline, narrow side mark) follow reflowed content', browserOptions, async t => {
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--mute-audio', '--disable-background-networking'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

  const bundle = buildSync({
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    external: ['node:worker_threads'],
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      resolveDir: readerDir,
      loader: 'tsx',
      contents: `
        import { useEffect, useRef, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { useEpubInkGeometry } from './epubInkGeometry';
        import { bounds } from './pageGeometry';
        import type { CodablePoint, PageAnnotation } from '../../types/aexus';

        function Harness() {
          const paperRef = useRef<HTMLDivElement>(null);
          const [sidebarWidth, setSidebarWidth] = useState(0);
          const [annotations, setAnnotations] = useState<PageAnnotation[]>([]);
          const geometry = useEpubInkGeometry(paperRef, true, 0, 0, annotations, String(sidebarWidth), false);

          useEffect(() => {
            (window as unknown as Record<string, unknown>).__harness = {
              addStrokes: () => {
                const paper = paperRef.current!;
                const box = paper.getBoundingClientRect();
                const norm = (x: number, y: number): CodablePoint => ({
                  x: (x - box.left) / box.width,
                  y: (y - box.top) / box.height,
                });
                const para = paper.querySelector('#intro-p')!.getBoundingClientRect();
                // 1. W-shaped pen stroke spanning the full paragraph
                const wPts = [
                  norm(para.left + 8, para.top - 6),
                  norm(para.left + para.width * 0.25, para.bottom - 4),
                  norm(para.left + para.width * 0.5, para.top + 8),
                  norm(para.left + para.width * 0.75, para.bottom - 2),
                  norm(para.right - 8, para.top + 4),
                ];
                // 2. Thin underline drawn 3px below an inline phrase
                const phrase = paper.querySelector('#phrase')!.getBoundingClientRect();
                const ulPts = [
                  norm(phrase.left, phrase.bottom + 3),
                  norm((phrase.left + phrase.right) / 2, phrase.bottom + 3),
                  norm(phrase.right, phrase.bottom + 3),
                ];
                // 3. Narrow vertical circle only over the left 70px across 2 lines
                const narrowPts = [
                  norm(para.left + 4, para.top + 4),
                  norm(para.left + 70, para.top + 4),
                  norm(para.left + 70, para.top + 44),
                  norm(para.left + 4, para.top + 44),
                ];
                const make = (id: string, pts: CodablePoint[]): PageAnnotation => geometry.capture({
                  id,
                  studySetID: 's',
                  documentID: 'd',
                  pageIndex: 0,
                  kind: 'inkPen',
                  points: pts,
                  rect: bounds(pts),
                  colorIndex: 1,
                  lineWidth: 2.5,
                  opacity: 0.92,
                  createdAt: 1,
                });
                const created = [make('w', wPts), make('ul', ulPts), make('narrow', narrowPts)];
                setAnnotations(created);
                return created.every(m => Boolean(m.textGeometryAnchor));
              },
              setSidebarWidth,
              measure: () => {
                const paper = paperRef.current!;
                const box = paper.getBoundingClientRect();
                const para = paper.querySelector('#intro-p')!.getBoundingClientRect();
                const phrase = paper.querySelector('#phrase')!.getBoundingClientRect();
                const byId: Record<string, { left: number; top: number; right: number; bottom: number; width: number; height: number; pointCount: number }> = {};
                for (const mark of geometry.ink) {
                  const xs = mark.points.map(p => box.left + p.x * box.width);
                  const ys = mark.points.map(p => box.top + p.y * box.height);
                  const left = Math.min(...xs), right = Math.max(...xs);
                  const top = Math.min(...ys), bottom = Math.max(...ys);
                  byId[mark.id] = { left, top, right, bottom, width: right - left, height: bottom - top, pointCount: mark.points.length };
                }
                return {
                  paper: { left: box.left, right: box.right },
                  para: { left: para.left, top: para.top, right: para.right, bottom: para.bottom, width: para.width, height: para.height },
                  phrase: { left: phrase.left, top: phrase.top, right: phrase.right, bottom: phrase.bottom, width: phrase.width },
                  marks: byId,
                };
              },
              ready: () => geometry.revision > 0,
            };
          }, [geometry]);

          return (
            <div style={{ display: 'flex', width: '1200px' }}>
              <div
                ref={paperRef}
                className="ar-reader-page"
                data-page-index="0"
                style={{ position: 'relative', flex: '1 1 0', minWidth: 0, background: '#fff' }}
              >
                <article
                  className="ar-reader-article"
                  style={{ maxWidth: '820px', margin: '0 auto', padding: '32px', fontSize: '16px', lineHeight: '24px', boxSizing: 'border-box' }}
                >
                  <p>前置段落内容，用于制造压缩视口后的纵向位置整体下移，确保下方引言段落在压缩后发生明显换行与位移。</p>
                  <p id="intro-p">
                    窄带成像 (NBI) 可显示微血管 [9,3]，而存档数据中与 H&amp;E 配对的常规做法是在训练阶段利用这种配对，具体途径为<span id="phrase">知识蒸馏</span>或表征对齐。表层效应可能更大：仅加入 282 例非息肉阴性检查，就使结肠 AUROC 显著升高；七任务预测头、未经校准的类别加权、粗粒度置换、与病灶重叠的轨迹以及固定阈值，也各自会扭曲比较结果。在压缩视口后，本段需要自动换行并增长高度，画笔轨迹也必须跟随段落内容保持对齐。
                  </p>
                </article>
              </div>
              {sidebarWidth > 0 && <aside style={{ width: sidebarWidth + 'px', flex: 'none' }}>Sidebar</aside>}
            </div>
          );
        }

        createRoot(document.getElementById('root')!).render(<Harness />);
      `,
    },
  });

  await page.route('http://localhost/', route => route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: '<!doctype html><html><body style="margin:0"><div id="root"></div></body></html>',
  }));
  await page.goto('http://localhost/');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.waitForFunction(() => Boolean((window).__harness?.ready?.()));

  const anchored = await page.evaluate(() => (window).__harness.addStrokes());
  assert.equal(anchored, true, 'All pen strokes should capture textGeometryAnchor');

  await page.waitForTimeout(40);
  const wide = await page.evaluate(() => (window).__harness.measure());

  await page.evaluate(() => (window).__harness.setSidebarWidth(540));
  await page.waitForTimeout(60);
  const compressed = await page.evaluate(() => (window).__harness.measure());

  // 1. Paragraph W-stroke shrinks horizontally with paragraph, grows vertically with reflowed lines, never overflows
  assert.ok(compressed.para.height > wide.para.height + 20, 'Paragraph must reflow taller');
  assert.ok(compressed.marks.w.pointCount === 5, 'W-stroke preserves all 5 control points');
  assert.ok(compressed.marks.w.right <= compressed.paper.right + 1, `W-stroke must not overflow right: ${compressed.marks.w.right} vs ${compressed.paper.right}`);
  assert.ok(compressed.marks.w.width < wide.marks.w.width - 100, 'W-stroke width must shrink with compressed paragraph');
  assert.ok(compressed.marks.w.height > wide.marks.w.height + 15, 'W-stroke height must grow with reflowed paragraph');
  assert.ok(Math.abs(compressed.marks.w.bottom - compressed.para.bottom) < 8, 'W-stroke bottom must track reflowed paragraph bottom');

  // 2. Underline stays directly beneath the moved phrase "知识蒸馏"
  assert.ok(Math.abs(compressed.marks.ul.left - compressed.phrase.left) < 4, `Underline left drifted: ${compressed.marks.ul.left} vs ${compressed.phrase.left}`);
  assert.ok(Math.abs(compressed.marks.ul.right - compressed.phrase.right) < 4, `Underline right drifted: ${compressed.marks.ul.right} vs ${compressed.phrase.right}`);
  assert.ok(Math.abs(compressed.marks.ul.top - (compressed.phrase.bottom + 3)) < 4, `Underline top drifted: ${compressed.marks.ul.top} vs ${compressed.phrase.bottom + 3}`);

  // 3. Narrow multi-line mark does NOT collapse to zero width when paragraph narrows
  assert.ok(Math.abs(compressed.marks.narrow.width - wide.marks.narrow.width) < 4, `Narrow stroke width collapsed or drifted: ${compressed.marks.narrow.width} vs ${wide.marks.narrow.width}`);
  assert.ok(Math.abs(compressed.marks.narrow.left - (compressed.para.left + 4)) < 4, 'Narrow stroke left tracks paragraph left');
});
