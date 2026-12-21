import { cn } from "@/lib/utils";

const PALETTES = [
  ["#0b5ad2", "#7fb0f5", "#f0ebe3"],
  ["#e2725b", "#f4c095", "#fdf0e3"],
  ["#2f6f5e", "#9fd3b8", "#eef6f0"],
  ["#6b4fd8", "#c6b6ff", "#f2eefe"],
  ["#b8336a", "#f2a7c3", "#fbeef3"],
  ["#c48a12", "#f6d77d", "#fdf6e0"],
  ["#1a1715", "#7d756c", "#f0ebe3"],
  ["#127a8a", "#8fd6df", "#e8f6f8"],
];

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Deterministic gradient "voice portrait" orb, seeded by id. */
export function VoiceAvatar({ seed, className, label }: { seed: string; className?: string; label?: string }) {
  const h = hash(seed);
  const [a, b, c] = PALETTES[h % PALETTES.length];
  const x = 20 + (h % 60);
  const y = 20 + ((h >> 8) % 60);
  const rot = (h >> 4) % 360;
  return (
    <div
      className={cn("relative shrink-0 overflow-hidden rounded-full", className)}
      style={{
        background: `radial-gradient(circle at ${x}% ${y}%, ${c} 0%, ${b} 38%, ${a} 100%)`,
      }}
    >
      <div
        className="absolute inset-0 opacity-60 mix-blend-soft-light"
        style={{ background: `conic-gradient(from ${rot}deg, transparent, ${c}, transparent 60%)` }}
      />
      {label && (
        <span className="absolute inset-0 flex items-center justify-center font-display text-sm font-semibold text-white/95 drop-shadow">
          {label}
        </span>
      )}
    </div>
  );
}
