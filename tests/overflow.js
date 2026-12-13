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
  const canvas = document.createElement('canvas').getContext('2d');
  for (const e of document.querySelectorAll('body *')) {
    if (!(e instanceof HTMLElement) || !e.getClientRects().length || !e.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
    const style = getComputedStyle(e);
    const dx = e.scrollWidth - e.clientWidth, dy = e.scrollHeight - e.clientHeight;
    // Pins intentionally carry labels outside the icon. Their clipping boundary is the map.
    const control = e.matches('button:not(.pick),header,.tools,.rail');
    if (dx > 2 && (control || ['clip','hidden'].includes(style.overflowX)) && !e.matches('.graph,input,select'))
      errors.push('horizontal +' + dx + ' ' + describe(e));
    if (dy > 2 && (control || ['clip','hidden'].includes(style.overflowY)) && !e.matches('.graph,input,select'))
      errors.push('vertical +' + dy + ' ' + describe(e));
    if (e.matches('select') && e.selectedOptions.length) {
      canvas.font = style.font;
      const available = e.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (canvas.measureText(e.selectedOptions[0].text).width > available + 3) errors.push('select clipping ' + describe(e));
    }
    if (e.matches('button,input,select,label,h2,h3,summary,output,th,td,small,span,b,strong') && !e.closest('.graph')) {
      const clip = e.closest('aside,#flows,#history > *,#review,#trials,#options,[popover]') || document.body;
      const r = e.getBoundingClientRect(), bounds = clip.getBoundingClientRect();
      if (r.left < bounds.left-2 || r.right > bounds.right+2) errors.push('text outside ' + describe(e));
    }
    if (e.matches('header > :not([popover]),header .row > button,.tools > *,#tabs button')) {
      const bar = e.closest('header,.tools,.rail');
      if (outside(e.getBoundingClientRect(), bar.getBoundingClientRect())) errors.push('wrapped ' + describe(e));
    }
    if (e.matches('.graph .pick, .graph small, .graph .fault') && !e.closest('[hidden]') && outside(e.getBoundingClientRect(), e.closest('.graph').getBoundingClientRect()))
      errors.push('map clipping ' + describe(e));
  }
  return errors;
}
