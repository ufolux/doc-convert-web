export function toBlob(bytes: Uint8Array, type = 'application/pdf'): Blob {
  return new Blob([bytes as Uint8Array<ArrayBuffer>], { type });
}

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** JSZip 只在需要打包时才加载。 */
export async function zipFiles(files: { name: string; bytes: Uint8Array }[]): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  for (const f of files) zip.file(f.name, f.bytes);
  return zip.generateAsync({ type: 'blob', compression: 'STORE' });
}

/** 去掉扩展名，替换文件名里不安全的字符。 */
export function baseName(name: string): string {
  return name.replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]+/g, '_') || 'document';
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
