/**
 * 传输诊断（打开 ?diag 时加载）：列出本页每个文件的实际网络传输量和解压后大小，
 * 并下载几种类型的探测文件，看 GitHub Pages 对哪些类型做了 gzip。
 */
const fmt = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(2)} MB` : `${(n / 1024).toFixed(1)} KB`);

export async function runDiag(): Promise<void> {
  const box = document.createElement('details');
  box.open = true;
  box.className = 'diag';
  box.innerHTML = '<summary>传输诊断</summary><p class="muted small" id="diag-note"></p><div class="table-wrap"><table class="sheet-preview" id="diag-table"></table></div>';
  document.querySelector('main')!.append(box);
  const base = new URL(import.meta.env.BASE_URL, location.href);
  for (const ext of ['wasm', 'data', 'otf', 'json', 'js', 'gz']) {
    await fetch(new URL(`probe/probe.${ext}?t=${Date.now()}`, base), { cache: 'no-store' }).then((r) => r.arrayBuffer()).catch(() => {});
  }
  await new Promise((r) => setTimeout(r, 500));
  const rows = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter((e) => e.name.startsWith(base.origin))
    .map((e) => {
      const path = new URL(e.name).pathname.replace(base.pathname, '');
      const header = Math.max(0, e.transferSize - e.encodedBodySize);
      const compressed = e.encodedBodySize > 0 && e.encodedBodySize < e.decodedBodySize;
      return [path, fmt(e.decodedBodySize), e.transferSize ? fmt(e.encodedBodySize) : '缓存', compressed ? '是' : '否', fmt(header)];
    });
  const table = document.getElementById('diag-table')!;
  table.innerHTML = '';
  for (const r of [['文件', '解压后', '网络传输（正文）', '服务器已压缩', '响应头'], ...rows]) {
    const tr = document.createElement('tr');
    for (const c of r) {
      const td = document.createElement('td');
      td.textContent = c;
      tr.append(td);
    }
    table.append(tr);
  }
  document.getElementById('diag-note')!.textContent =
    `Service Worker ${navigator.serviceWorker?.controller ? '已接管（结果可能不准，可在无痕窗口里重新打开）' : '未接管'}，跨源隔离：${crossOriginIsolated ? '是' : '否'}`;
}
