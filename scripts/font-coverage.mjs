/**
 * 读出字体的 cmap 表，得到它覆盖的基本多文种平面（BMP）字符，存成 8 KB 的位图。
 * 不依赖第三方库，只解析 OpenType/TrueType 的表目录和 cmap 的 4、12 号子表。
 */
export function bmpCoverage(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let base = 0;
  if (dv.getUint32(0) === 0x74746366) base = dv.getUint32(12); // TrueType 集合（.ttc）只看第一个字体
  const numTables = dv.getUint16(base + 4);
  let cmap = -1;
  for (let i = 0; i < numTables; i++) {
    const rec = base + 12 + i * 16;
    if (dv.getUint32(rec) === 0x636d6170) cmap = dv.getUint32(rec + 8);
  }
  if (cmap < 0) throw new Error('字体里没有 cmap 表');
  const bits = new Uint8Array(8192);
  const set = (c) => { if (c >= 0 && c < 0x10000) bits[c >> 3] |= 1 << (c & 7); };
  const n = dv.getUint16(cmap + 2);
  let best = null;
  for (let i = 0; i < n; i++) {
    const pid = dv.getUint16(cmap + 4 + i * 8), eid = dv.getUint16(cmap + 6 + i * 8);
    const off = cmap + dv.getUint32(cmap + 8 + i * 8);
    const fmt = dv.getUint16(off);
    const unicode = pid === 0 || (pid === 3 && (eid === 1 || eid === 10));
    if (!unicode || (fmt !== 4 && fmt !== 12)) continue;
    if (!best || fmt === 12) best = { off, fmt };
  }
  if (!best) throw new Error('字体里没有 Unicode cmap');
  const { off, fmt } = best;
  if (fmt === 12) {
    const groups = dv.getUint32(off + 12);
    for (let g = 0; g < groups; g++) {
      const p = off + 16 + g * 12;
      const s = dv.getUint32(p), e = Math.min(dv.getUint32(p + 4), 0xffff);
      for (let c = s; c <= e; c++) set(c);
    }
  } else {
    const segX2 = dv.getUint16(off + 6);
    const ends = off + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
    for (let i = 0; i < segX2 / 2; i++) {
      const end = dv.getUint16(ends + i * 2), start = dv.getUint16(starts + i * 2);
      const delta = dv.getInt16(deltas + i * 2), ro = dv.getUint16(ranges + i * 2);
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let glyph;
        if (ro === 0) glyph = (c + delta) & 0xffff;
        else {
          const gi = dv.getUint16(ranges + i * 2 + ro + (c - start) * 2);
          glyph = gi === 0 ? 0 : (gi + delta) & 0xffff;
        }
        if (glyph !== 0) set(c);
      }
    }
  }
  return bits;
}

export function orBits(a, b) {
  for (let i = 0; i < a.length; i++) a[i] |= b[i];
  return a;
}

export function countBits(bits) {
  let n = 0;
  for (let x of bits) for (; x; x &= x - 1) n++;
  return n;
}
