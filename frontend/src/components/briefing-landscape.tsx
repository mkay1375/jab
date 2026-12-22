import { memo } from 'react';

// Fixed seed keeps the forest and lake still across board syncs.
export const BriefingLandscape = memo(function BriefingLandscape() {
  let seed = 27594;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const forest = (
    start: number,
    end: number,
    count: number,
    base: (x: number) => number,
    height: (x: number) => number,
    color: string,
  ) => (
    <g fill={color}>
      {Array.from({ length: count }, (_, i) => {
        const x = start + ((end - start) * (i + random())) / count;
        const h = height(x) * (0.34 + 0.68 * random());
        return (
          <use
            key={i}
            href="#fir"
            transform={`translate(${x} ${base(x) + 2}) scale(${h / 33} ${h / 38})`}
          />
        );
      })}
    </g>
  );
  const ripples = Array.from({ length: 115 }, (_, i) => (
    <path
      key={i}
      d={`M${220 + random() * 380} ${113 + random() * 46}h${2 + random() * 33}`}
      opacity={0.16 + random() * 0.45}
    />
  ));
  const light = Array.from({ length: 28 }, (_, i) => {
    const len = (45 - i * 0.85) * (0.2 + random());
    const x = 398 - len / 2 + (random() - 0.5) * (14 + i * 0.7);
    return (
      <path
        key={i}
        d={`M${x} ${111 + i * 1.72}h${len}`}
        opacity={0.38 + random() * 0.6}
      />
    );
  });
  const stars = Array.from({ length: 36 }, (_, i) => (
    <circle
      key={i}
      cx={90 + random() * 500}
      cy={random() * 64}
      r={0.24 + random() * 0.65}
    />
  ));
  return (
    <svg
      viewBox="0 0 600 160"
      aria-hidden="true"
      focusable="false"
      preserveAspectRatio="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id="sky" x2="0" y2="1">
          <stop stopColor="var(--sky)" />
          <stop offset=".48" stopColor="var(--skybottom)" />
          <stop offset=".73" stopColor="var(--edge)" />
        </linearGradient>
        <radialGradient id="sunlight">
          <stop stopColor="var(--sunlight)" />
          <stop offset=".35" stopColor="var(--sunlight)" stopOpacity=".75" />
          <stop offset="1" stopColor="var(--sunlight)" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="water" x2="0" y2="1">
          <stop stopColor="var(--lake)" />
          <stop offset="1" stopColor="var(--hills)" />
        </linearGradient>
        <linearGradient id="reflection">
          <stop stopColor="var(--lake)" stopOpacity="0" />
          <stop offset=".5" stopColor="var(--sunlight)" />
          <stop offset="1" stopColor="var(--lake)" stopOpacity="0" />
        </linearGradient>
        <path
          id="fir"
          d="M0-38 2-29 1-30 4-23 2-24 5-18 2-20 6-12 3-14 7-6 4-8 7.5-2 1-3 1 1-1 1-1-3-7.5-2-4-8-7-6-3-14-6-12-2-20-5-18-2-24-4-23-1-30-2-29Z"
        />
        <path
          id="bird"
          d="M-7 0Q-3-.2 0 3Q2-1 7-1"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
          stroke="var(--near)"
          strokeWidth="1.5"
        />
      </defs>
      <rect width="600" height="160" fill="url(#sky)" />
      <ellipse cx="400" cy="80" rx="222" ry="111" fill="url(#sunlight)" />
      <g fill="#fff" opacity="var(--stars)">
        {stars}
      </g>
      <g fill="var(--shine)" opacity=".55">
        <path d="M180 31q31-3 53-2l28 1 28 1h-86zM402 37l40-3 26-5 23 1 18 2 38 1-31 2-68 1zM244 56l41-4 28 1 36 2zM495 18l55-4 32 2z" />
      </g>
      <circle cx="398" cy="73" r="31" fill="var(--sun)" opacity=".21" />
      <circle cx="398" cy="73" r="25" fill="var(--sun)" />
      <g fill="var(--far)">
        <path d="M0 110V70L151 50 190 63 217 50 239 56 246 54 298 74 317 68 333 76 351 73 381 85 406 91 437 77 449 79 466 69 496 65 541 46 556 48 600 39V110Z" />
      </g>
      <path
        fill="var(--hills)"
        d="M0 112V49L112 35 159 60 196 68 218 65 268 85 301 88 336 87 392 99 423 94 476 78 532 52 562 58 600 33V112Z"
      />
      <path
        fill="var(--ridge)"
        d="M600 39L572 51 547 69 509 73 482 85 463 89 439 101 417 106 397 109H600ZM90 50l116 33 46 3 66 13 44 2 26 9H90Z"
      />
      <rect y="110" width="600" height="50" fill="url(#water)" />
      <rect
        x="227"
        y="110"
        width="350"
        height="50"
        fill="url(#reflection)"
        opacity=".79"
      />
      <g stroke="var(--shine)" strokeLinecap="round" strokeWidth=".7">
        {ripples}
      </g>
      <g stroke="var(--sun)" strokeWidth="1.5" strokeLinecap="round">
        {light}
      </g>
      <path
        fill="var(--ridge)"
        opacity=".38"
        d="M600 118H433l27 5 35 3 40 14 65 2ZM78 113H376l-44 8-61 8-59 13H78Z"
      />
      <path fill="var(--wood)" d="M422 117l62-10 48-15 68-18v45Z" />
      {forest(
        445,
        600,
        108,
        (x) => (x < 484 ? 117 - (x - 422) * 0.16 : 107 - (x - 484) * 0.294),
        (x) => 5 + (x - 445) * 0.13,
        'var(--wood)',
      )}
      <path
        fill="var(--wood)"
        d="M0 120V70L176 76 252 97 310 109 349 114 370 117Z"
      />
      {forest(
        90,
        344,
        150,
        (x) =>
          x < 176 ? 76 : x < 252 ? 76 + (x - 176) * 0.27 : 97 + (x - 252) * 0.2,
        (x) => 4 + (344 - x) * 0.14,
        'var(--wood)',
      )}
      <path
        fill="var(--near)"
        d="M469 139l12-5 14 1 23-10 29-8 20-11 33-10v64H479l20-4 26-3-15-6-12-3-17-1Z"
      />
      {forest(
        490,
        600,
        68,
        (x) => 137 - (x - 490) * 0.37,
        (x) => 8 + (x - 490) * 0.42,
        'var(--near)',
      )}
      <g fill="var(--near)">
        <use href="#fir" transform="translate(572 117) scale(1.65 2.2)" />
        <use href="#fir" transform="translate(550 119) scale(1.4 1.65)" />
        <use href="#fir" transform="translate(519 130) scale(.8 1.1)" />
        <use href="#fir" transform="translate(598 108) scale(1.83 2.6)" />
      </g>
      <path
        fill="var(--near)"
        d="M0 160V78L150 92 213 123 241 129 262 139 299 143 329 151 312 153 300 154 346 160Z"
      />
      {forest(
        90,
        297,
        100,
        (x) =>
          x < 150
            ? 93
            : x < 213
              ? 92 + (x - 150) * 0.48
              : 122 + (x - 213) * 0.26,
        (x) => 6 + (300 - x) * 0.2,
        'var(--near)',
      )}
      <g fill="var(--near)">
        <use href="#fir" transform="translate(202 130) scale(1.7 2)" />
        <use href="#fir" transform="translate(223 135) scale(1.25 1.38)" />
        <use href="#fir" transform="translate(268 144) scale(.79 1)" />
      </g>
      <g opacity=".87">
        <use href="#bird" transform="translate(332 36) rotate(8)" />
        <use href="#bird" transform="translate(351 27) scale(.7) rotate(-8)" />
        <use href="#bird" transform="translate(359 41) scale(.56) rotate(14)" />
      </g>
    </svg>
  );
});
