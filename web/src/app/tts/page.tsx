import { Suspense } from "react";
import { TtsStudio } from "./tts-studio";

export const metadata = { title: "Text to Speech · Sotto" };

export default function Page() {
  return (
    <Suspense>
      <TtsStudio />
    </Suspense>
  );
}
