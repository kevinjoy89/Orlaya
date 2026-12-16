import { Suspense } from "react";
import { CardSkeleton } from "@/shared/components/Loading";
import ProviderLimits from "../usage/components/ProviderLimits";

export default function QuotaPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto w-full max-w-7xl p-6 lg:p-10">
          <CardSkeleton />
        </div>
      }
    >
      <ProviderLimits />
    </Suspense>
  );
}
