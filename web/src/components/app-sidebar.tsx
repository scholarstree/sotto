"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AudioLines, Fingerprint, History, House, Library, Moon, Music, Settings, Sparkles, Sun, Wand2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useEngineStatus } from "@/hooks/use-engine-status";
import { SottoLogo } from "@/components/sotto-logo";

const GROUPS = [
  { title: null, items: [{ href: "/", label: "Home", icon: House }] },
  {
    title: "Create",
    items: [
      { href: "/tts", label: "Text to Speech", icon: AudioLines },
      { href: "/music", label: "Instrumental Music", icon: Music },
    ],
  },
  {
    title: "Voices",
    items: [
      { href: "/design", label: "Design", icon: Wand2 },
      { href: "/clone", label: "Clone", icon: Fingerprint },
      { href: "/library", label: "Library", icon: Library },
    ],
  },
  {
    title: "Studio",
    items: [
      { href: "/history", label: "History", icon: History },
      { href: "/settings", label: "Settings", icon: Settings },
    ],
  },
];
// The phone bar has no headings, so the voice pages keep their full names there.
const MOBILE_LABELS: Record<string, string> = { "/design": "Voice Design", "/clone": "Voice Cloning", "/library": "Voice Library" };
const NAV = GROUPS.flatMap((g) => g.items).map((i) => ({ ...i, label: MOBILE_LABELS[i.href] ?? i.label }));

function ThemeToggle() {
  const toggle = () => {
    const next = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("bb-theme", next ? "dark" : "light");
    } catch {}
  };
  return (
    <button
      onClick={toggle}
      className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-sidebar-accent hover:text-foreground"
      aria-label="Toggle theme"
    >
      <Sun className="hidden size-4 dark:block" />
      <Moon className="size-4 dark:hidden" />
    </button>
  );
}

function EngineBadge() {
  const s = useEngineStatus();
  const state = s?.status ?? "loading";
  const label = { ok: "Engine ready", loading: "Engine loading…", offline: "Engine offline" }[state];
  const dot = { ok: "bg-success", loading: "bg-amber-500 animate-pulse", offline: "bg-destructive" }[state];
  const engines = s?.engines ?? [];
  return (
    <div className="rounded-xl border border-sidebar-border bg-background/60 p-3 text-xs">
      {engines.length > 1 ? (
        <div className="space-y-1">
          {engines.map((e) => (
            <div key={e.id} className="flex items-center gap-2">
              <span className={cn("size-2 shrink-0 rounded-full", { ok: "bg-success", loading: "bg-amber-500 animate-pulse", offline: "bg-destructive" }[e.status])} />
              <span className="truncate font-medium text-foreground">{e.label}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex items-center gap-2 font-medium text-foreground">
          <span className={cn("size-2 rounded-full", dot)} />
          {label}
        </div>
      )}
      <div className="mt-1 text-muted-foreground">Breeze TTS 2 · local</div>
      {s?.gpu && (
        <div className="mt-2">
          <div className="flex justify-between text-[11px] text-muted-foreground">
            <span className="truncate">{s.gpu.name.replace("NVIDIA GeForce ", "")}</span>
            <span className="tabular-nums">
              {(s.gpu.usedMiB / 1024).toFixed(1)}/{(s.gpu.totalMiB / 1024).toFixed(0)} GB
            </span>
          </div>
          <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-brand" style={{ width: `${(s.gpu.usedMiB / s.gpu.totalMiB) * 100}%` }} />
          </div>
        </div>
      )}
    </div>
  );
}

export function AppSidebar() {
  const pathname = usePathname();
  return (
    <aside className="sticky top-0 hidden h-svh w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar px-3 py-4 md:flex">
      <div className="flex items-center justify-between px-2">
        <Link href="/" className="flex items-center gap-2">
          <SottoLogo className="size-7" />
          <span className="font-display text-[15px] font-semibold">Sotto</span>
        </Link>
        <ThemeToggle />
      </div>
      <div className="mt-1 px-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Voice Studio</div>

      <nav className="mt-6 flex flex-col gap-4 overflow-y-auto">
        {GROUPS.map((group) => (
          <div key={group.title ?? "home"} className="flex flex-col gap-0.5">
            {group.title && <div className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/70">{group.title}</div>}
            {group.items.map(({ href, label, icon: Icon }) => {
              const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
              return (
                <Link
                  key={href}
                  href={href}
                  className={cn(
                    "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition",
                    active
                      ? "bg-sidebar-accent font-medium text-foreground"
                      : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
                  )}
                >
                  <Icon className={cn("size-4", active && "text-brand")} />
                  {label}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="mt-auto space-y-3 pt-4">
        <div className="flex items-start gap-2 rounded-xl bg-brand-soft/60 p-3 text-xs text-foreground">
          <Sparkles className="mt-0.5 size-3.5 shrink-0 text-brand" />
          <span>Add vocal events inline: <code className="font-mono">(laugh)</code> <code className="font-mono">(sigh)</code></span>
        </div>
        <EngineBadge />
      </div>
    </aside>
  );
}

export function MobileNav() {
  const pathname = usePathname();
  return (
    <nav className="sticky top-0 z-20 flex gap-1 overflow-x-auto border-b bg-background/90 px-3 py-2 backdrop-blur md:hidden">
      {NAV.map(({ href, label, icon: Icon }) => {
        const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            className={cn(
              "flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs",
              active ? "bg-foreground text-background" : "text-muted-foreground",
            )}
          >
            <Icon className="size-3.5" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
