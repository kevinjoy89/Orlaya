import { cn } from "@/shared/utils/cn";

type QuotaRingProps = {
  percent: number;
  size?: number;
  stroke?: number;
  tone?: "ok" | "warn" | "err";
  className?: string;
};

/**
 * Ring gauge showing the remaining quota percentage
 *
 * @param {QuotaRingProps} props component props
 * @return {JSX.Element} ring gauge
 */
export default function QuotaRing({
  percent,
  size = 84,
  stroke = 9,
  tone = "ok",
  className,
}: QuotaRingProps) {
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
  const offset = circumference * (1 - clamped / 100);

  const strokeClass =
    tone === "err"
      ? "stroke-danger"
      : tone === "warn"
        ? "stroke-warning"
        : "stroke-success";

  return (
    <div
      className={cn("relative shrink-0", className)}
      style={{ width: size, height: size }}
    >
      <svg
        viewBox="0 0 100 100"
        width={size}
        height={size}
        className="-rotate-90"
        aria-hidden="true"
      >
        <circle
          cx="50"
          cy="50"
          r={radius}
          fill="none"
          strokeWidth={stroke}
          className="stroke-surface-3"
        />
        <circle
          cx="50"
          cy="50"
          r={radius}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className={strokeClass}
        />
      </svg>
      <span
        className="absolute inset-0 grid place-items-center font-semibold tracking-tight text-text-main"
        style={{ fontSize: Math.round(size * 0.23) }}
      >
        {clamped}%
      </span>
    </div>
  );
}
