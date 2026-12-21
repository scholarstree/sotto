import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/geist-mono";
import { AppSidebar, MobileNav } from "@/components/app-sidebar";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

export const metadata: Metadata = {
  title: "Sotto Voice Studio",
  description: "Local voice studio powered by Breeze TTS 2 — text to speech, voice design, voice cloning and a voice library.",
};

const themeScript = `try{var t=localStorage.getItem('bb-theme');if(t==='dark'||(!t&&matchMedia('(prefers-color-scheme: dark)').matches))document.documentElement.classList.add('dark')}catch(e){}`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning className="h-full antialiased">
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-full bg-background">
        <TooltipProvider delayDuration={200}>
          <div className="flex min-h-svh">
            <AppSidebar />
            <main className="min-w-0 flex-1">
              <MobileNav />
              {children}
            </main>
          </div>
          <Toaster position="bottom-right" richColors />
        </TooltipProvider>
      </body>
    </html>
  );
}
