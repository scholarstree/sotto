"use client";
import Link from "next/link";
import { ArrowRight, Check, Copy, GitCompareArrows } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/page-header";
import { useEngineStatus } from "@/hooks/use-engine-status";
import { api } from "@/lib/client";
import { cn } from "@/lib/utils";
import type { EngineInfo, McpStatus } from "@/lib/types";

const DOT = { ok: "bg-success", loading: "bg-amber-500 animate-pulse", offline: "bg-destructive" };
const STATE = { ok: "Running", loading: "Loading", offline: "Not running" };

function Section({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border bg-card p-5">
      <h2 className="font-display text-base font-semibold">{title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Could not copy. Select the text and copy it by hand.");
    }
  };
  return (
    <div className="flex items-center gap-2 rounded-lg border bg-background px-3 py-2">
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-xs">{text}</code>
      <button onClick={copy} aria-label="Copy" className="shrink-0 text-muted-foreground transition hover:text-foreground">
        {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
      </button>
    </div>
  );
}

function McpSection({ mcp }: { mcp?: McpStatus }) {
  const url = mcp?.url ?? "http://127.0.0.1:48765/mcp";
  const running = mcp?.status === "ok";
  const remote = mcp?.mode === "remote";
  return (
    <Section
      title="MCP server"
      description="Lets Claude and other MCP clients use this studio through tools: design and save voices, render scripts with music, check the result and export it."
    >
      <div className="flex items-center gap-3 rounded-xl border p-3.5">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-mono text-sm">{url}</span>
          <span className="block text-xs text-muted-foreground">
            {!running
              ? "Not running."
              : remote
                ? "Remote mode: GitHub sign-in, for allow-listed accounts."
                : "Local mode: no sign-in, reachable from this machine only."}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className={cn("size-2 rounded-full", running ? "bg-success" : "bg-destructive")} />
          {running ? "Running" : "Not running"}
        </span>
      </div>
      {!running && (
        <div className="mt-4 space-y-2">
          <p className="text-sm font-medium">Start it</p>
          <CopyLine text="./start-mcp.sh" />
        </div>
      )}
      <div className="mt-5 space-y-2">
        <p className="text-sm font-medium">Connect Claude Code</p>
        <p className="text-xs text-muted-foreground">Run this once in a terminal, then ask Claude to speak something or list the voices.</p>
        <CopyLine text={`claude mcp add --transport http sotto ${url}`} />
      </div>
      <div className="mt-5 space-y-2">
        <p className="text-sm font-medium">Connect claude.ai or the Claude desktop app</p>
        {remote ? (
          <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
            <li>In Claude, open Settings, then Connectors, and choose Add custom connector.</li>
            <li>Paste the address below and sign in with an allow-listed GitHub account.</li>
          </ol>
        ) : (
          <p className="text-xs text-muted-foreground">
            These connect from Anthropic&apos;s servers, so they cannot reach a server that only listens on this machine. Run the MCP server in remote mode behind a
            public HTTPS address (the README&apos;s &quot;Remote mode&quot; section), then add that address in Claude under Settings, Connectors, Add custom connector.
          </p>
        )}
        {remote && <CopyLine text={url} />}
      </div>
    </Section>
  );
}

export function SettingsView() {
  const status = useEngineStatus(3000);
  // Shown at once after a click, until the next status poll confirms it.
  const [picked, setPicked] = useState<string | null>(null);
  // The status lists the default first; show them in a fixed order so the list does not jump on a click.
  const current = picked ?? status?.engines[0]?.id;
  const engines: EngineInfo[] = [...(status?.engines ?? [])].sort((a, b) => a.label.localeCompare(b.label));
  const music = status?.music;

  async function choose(id: string) {
    if (id === current) return;
    setPicked(id);
    try {
      await api.setDefaultEngine(id);
    } catch (e) {
      setPicked(null);
      toast.error((e as Error).message);
    }
  }

  return (
    <div className="min-h-svh">
      <PageHeader title="Settings" description="Choose the models the studio uses and connect Claude over MCP. The speech model choice also applies to the MCP server." />
      <div className="mx-auto max-w-3xl space-y-6 px-6 py-6 lg:px-10">
        <Section
          title="Speech model"
          description="Used for Text to Speech, Voice Design and cloning. Smaller models need less GPU memory."
        >
          <div className="space-y-2" role="radiogroup" aria-label="Speech model">
            {engines.map((e) => {
              const selected = e.id === current;
              return (
                <button
                  key={e.id}
                  role="radio"
                  aria-checked={selected}
                  onClick={() => choose(e.id)}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-xl border p-3.5 text-left transition",
                    selected ? "border-brand/50 bg-brand-soft/40" : "hover:bg-muted/60",
                  )}
                >
                  <span className={cn("flex size-5 shrink-0 items-center justify-center rounded-full border", selected ? "border-brand bg-brand text-brand-foreground" : "border-border")}>
                    {selected && <Check className="size-3" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{e.label}</span>
                    {e.detail && <span className="block truncate text-xs text-muted-foreground">{e.detail}</span>}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <span className={cn("size-2 rounded-full", DOT[e.status])} />
                    {STATE[e.status]}
                  </span>
                </button>
              );
            })}
            {status && engines.length === 0 && <p className="text-sm text-muted-foreground">No engines are listed.</p>}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            Models come from <code className="font-mono">engines.json</code>; add an entry there to list another one. Start a model with{" "}
            <code className="font-mono">MODE=q4 ./start-engine.sh</code>.
          </p>
          {engines.length > 1 && (
            <Link href="/benchmark" className="mt-4 flex items-center gap-3 rounded-xl border p-3.5 text-sm transition hover:bg-muted/60">
              <GitCompareArrows className="size-4 shrink-0 text-brand" />
              <span className="flex-1">
                <span className="block font-medium">Compare models side by side</span>
                <span className="block text-xs text-muted-foreground">Render the same line on every running model and compare speed and sound.</span>
              </span>
              <ArrowRight className="size-4 text-muted-foreground" />
            </Link>
          )}
        </Section>

        <Section title="Music model" description="Used for Instrumental Music. The music engine picks the model itself from the GPU memory that is free.">
          {!music || music.status === "offline" ? (
            <p className="text-sm text-muted-foreground">
              The music engine is not running. Start it with <code className="font-mono text-foreground">./start-music.sh</code>.
            </p>
          ) : music.problem ? (
            <p className="text-sm">{music.problem}</p>
          ) : (
            <div className="flex items-center gap-3 rounded-xl border p-3.5">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">Stable Audio 3 {music.model}</span>
                <span className="block text-xs text-muted-foreground">
                  {music.device === "cpu" ? "Runs on the CPU, because too little GPU memory is free for the medium model." : "Runs on the GPU."}{" "}
                  {music.loaded ? "Loaded now." : "Loads on the first track and unloads when idle."}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                <span className="size-2 rounded-full bg-success" />
                Running
              </span>
            </div>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            To force a model, set <code className="font-mono">BB_MUSIC_MODEL</code> to <code className="font-mono">medium</code> or{" "}
            <code className="font-mono">small-music</code> when starting the music engine.
          </p>
        </Section>

        <McpSection mcp={status?.mcp} />
      </div>
    </div>
  );
}
