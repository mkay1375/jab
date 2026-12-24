// Measure at the two endpoints only. Flex/grid interpolation otherwise lays out
// every card on every frame, and cannot interpolate the column's minimum width.
export function measureLayout(elements: Iterable<HTMLElement>) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const before = Array.from(elements, (element) => ({
    element,
    rect: element.getBoundingClientRect(),
  }));
  return () => {
    for (const { element } of before) {
      element
        .getAnimations?.()
        .filter((a) => a.id === 'board-layout')
        .forEach((a) => a.cancel());
    }
    const after = before.map(({ element }) => element.getBoundingClientRect());
    let last: Animation | undefined;
    before.forEach(({ element, rect }, index) => {
      const end = after[index];
      if (!rect.width || !end.width || !element.animate) return;
      const dx = rect.left - end.left;
      if (!dx && rect.width === end.width) return;
      // Reveal narrow rails without stretching their labels across the board.
      const ratio = rect.width / end.width;
      const start =
        ratio > 2 || ratio < 0.5
          ? {
              transform: `translateX(${dx}px)`,
              opacity: 0.25,
              clipPath: `inset(0 ${Math.max(0, 1 - ratio) * 100}% 0 0)`,
            }
          : { transform: `translateX(${dx}px) scaleX(${ratio})` };
      last = element.animate(
        [
          { transformOrigin: 'left top', ...start },
          {
            transformOrigin: 'left top',
            transform: 'none',
            opacity: 1,
            clipPath: 'inset(0)',
          },
        ],
        {
          id: 'board-layout',
          duration: 240,
          easing: 'cubic-bezier(.22,1,.36,1)',
        },
      );
    });
    const board =
      before[0]?.element.closest('.board') ??
      before[0]?.element.parentElement?.querySelector('.board');
    if (last && board)
      last.onfinish = () => board.dispatchEvent(new Event('board-layout-end'));
  };
}
