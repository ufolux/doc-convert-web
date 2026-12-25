/**
 * 用真实 PDF 做一次端到端检查：合并、拆分，再用 pdf.js 读回输出、抽取文字确认页序。
 * 用法：npx vite-node scripts/smoke-real-pdfs.ts <a.pdf> <b.pdf> ...
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { mergePdfs, splitPdf } from '../src/converters/pdf';
import { parseRanges } from '../src/converters/ranges';

async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    out.push(tc.items.map((it) => ('str' in it ? it.str : '')).join(' ').replace(/\s+/g, ' ').trim().slice(0, 60));
  }
  await doc.loadingTask.destroy();
  return out;
}

const files = process.argv.slice(2);
mkdirSync('test-output', { recursive: true });
const inputs = files.map((f) => ({ name: basename(f), bytes: new Uint8Array(readFileSync(f)) }));
const srcTexts = await Promise.all(inputs.map((i) => pageTexts(i.bytes)));
inputs.forEach((i, k) => console.log(`${i.name}: ${srcTexts[k].length} 页`));

// 合并（倒序，验证顺序控制）
const order = [...inputs.keys()].reverse();
let t = performance.now();
const merged = await mergePdfs(order.map((k) => inputs[k]));
const mergedTexts = await pageTexts(merged);
const expected = order.flatMap((k) => srcTexts[k]);
const mergeOk = JSON.stringify(mergedTexts) === JSON.stringify(expected);
writeFileSync('test-output/merged.pdf', merged);
console.log(`合并：${mergedTexts.length} 页（期望 ${expected.length}），页序${mergeOk ? '一致' : '不一致'}，${(performance.now() - t).toFixed(0)} ms`);
if (!mergeOk) process.exitCode = 1;

// 拆分：对最大的文件按范围拆
const big = inputs.reduce((a, b) => (b.bytes.length > a.bytes.length ? b : a));
const bigTexts = srcTexts[inputs.indexOf(big)];
const n = bigTexts.length;
const groups = parseRanges(`1-2, ${n}, 4-3, ${Math.min(5, n)}-`, n);
t = performance.now();
const parts = await splitPdf(big.bytes, groups, big.name);
for (const [i, part] of parts.entries()) {
  const got = await pageTexts(part);
  const want = groups[i].map((p) => bigTexts[p]);
  const ok = JSON.stringify(got) === JSON.stringify(want);
  writeFileSync(`test-output/split_${i + 1}.pdf`, part);
  console.log(`拆分 ${big.name} 第 ${i + 1} 份：页 [${groups[i].map((p) => p + 1)}]，${ok ? '内容一致' : '内容不一致'}`);
  if (!ok) process.exitCode = 1;
}
console.log(`拆分耗时 ${(performance.now() - t).toFixed(0)} ms`);
