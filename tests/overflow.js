// Measured in viewport pixels, including CSS zoom. Lists may scroll inside their own rail.
() => {
  const errors = [];
  const describe = e => (e.id ? '#' + e.id : e.localName + '.' + e.className) +
    ' ' + (e.innerText || '').trim().slice(0, 38);
  const outside = (r, box) => r.left < box.left-2 || r.top < box.top-2 ||
    r.right > box.right+2 || r.bottom > box.bottom+2;
  const screen = {left:0, top:0, right:innerWidth, bottom:innerHeight};
  const root = document.documentElement;
  if (root.scrollWidth > innerWidth || root.scrollHeight > innerHeight || scrollX || scrollY) errors.push('page scroll');
  for (const e of document.querySelectorAll('body,header,main,.stage,.surface,.rail,.tools,#history,#review,#trials,dialog,:popover-open')) {
    const r = e.getBoundingClientRect();
    if (r.width && outside(r,screen)) errors.push('off screen ' + describe(e));
    if (r.width && e.matches('.surface') && r.height < 200 * Number(document.body.style.zoom)) errors.push('map pushed down');
  }
  for (const e of document.querySelectorAll('body *')) {
    if (!e.clientWidth || !(e instanceof HTMLElement) || e.matches('option,input,select')) continue;
    const style = getComputedStyle(e);
    const dx = e.scrollWidth - e.clientWidth, dy = e.scrollHeight - e.clientHeight;
    if (dx > 2 && !e.matches('.graph') && style.overflowX !== 'auto') errors.push('horizontal +' + dx + ' ' + describe(e));
    if (dy > 2 && (e.matches('button,header,.tools,.rail') || ['hidden','clip'].includes(style.overflowY)) && !e.matches('.graph'))
      errors.push('vertical +' + dy + ' ' + describe(e));
    if (e.matches('header > :not([popover]),header .row > button,.tools > *,#tabs button')) {
      const bar = e.closest('header,.tools,.rail');
      if (outside(e.getBoundingClientRect(), bar.getBoundingClientRect())) errors.push('wrapped ' + describe(e));
    }
    if (e.matches('.graph .pick, .graph small') && !e.closest('[hidden]') && outside(e.getBoundingClientRect(), e.closest('.graph').getBoundingClientRect()))
      errors.push('map clipping ' + describe(e));
  }
  return errors;
}
