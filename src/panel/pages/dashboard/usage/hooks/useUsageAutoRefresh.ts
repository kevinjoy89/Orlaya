import { useState, useEffect, useCallback, useRef } from "react";
import { notifyTrayUsageRefresh } from "@/shared/utils/tauri";

const STORAGE_KEY_ENABLED = "usage_auto_refresh_enabled";
const STORAGE_KEY_INTERVAL = "usage_auto_refresh_interval";
const DEFAULT_INTERVAL_SEC = 30;
const COOLDOWN_MS = 10000;

/**
 * Resolve the auto-refresh preference from its stored string.
 *
 * @param {string | null} stored raw localStorage value
 * @return {boolean} true when never configured or explicitly enabled
 */
export function resolveAutoRefreshEnabled(stored: string | null): boolean {
  return stored === null ? true : stored === "true";
}

/** 自动刷新 Hook 的可选配置 */
export interface UseUsageAutoRefreshOptions {
  /** 触发刷新时的外部异步回调 */
  onRefresh?: () => void | Promise<void>;
}

/** 自动刷新 Hook 对外暴露的状态与控制方法 */
export interface UseUsageAutoRefreshResult {
  /** 是否开启定时自动刷新 */
  enabled: boolean;
  /** 切换自动刷新开关状态 */
  setEnabled: (nextVal: boolean) => void;
  /** 轮询间隔秒数 */
  intervalSec: number;
  /** 变更轮询间隔秒数 */
  setIntervalSec: (sec: number) => void;
  /** 是否正在刷新 */
  isRefreshing: boolean;
  /** 刷新信号，每次刷新自增 */
  refreshKey: number;
  /** Timestamp of the latest refresh trigger; null before the first refresh */
  lastUpdatedAt: number | null;
  /** Mark an externally triggered refresh (for example a scope change) without refetching */
  markUpdatedAt: () => void;
  /** 触发一次强制刷新 */
  triggerRefresh: () => Promise<void>;
}

/**
 * “使用情况”页面自动刷新与前台唤醒刷新 Hook
 * 负责协调前台唤醒检测（防抖节流）、定时轮询及刷新状态管理
 *
 * @author wei
 * @since 2026-09-16
 * @param {Object} options 配置项
 * @param {Function} [options.onRefresh] 触发刷新时的外部异步回调
 * @return {Object} 自动刷新状态与控制方法
 */
