import { UserError } from './converters/errors';
import { t, type MessageKey } from './i18n';

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let toastTimer: number | undefined;
export function toast(msg: string, error = false): void {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('error', error);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), error ? 6000 : 3000);
}

export function errMsg(e: unknown): string {
  if (e instanceof UserError) return t(e.key, e.params);
  console.error(e);
  return t('common.failed', { msg: e instanceof Error ? e.message : String(e) });
}

export function isPdf(f: File): boolean {
  return f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
}

/** 让一个区域既能点击选文件，也能拖放文件。 */
export function wireDrop(zone: HTMLElement, input: HTMLInputElement, onFiles: (files: File[]) => void): void {
  input.addEventListener('change', () => {
    onFiles([...(input.files ?? [])]);
    input.value = '';
  });
  zone.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    zone.classList.add('over');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    zone.classList.remove('over');
    onFiles([...e.dataTransfer.files]);
  });
}

export async function withBusy<T>(btn: HTMLButtonElement, label: string, fn: () => Promise<T>): Promise<T | undefined> {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try {
    return await fn();
  } catch (e) {
    toast(errMsg(e), true);
    return undefined;
  } finally {
    btn.textContent = old;
    btn.disabled = false;
  }
}

/** 在列表里把 id 对应的项移到 toIndex 之前（toIndex 是移动前的位置）。 */
export function moveById<T extends { id: number }>(list: T[], id: number, toIndex: number): T[] {
  const from = list.findIndex((i) => i.id === id);
  if (from < 0) return list;
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(toIndex > from ? toIndex - 1 : toIndex, 0, item);
  return next;
}

/**
 * 给一组卡片加上拖动排序。dragover 时按鼠标在卡片左半边还是右半边决定插到前面还是后面。
 * onMove(id, toIndex) 的 toIndex 是移动前列表里的插入位置。
 */
export function makeSortable(
  li: HTMLElement,
  id: number,
  index: number,
  list: HTMLElement,
  state: { dragId: number | null },
  onMove: (id: number, toIndex: number) => void,
): void {
  li.draggable = true;
  li.addEventListener('dragstart', (e) => {
    state.dragId = id;
    li.classList.add('dragging');
    e.dataTransfer?.setData('text/plain', String(id));
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  });
  li.addEventListener('dragend', () => {
    state.dragId = null;
    li.classList.remove('dragging');
    list.querySelectorAll('.drop-before,.drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
  });
  li.addEventListener('dragover', (e) => {
    if (state.dragId === null || state.dragId === id) return;
    e.preventDefault();
    const r = li.getBoundingClientRect();
    // 从右往左的语言里，卡片的“后面”在左边
    const rtl = getComputedStyle(li).direction === 'rtl';
    const after = rtl ? e.clientX < r.left + r.width / 2 : e.clientX > r.left + r.width / 2;
    li.classList.toggle('drop-after', after);
    li.classList.toggle('drop-before', !after);
  });
  li.addEventListener('dragleave', () => li.classList.remove('drop-before', 'drop-after'));
  li.addEventListener('drop', (e) => {
    if (state.dragId === null) return;
    e.preventDefault();
    e.stopPropagation();
    onMove(state.dragId, li.classList.contains('drop-after') ? index + 1 : index);
  });
}

export function iconButton(text: string, title: string, onClick: () => void, disabled = false, cls = ''): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.disabled = disabled;
  if (cls) b.className = cls;
  b.addEventListener('click', onClick);
  return b;
}

/** 卡片上的“前移/后移/移除”三个按钮。箭头在从右往左的语言里由 CSS 镜像。 */
export function moveButtons(onEarlier: () => void, onLater: () => void, onRemove: () => void, first: boolean, last: boolean, removeKey: MessageKey = 'common.remove'): HTMLButtonElement[] {
  return [
    iconButton('←', t('common.moveEarlier'), onEarlier, first, 'flip'),
    iconButton('→', t('common.moveLater'), onLater, last, 'flip'),
    iconButton('✕', t(removeKey), onRemove, false, 'remove'),
  ];
}
