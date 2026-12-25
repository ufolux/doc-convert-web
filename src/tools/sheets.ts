import { $, toast, wireDrop, withBusy } from '../ui';
import { saveBlob, zipFiles, formatSize } from '../lib/download';
import { runInWorker } from '../workers/client';
import { cellToString, decodeText, detectDelimiter, parseCsv, stripBom, type Delimiter } from '../converters/csv';
import type { SheetRows } from '../converters/sheets';

const PREVIEW_ROWS = 20;
const PREVIEW_COLS = 12;
const DELIM_NAMES: Record<Delimiter, string> = { ',': '逗号', ';': '分号', '\t': '制表符', '|': '竖线' };

function previewTable(rows: unknown[][]): HTMLTableElement {
  const table = document.createElement('table');
  table.className = 'sheet-preview';
  for (const r of rows.slice(0, PREVIEW_ROWS)) {
    const tr = document.createElement('tr');
    for (const c of r.slice(0, PREVIEW_COLS)) {
      const td = document.createElement('td');
      td.textContent = cellToString(c);
      tr.append(td);
    }
    table.append(tr);
  }
  return table;
}

function safeFileName(s: string): string {
  return s.replace(/[\\/:*?"<>|]+/g, '_') || 'sheet';
}

export function init(): void {
  const panel = $('panel-sheets');
  panel.innerHTML = `
    <h1 class="tool-title">Excel ⇄ CSV</h1>
    <label class="drop" id="s-drop">
      <input type="file" id="s-input" accept=".xlsx,.csv,.tsv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" multiple hidden />
      <strong>拖入 .xlsx 转成 CSV，或拖入 CSV 转成 Excel</strong>
      <span>多个 CSV 会合成一个 Excel，每个文件一个工作表</span>
    </label>

    <div id="s-xlsx" hidden>
      <div class="split-file"><span id="s-xlsx-name"></span><button class="ghost s-reset">换文件</button></div>
      <div class="form-grid">
        <label>工作表 <select id="s-sheet"></select></label>
        <label>分隔符
          <select id="s-delim">
            <option value=",">逗号 ,</option>
            <option value=";">分号 ;</option>
            <option value="\t">制表符（TSV）</option>
          </select>
        </label>
        <label class="inline-check"><input type="checkbox" id="s-bom" checked /> 加 BOM（Excel 打开中文不乱码）</label>
      </div>
      <p class="preview" id="s-xlsx-info"></p>
      <div class="table-wrap" id="s-xlsx-preview"></div>
      <div class="actions">
        <button class="ghost" id="s-all" hidden>全部工作表（ZIP）</button>
        <button class="primary" id="s-csv">下载 CSV</button>
      </div>
    </div>

    <div id="s-csvs" hidden>
      <div class="split-file"><span id="s-csv-name"></span><button class="ghost s-reset">换文件</button></div>
      <div class="form-grid">
        <label class="inline-check"><input type="checkbox" id="s-infer" checked /> 把数字识别成数值（保留 007、身份证号这类文本）</label>
      </div>
      <ul class="results" id="s-csv-list"></ul>
      <div class="table-wrap" id="s-csv-preview"></div>
      <div class="actions">
        <button class="primary" id="s-xlsx-run">生成 Excel</button>
      </div>
    </div>`;

  let workbook: SheetRows[] = [];
  let xlsxBase = 'workbook';
  let csvs: { name: string; text: string; delimiter: Delimiter }[] = [];
  const sheetSel = $<HTMLSelectElement>('s-sheet');

  function showXlsx(): void {
    const sheet = workbook[Number(sheetSel.value)] ?? workbook[0];
    const rows = sheet?.rows ?? [];
    const cols = rows.reduce((m, r) => Math.max(m, r.length), 0);
    $('s-xlsx-info').textContent = `${rows.length} 行 × ${cols} 列${rows.length > PREVIEW_ROWS || cols > PREVIEW_COLS ? `，下面只预览前 ${PREVIEW_ROWS} 行、${PREVIEW_COLS} 列` : ''}`;
    $('s-xlsx-preview').replaceChildren(previewTable(rows));
  }

  function reset(): void {
    workbook = [];
    csvs = [];
    $('s-xlsx').hidden = true;
    $('s-csvs').hidden = true;
    $('s-drop').hidden = false;
  }

  async function load(files: File[]): Promise<void> {
    const xlsx = files.find((f) => /\.xlsx$/i.test(f.name));
    const csvFiles = files.filter((f) => /\.(csv|tsv|txt)$/i.test(f.name));
    if (files.some((f) => /\.xls$/i.test(f.name)) && !xlsx && !csvFiles.length) {
      toast('暂不支持旧版 .xls，请先在 Excel 里另存为 .xlsx', true);
      return;
    }
    if (xlsx || csvFiles.length) {
      // 换成另一种方向时，先收起上一次的结果
      $('s-xlsx').hidden = true;
      $('s-csvs').hidden = true;
    }
    if (xlsx) {
      if (files.length > 1) toast('一次只能转换一个 Excel 文件，已使用第一个', true);
      const drop = $('s-drop');
      drop.classList.add('busy');
      try {
        workbook = await runInWorker('readWorkbook', [await xlsx.arrayBuffer()]);
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), true);
        return;
      } finally {
        drop.classList.remove('busy');
      }
      xlsxBase = safeFileName(xlsx.name.replace(/\.xlsx$/i, ''));
      sheetSel.replaceChildren(
        ...workbook.map((s, i) => {
          const o = document.createElement('option');
          o.value = String(i);
          o.textContent = s.name;
          return o;
        }),
      );
      $('s-xlsx-name').textContent = `${xlsx.name} · ${workbook.length} 个工作表 · ${formatSize(xlsx.size)}`;
      $('s-all').hidden = workbook.length < 2;
      showXlsx();
      $('s-drop').hidden = true;
      $('s-xlsx').hidden = false;
      return;
    }
    if (csvFiles.length) {
      csvs = [];
      const list = $('s-csv-list');
      list.replaceChildren();
      for (const f of csvFiles) {
        const { text: raw, encoding } = decodeText(new Uint8Array(await f.arrayBuffer()));
        const text = stripBom(raw);
        const delimiter = /\.tsv$/i.test(f.name) ? '\t' : detectDelimiter(text);
        csvs.push({ name: f.name, text, delimiter });
        const rows = parseCsv(text, delimiter);
        const li = document.createElement('li');
        li.textContent = `${f.name} · ${rows.length} 行 · ${encoding} · 分隔符：${DELIM_NAMES[delimiter]}`;
        list.append(li);
      }
      $('s-csv-name').textContent = `${csvs.length} 个 CSV 文件`;
      $('s-csv-preview').replaceChildren(previewTable(parseCsv(csvs[0].text, csvs[0].delimiter)));
      $('s-drop').hidden = true;
      $('s-csvs').hidden = false;
      return;
    }
    if (files.length) toast('请选择 .xlsx 或 .csv 文件', true);
  }

  wireDrop($('s-drop'), $<HTMLInputElement>('s-input'), (files) => void load(files));
  panel.querySelectorAll('.s-reset').forEach((b) => b.addEventListener('click', reset));
  sheetSel.addEventListener('change', showXlsx);

  const csvOpts = () => ({
    delimiter: $<HTMLSelectElement>('s-delim').value as Delimiter,
    bom: $<HTMLInputElement>('s-bom').checked,
  });
  const ext = () => (csvOpts().delimiter === '\t' ? 'tsv' : 'csv');

  const csvBtn = $<HTMLButtonElement>('s-csv');
  csvBtn.addEventListener('click', () =>
    withBusy(csvBtn, '正在转换…', async () => {
      const sheet = workbook[Number(sheetSel.value)];
      if (!sheet) return;
      const bytes = await runInWorker('sheetToCsv', [sheet.rows, csvOpts()]);
      const name = workbook.length > 1 ? `${xlsxBase}_${safeFileName(sheet.name)}.${ext()}` : `${xlsxBase}.${ext()}`;
      saveBlob(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'text/csv;charset=utf-8' }), name);
      toast(`已生成 ${name}`);
    }),
  );

  const allBtn = $<HTMLButtonElement>('s-all');
  allBtn.addEventListener('click', () =>
    withBusy(allBtn, '正在转换…', async () => {
      const files = [];
      for (const s of workbook) {
        files.push({ name: `${safeFileName(s.name)}.${ext()}`, bytes: await runInWorker('sheetToCsv', [s.rows, csvOpts()]) });
      }
      saveBlob(await zipFiles(files), `${xlsxBase}_CSV.zip`);
      toast(`已把 ${files.length} 个工作表打包下载`);
    }),
  );

  const xlsxBtn = $<HTMLButtonElement>('s-xlsx-run');
  xlsxBtn.addEventListener('click', () =>
    withBusy(xlsxBtn, '正在生成…', async () => {
      if (!csvs.length) return;
      const buf = await runInWorker('csvToXlsx', [
        csvs.map((c) => ({ name: c.name, text: c.text, delimiter: c.delimiter })),
        { inferTypes: $<HTMLInputElement>('s-infer').checked },
      ]);
      const base = safeFileName(csvs[0].name.replace(/\.(csv|tsv|txt)$/i, ''));
      const name = csvs.length === 1 ? `${base}.xlsx` : `${base}_等${csvs.length}个表.xlsx`;
      saveBlob(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name);
      toast(`已生成 ${name}`);
    }),
  );
}
