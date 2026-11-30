export function BrandLogo({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <defs>
        <linearGradient
          id="aw-logo-bg"
          x1="6"
          y1="4"
          x2="58"
          y2="60"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#2563EB" />
          <stop offset="100%" stopColor="#4F46E5" />
        </linearGradient>
        <linearGradient
          id="aw-logo-strand"
          x1="16"
          y1="16"
          x2="48"
          y2="48"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#DBEAFE" />
        </linearGradient>
      </defs>
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="15"
        fill="url(#aw-logo-bg)"
      />
      <rect
        x="3"
        y="3"
        width="58"
        height="58"
        rx="14"
        stroke="#FFFFFF"
        strokeOpacity="0.18"
        strokeWidth="2"
      />
      <path
        d="M19 19 C32 19, 32 45, 45 45 M19 45 C32 45, 32 19, 45 19"
        stroke="url(#aw-logo-strand)"
        strokeWidth="4.5"
        strokeLinecap="round"
      />
      <path
        d="M19 19 C19 32, 45 32, 45 45"
        stroke="#93C5FD"
        strokeOpacity="0.55"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <circle cx="19" cy="19" r="4.5" fill="#FFFFFF" />
      <circle cx="45" cy="19" r="4.5" fill="#FFFFFF" />
      <circle cx="19" cy="45" r="4.5" fill="#FFFFFF" />
      <circle cx="45" cy="45" r="4.5" fill="#FFFFFF" />
      <circle
        cx="32"
        cy="32"
        r="5"
        fill="#38BDF8"
        stroke="#FFFFFF"
        strokeWidth="2.5"
      />
    </svg>
  )
}
