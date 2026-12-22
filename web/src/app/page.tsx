import Link from "next/link";
import { ArrowRight, AudioLines, Fingerprint, History, Library, Music, Wand2 } from "lucide-react";
import { SottoLogo } from "@/components/sotto-logo";

const FEATURES = [
  { href: "/tts", icon: AudioLines, title: "Text to Speech", body: "Script to lifelike speech with voice direction and inline vocal events.", tone: "from-[#0b5ad2] to-[#7fb0f5]" },
  { href: "/music", icon: Music, title: "Instrumental Music", body: "Generate an instrumental track and mix it under a spoken take.", tone: "from-[#a0456e] to-[#f0b3c8]" },
  { href: "/design", icon: Wand2, title: "Voice Design", body: "Describe a voice in words — age, tone, accent — and hear it instantly.", tone: "from-[#6b4fd8] to-[#c6b6ff]" },
  { href: "/clone", icon: Fingerprint, title: "Voice Cloning", body: "Turn a short, authorised sample into a reusable voice.", tone: "from-[#e2725b] to-[#f4c095]" },
  { href: "/library", icon: Library, title: "Voice Library", body: "Your designed and cloned voices, organised by category.", tone: "from-[#2f6f5e] to-[#9fd3b8]" },
  { href: "/history", icon: History, title: "History", body: "Every take you've generated, ready to replay or download.", tone: "from-[#1a1715] to-[#7d756c]" },
];

export default function Home() {
  return (
    <div className="paper-grain min-h-svh px-6 py-10 lg:px-12">
      <div className="mx-auto max-w-5xl">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <SottoLogo className="size-5" /> Sotto Voice Studio · running locally
        </div>
        <h1 className="mt-6 max-w-3xl font-display text-4xl font-semibold leading-[1.08] tracking-tight lg:text-6xl">
          Design, clone and direct voices, <span className="text-brand">on your own GPU.</span>
        </h1>
        <p className="mt-4 max-w-xl text-muted-foreground">
          Powered by Breeze TTS 2 — open-weight speech with voice design, cloning and natural-language direction. Nothing leaves your machine.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/tts" className="inline-flex h-11 items-center gap-2 rounded-full bg-foreground px-6 text-sm font-medium text-background transition hover:opacity-90">
            Start creating <ArrowRight className="size-4" />
          </Link>
          <Link href="/library" className="inline-flex h-11 items-center gap-2 rounded-full border bg-background px-6 text-sm font-medium transition hover:bg-muted">
            Explore Voice Library
          </Link>
        </div>

        <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map(({ href, icon: Icon, title, body, tone }) => (
            <Link key={href} href={href} className="group overflow-hidden rounded-3xl border bg-card transition hover:-translate-y-0.5 hover:shadow-lg">
              <div className={`relative h-28 bg-gradient-to-br ${tone}`}>
                <div className="absolute inset-0 opacity-30 [background:radial-gradient(circle_at_30%_20%,white,transparent_55%)]" />
                <Icon className="absolute bottom-4 left-5 size-7 text-white" />
              </div>
              <div className="p-5">
                <div className="flex items-center justify-between font-display font-semibold">
                  {title}
                  <ArrowRight className="size-4 -translate-x-1 opacity-0 transition group-hover:translate-x-0 group-hover:opacity-100" />
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{body}</p>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
