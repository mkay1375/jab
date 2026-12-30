export function UpdateFlight() {
  return (
    <svg
      className="flight"
      viewBox="0 0 400 205"
      aria-hidden="true"
      fill="none"
    >
      <defs>
        <linearGradient id="high" x1="0%" y1="80%" x2="95%" y2="10%">
          <stop stopColor="var(--ridge1)" stopOpacity=".4" />
          <stop offset="1" stopColor="var(--ridge1)" />
        </linearGradient>
        <linearGradient id="mid" x1="25%" y1="0%" x2="100%" y2="60%">
          <stop stopColor="var(--ridge2)" stopOpacity=".35" />
          <stop offset="1" stopColor="var(--ridge2)" />
        </linearGradient>
        <linearGradient id="low" x1="30%" y1="100%" x2="85%" y2="0%">
          <stop stopColor="var(--ridge3)" stopOpacity=".15" />
          <stop offset="1" stopColor="var(--ridge3)" />
        </linearGradient>
        <linearGradient id="upperWing" x1="45%" y1="100%" x2="70%" y2="0%">
          <stop stopColor="#7477f2" />
          <stop offset="1" stopColor="#aeafff" />
        </linearGradient>
        <linearGradient id="lowerWing" x1="25%" y1="84%" x2="84%" y2="2%">
          <stop stopColor="#4746c2" />
          <stop offset=".54" stopColor="#6866ea" />
          <stop offset="1" stopColor="#9696ff" />
        </linearGradient>
        <linearGradient id="fold" x1="20%" y1="80%" x2="97%" y2="0%">
          <stop stopColor="#363596" />
          <stop offset="1" stopColor="#7374e6" />
        </linearGradient>
        <linearGradient id="cloud" x1="20%" y1="0%" x2="35%" y2="100%">
          <stop stopColor="var(--cloud)" />
          <stop offset="1" stopColor="var(--cloud)" stopOpacity=".28" />
        </linearGradient>
        <radialGradient id="glow">
          <stop stopColor="var(--cloud)" stopOpacity=".95" />
          <stop offset="1" stopColor="var(--cloud)" stopOpacity="0" />
        </radialGradient>
        <path
          id="star"
          d="M0 -5Q.7 -.9 4.5 0Q.7 .9 0 5Q-.7 .9 -4.5 0Q-.7 -.9 0 -5Z"
        />
      </defs>
      <circle cx="265" cy="94" r="127" fill="url(#glow)" />
      <path
        d="M71 83c4-8 10-10 18-9a18 18 0 0 1 32-6c8-3 15 1 19 8 6-1 13 3 15 7Z"
        fill="url(#cloud)"
      />
      <path
        d="M317 115c5-9 12-14 23-12 6-11 13-16 24-15 10-18 25-26 44-26v56Z"
        fill="url(#cloud)"
      />
      <path
        d="M120 159c4-10 11-13 22-13a33 33 0 0 1 56-3c11-4 23 0 30 9 10-1 17 2 21 9Z"
        fill="url(#cloud)"
        opacity=".8"
      />
      <g fill="var(--spark)">
        <use href="#star" transform="translate(165 36) scale(.8)" />
        <use href="#star" transform="translate(329 87) scale(.85)" />
        <use href="#star" transform="translate(365 25) scale(.6)" />
        <use href="#star" transform="translate(90 117) scale(.65)" />
        <circle cx="186" cy="65" r="1.7" />
        <circle cx="219" cy="30" r="1.35" />
        <circle cx="345" cy="53" r="1.5" />
        <circle cx="307" cy="109" r="1.5" />
        <circle cx="141" cy="54" r="1.3" />
        <circle cx="234" cy="135" r="1.3" />
      </g>
      <g className="landscape">
        <path
          d="M14 207C85 200 102 172 166 171S249 124 308 137 373 114 408 119V207Z"
          fill="url(#high)"
        />
        <path
          d="M55 207C117 206 151 174 200 178S278 145 333 149 364 134 408 129V208Z"
          fill="url(#mid)"
        />
        <path
          d="M158 207C211 189 249 182 291 181S358 160 409 151V208Z"
          fill="url(#low)"
        />
      </g>
      <path
        className="contrail"
        d="M27 169C67 152 119 185 157 139C189 100 149 91 144 116C138 145 195 155 228 100"
        stroke="var(--path)"
        strokeWidth="1.65"
        strokeDasharray="5 6"
        strokeLinecap="round"
      />
      <g className="airplane">
        <path d="M193 75L321 33 233 90Z" fill="url(#upperWing)" />
        <path
          d="M193 75L321 33 232 85Z"
          fill="url(#upperWing)"
          stroke="#fff"
          strokeWidth=".7"
          strokeLinejoin="round"
        />
        <path d="M232 85L321 33 247 113Z" fill="url(#fold)" />
        <path d="M247 113L248 92 321 33Z" fill="#b3bbff" />
        <path d="M247 113L269 99 248 92Z" fill="#7071d8" />
        <path d="M248 92L321 33 288 112Z" fill="url(#lowerWing)" />
        <path d="M248 92L321 33" stroke="#e1e3ff" strokeWidth="1" />
      </g>
    </svg>
  );
}
