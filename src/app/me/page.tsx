import { Suspense } from "react";
import { MeView } from "@/components/profile/MeView";

export default function MePage() {
  return (
    <Suspense fallback={null}>
      <MeView />
    </Suspense>
  );
}
