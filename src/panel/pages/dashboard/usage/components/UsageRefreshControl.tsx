import { useState, useRef, useEffect } from "react";
import { cn } from "@/shared/utils/cn";
import { translate } from "@/i18n/runtime";

const INTERVAL_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 15, label: "15s" },
  { value: 30, label: "30s" },
  { value: 60, label: "60s" },
];

/** 刷新控制栏入参 */
interface UsageRefreshControlProps {
  /** 是否开启定时自动刷新 */
  enabled: boolean;
  /** 切换自动刷新开启状态 */
  onToggleEnabled: (nextEnabled: boolean) => void;
  /** 轮询间隔秒数 */
  intervalSec: number;
  /** 修改轮询间隔秒数 */
  onChangeIntervalSec: (nextIntervalSec: number) => void;
  /** 是否正在刷新 */
  isRefreshing: boolean;
  /** Timestamp of the latest refresh trigger */
  lastUpdatedAt: number | null;
  /** 手动刷新回调 */
  onManualRefresh: () => void;
  /** 容器自定义类名 */
  className?: string;
}

/**
 * Format the last refresh timestamp for the status label.
 *
 * @param {number | null} timestamp epoch milliseconds
 * @return {string} HH:mm:ss, or a placeholder before the first refresh
 */
export function formatUpdatedAt(timestamp: number | null): string {
  if (!timestamp) return "--:--:--";
  return new Date(timestamp).toLocaleTimeString("en-US", {
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/**
 * “使用情况”页面顶部刷新控制栏组件
 * 提供手动即时刷新按钮与定时轮询开关/间隔下拉控制
 *
 * @author wei
 * @since 2026-09-16
 * @param {Object} props 组件入参
 * @param {boolean} props.enabled 是否开启定时自动刷新
 * @param {Function} props.onToggleEnabled 切换自动刷新开启状态
 * @param {number} props.intervalSec 轮询间隔秒数
 * @param {Function} props.onChangeIntervalSec 修改轮询间隔秒数
 * @param {boolean} props.isRefreshing 是否正在刷新
 * @param {number | null} props.lastUpdatedAt 最近一次刷新触发时间戳
 * @param {Function} props.onManualRefresh 手动刷新回调
 * @param {string} [props.className] 容器自定义类名
 * @return {JSX.Element} 刷新控制栏
 */
export default function UsageRefreshControl({
  enabled,
  onToggleEnabled,
  intervalSec,
  onChangeIntervalSec,
  isRefreshing,
  lastUpdatedAt,
  onManualRefresh,
  className,
}: UsageRefreshControlProps) {
  const [dropdownOpen, setDropdownOpen] = useState<boolean>(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // 点击外部自动关闭下拉菜单
  useEffect(() => {
    /**
     * 处理外部点击关闭
     *
     * @param {MouseEvent} event 鼠标点击事件
     */
    const handleClickOutside = (event: MouseEvent): void => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setDropdownOpen(false);
      }
    };

    if (dropdownOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [dropdownOpen]);

  return (
    <div className={cn("uc-refresh", className)}>
      <span className="uc-updated">
        {translate("Updated at")} {formatUpdatedAt(lastUpdatedAt)}
      </span>
      {/* 手动即时刷新按钮 */}
      <button
        type="button"
        onClick={onManualRefresh}
        disabled={isRefreshing}
        title="Refresh data"
        className="uc-icon-btn disabled:opacity-50"
      >
        <span
          className={cn(
            "material-symbols-outlined text-[18px]",
            isRefreshing && "animate-spin text-brand-500"
          )}
        >
          refresh
        </span>
      </button>

      {/* 定时自动刷新与间隔选择容器 */}
      <div ref={dropdownRef} className="relative inline-flex items-center">
        <button
          type="button"
          onClick={() => setDropdownOpen((prev) => !prev)}
          className="uc-auto-pill"
        >
          <span className="material-symbols-outlined text-[15px]">
            {enabled ? "sync" : "sync_disabled"}
          </span>
          <span className="whitespace-nowrap">
            {enabled ? `Auto-refresh (${intervalSec}s)` : "Auto-refresh"}
          </span>
          <span className="material-symbols-outlined text-[14px]">
            expand_more
          </span>
        </button>

        {/* 间隔与开关下拉面板 */}
        {dropdownOpen && (
          <div className="uc-dropdown">
            {/* 开关项 */}
            <div
              onClick={() => onToggleEnabled(!enabled)}
              className="uc-dropdown-row"
            >
              <span className="text-xs font-medium">
                Auto-refresh
              </span>
              <div
                className={`uc-switch${enabled ? " is-on" : ""}`}
              >
                <span />
              </div>
            </div>

            <div className="h-px bg-border my-0.5" />

            {/* 间隔秒数选项 */}
            <div className="px-2.5 py-1 text-[10.5px] font-semibold uppercase" style={{ color: "var(--uc-subtle)" }}>
              Refresh interval
            </div>
            {INTERVAL_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  onChangeIntervalSec(opt.value);
                  if (!enabled) {
                    onToggleEnabled(true);
                  }
                  setDropdownOpen(false);
                }}
                className="uc-dropdown-row"
              >
                <span>{opt.label}</span>
                {intervalSec === opt.value && enabled && (
                  <span className="material-symbols-outlined text-[14px]">
                    check
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}