export function useUsageAutoRefresh({
  onRefresh,
}: UseUsageAutoRefreshOptions = {}): UseUsageAutoRefreshResult {
  // Start disabled so SSR markup matches the client's first render; hydrate the stored preference after mount
  const [enabled, setEnabledState] = useState<boolean>(false);

  const [intervalSec, setIntervalSecState] = useState<number>(() => {
    if (typeof window === "undefined") return DEFAULT_INTERVAL_SEC;
    try {
      const stored = localStorage.getItem(STORAGE_KEY_INTERVAL);
      const parsed = parseInt(stored || "", 10);
      return !isNaN(parsed) && parsed > 0 ? parsed : DEFAULT_INTERVAL_SEC;
    } catch {
      return DEFAULT_INTERVAL_SEC;
    }
  });

  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [refreshKey, setRefreshKey] = useState<number>(0);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);

  // 记录最近一次成功刷新的时间戳，用于前台唤醒防抖冷却（初始置 0）
  const lastRefreshedAtRef = useRef<number>(0);
  // 避免高频并发调用
  const isRefreshingRef = useRef<boolean>(false);
  const onRefreshRef = useRef<UseUsageAutoRefreshOptions["onRefresh"]>(onRefresh);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  // Initialize the refresh timestamp and hydrate the auto-refresh preference after mount
  useEffect(() => {
    const now = Date.now();
    lastRefreshedAtRef.current = now;
    setLastUpdatedAt(now);
    try {
      setEnabledState(resolveAutoRefreshEnabled(localStorage.getItem(STORAGE_KEY_ENABLED)));
    } catch {
      setEnabledState(true);
    }
  }, []);

  /**
   * 切换自动刷新开关状态并持久化
   *
   * @param {boolean} nextVal 新的开启状态
   * @return {void}
   */
  const setEnabled = useCallback((nextVal: boolean): void => {
    setEnabledState(nextVal);
    try {
      localStorage.setItem(STORAGE_KEY_ENABLED, String(nextVal));
    } catch (e) {}
  }, []);

  /**
   * 变更定时刷新间隔秒数并持久化
   *
   * @param {number} sec 轮询间隔秒数
   * @return {void}
   */
  const setIntervalSec = useCallback((sec: number): void => {
    setIntervalSecState(sec);
    try {
      localStorage.setItem(STORAGE_KEY_INTERVAL, String(sec));
    } catch (e) {}
  }, []);

  /** Record an external refresh trigger so the displayed time tracks the current scope */
  const markUpdatedAt = useCallback((): void => {
    const now = Date.now();
    lastRefreshedAtRef.current = now;
    setLastUpdatedAt(now);
  }, []);

  /**
   * 触发刷新逻辑
   *
   * @param {Object} [triggerOpts] 触发配置
   * @param {boolean} [triggerOpts.force=false] 是否无视冷却时间强制刷新
   * @return {Promise<void>} 异步刷新完成 Promise
   */
  const triggerRefresh = useCallback(
    async ({ force = false }: { force?: boolean } = {}): Promise<void> => {
      const now = Date.now();
      // 非强制刷新时进行 10 秒冷却校验
      if (!force && lastRefreshedAtRef.current > 0 && now - lastRefreshedAtRef.current < COOLDOWN_MS) {
        return;
      }
      if (isRefreshingRef.current) {
        return;
      }

      isRefreshingRef.current = true;
      setIsRefreshing(true);
      lastRefreshedAtRef.current = now;
      setLastUpdatedAt(now);
      setRefreshKey((prev) => prev + 1);
      // Every page refresh pulls the tray once so both views converge quickly
      void notifyTrayUsageRefresh();

      try {
        if (typeof onRefreshRef.current === "function") {
          await onRefreshRef.current();
        }
      } catch (err) {
        // 忽略刷新回调异常，保证状态平稳复位
      } finally {
        isRefreshingRef.current = false;
        setIsRefreshing(false);
      }
    },
    [],
  );

  // 监听前台切回与窗口聚焦（前台唤醒自动刷新）
  useEffect(() => {
    let wakeupTimer: ReturnType<typeof setTimeout> | null = null;

    /**
     * 处理窗口前台唤醒与聚焦事件
     */
    const handleWakeup = (): void => {
      // 仅在页面处于可见状态时执行前台唤醒刷新
      if (document.visibilityState === "visible") {
        if (wakeupTimer) {
          clearTimeout(wakeupTimer);
        }
        // 短暂延迟 300ms 缓冲防抖，避开休眠唤醒瞬间网络套接字恢复期并天然合并 visibilitychange 与 focus
        wakeupTimer = setTimeout(() => {
          triggerRefresh({ force: false });
        }, 300);
      }
    };

    document.addEventListener("visibilitychange", handleWakeup);
    window.addEventListener("focus", handleWakeup);

    return () => {
      if (wakeupTimer) {
        clearTimeout(wakeupTimer);
      }
      document.removeEventListener("visibilitychange", handleWakeup);
      window.removeEventListener("focus", handleWakeup);
    };
  }, [triggerRefresh]);

  // 定时自动轮询逻辑
  useEffect(() => {
    if (!enabled) {
      return;
    }

    const timer = setInterval(() => {
      // 后台标签页挂起：页面隐藏时不执行轮询，节约系统资源
      if (document.visibilityState === "visible") {
        triggerRefresh({ force: true });
      }
    }, intervalSec * 1000);

    return () => clearInterval(timer);
  }, [enabled, intervalSec, triggerRefresh]);

  return {
    enabled,
    setEnabled,
    intervalSec,
    setIntervalSec,
    isRefreshing,
    refreshKey,
    lastUpdatedAt,
    markUpdatedAt,
    triggerRefresh: () => triggerRefresh({ force: true }),
  };
}
