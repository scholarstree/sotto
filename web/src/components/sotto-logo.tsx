/** Sotto mark: a waveform settling from loud to soft ("sotto voce"). */
export function SottoLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <rect width="32" height="32" rx="9" fill="var(--brand)" />
      <g stroke="#fff" strokeWidth="2.6" strokeLinecap="round">
        <path d="M8 9v14" />
        <path d="M13.3 11.5v9" />
        <path d="M18.6 13.5v5" strokeOpacity=".85" />
        <path d="M23.9 15v2" strokeOpacity=".65" />
      </g>
    </svg>
  );
}
