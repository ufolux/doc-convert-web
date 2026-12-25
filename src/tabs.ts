/** 标签页切换，并把当前工具同步到地址栏的 #hash，方便收藏和分享某个工具。 */
export function initTabs(onShow: (tool: string) => void): void {
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"][data-tool]')];

  function show(tool: string, updateHash: boolean): void {
    const target = tabs.find((t) => t.dataset.tool === tool) ?? tabs[0];
    for (const t of tabs) {
      const on = t === target;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute('aria-controls')!)!.hidden = !on;
    }
    onShow(target.dataset.tool!);
    // 用 pushState，浏览器的“后退”能回到上一个工具
    if (updateHash && location.hash !== `#${target.dataset.tool}`) {
      history.pushState(null, '', `#${target.dataset.tool}`);
    }
  }

  tabs.forEach((t, i) => {
    t.addEventListener('click', () => show(t.dataset.tool!, true));
    t.addEventListener('keydown', (e) => {
      // 从右往左的语言里，左箭头是“下一个”
      const fwd = document.documentElement.dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
      const back = fwd === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
      const d = e.key === fwd || e.key === 'ArrowDown' ? 1 : e.key === back || e.key === 'ArrowUp' ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      const next = tabs[(i + d + tabs.length) % tabs.length];
      next.focus();
      show(next.dataset.tool!, true);
    });
  });
  window.addEventListener('hashchange', () => show(location.hash.slice(1), false));
  window.addEventListener('popstate', () => show(location.hash.slice(1), false));
  show(location.hash.slice(1), false);
}
