// The textarea exposes character offsets but no caret rectangle. Lay out the
// complete prompt (including text after the caret) behind the native editor.
export function trackSkillPosition(
  field: HTMLTextAreaElement,
  mirror: HTMLElement,
  panel: HTMLElement,
) {
  const dialog = field.closest('dialog')!;
  const viewport = window.visualViewport;
  const range = document.createRange();
  const margin = 10;
  const gap = 11;
  let side: string | undefined;
  let previousX = 0;

  // A manual popover escapes the dialog's scroll clip without taking focus.
  // On older webviews the same element is a fixed child of the dialog.
  panel.showPopover?.();

  function place(animate: boolean) {
    mirror.scrollTop = field.scrollTop;
    mirror.scrollLeft = field.scrollLeft;
    const mark = mirror.querySelector('mark')!;
    range.selectNodeContents(mark.firstChild!);
    range.collapse(false);
    const caret =
      range.getBoundingClientRect?.() ?? mark.getBoundingClientRect();
    const box = field.getBoundingClientRect();
    const bounds = dialog.getBoundingClientRect();
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const right = left + (viewport?.width ?? innerWidth);
    const bottom = top + (viewport?.height ?? innerHeight);
    const y = caret.top + caret.height / 2;
    const visible =
      y >= Math.max(top, box.top, bounds.top) &&
      y <= Math.min(bottom, box.bottom, bounds.bottom);
    panel.hidden = !visible;
    if (!visible) {
      side = undefined;
      return;
    }

    // Reserve room for three rows and the keyboard hints even when filtering
    // down to one result. Loading and result count changes shouldn't flip sides.
    const below = bottom - caret.bottom - gap - margin;
    const above = caret.top - gap - top - margin;
    const flip = below < 206 && above > below;
    const next = flip ? 'above' : 'below';
    const space = flip ? above : below;
    const width = Math.min(334, right - left - 2 * margin);
    const x = Math.round(
      Math.max(
        left + margin,
        Math.min(caret.left - 25, right - margin - width),
      ),
    );
    const edge = Math.round(flip ? caret.top - gap : caret.bottom + gap);
    const tip = Math.max(17, Math.min(width - 17, caret.left - x));

    panel.dataset.glide = String(animate && side === next);
    panel.dataset.side = next;
    panel.style.setProperty(
      '--duration',
      Math.abs(x - previousX) > 85 ? '180ms' : '135ms',
    );
    panel.style.setProperty('--tip', Math.round(tip) + 'px');
    const compact = space < 102;
    panel.dataset.compact = String(compact);
    panel.style.setProperty(
      '--room',
      Math.floor(space - (compact ? 14 : 50)) + 'px',
    );
    panel.style.width = width + 'px';
    panel.style.transform = `translate3d(${x}px, ${edge}px, 0)`;
    side = next;
    previousX = x;
  }

  function resize() {
    const style = getComputedStyle(field);
    mirror.style.width = field.clientWidth + 'px';
    mirror.style.left = field.clientLeft + 'px';
    mirror.style.padding = style.padding;
    mirror.style.font = style.font;
    mirror.style.lineHeight = style.lineHeight;
    mirror.style.direction = style.direction;
    place(false);
  }
  const scroll = () => place(false);
  const observer =
    typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
  observer?.observe(field);
  observer?.observe(dialog);
  const controller = new AbortController();
  const { signal } = controller;
  field.addEventListener('scroll', scroll, { signal });
  dialog.addEventListener('scroll', scroll, { signal });
  window.addEventListener('resize', resize, { signal });
  viewport?.addEventListener('resize', resize, { signal });
  viewport?.addEventListener('scroll', scroll, { signal });
  resize();
  return {
    follow: () => place(true),
    dispose() {
      observer?.disconnect();
      controller.abort();
    },
  };
}
