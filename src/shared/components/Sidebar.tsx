import PropTypes from "prop-types";
import { Link, useLocation } from "react-router";
import { cn } from "@/shared/utils/cn";
import { APP_CONFIG } from "@/shared/constants/config";
import { BrandMark } from "@/shared/components/BrandMark";
import NavIcon, { type NavIconName } from "@/shared/components/icons/NavIcon";

const navItems: Array<{ href: string; label: string; icon: NavIconName }> = [
  { href: "/dashboard/endpoint", label: "API Access", icon: "api" },
  { href: "/dashboard/providers", label: "Providers", icon: "providers" },
  { href: "/dashboard/quota-query", label: "Quota Query", icon: "quota" },
  { href: "/dashboard/usage", label: "Usage Analytics", icon: "usage" },
  { href: "/dashboard/combos", label: "Model Combos", icon: "combos" },
  { href: "/dashboard/speedtest", label: "Speedtest", icon: "speedtest" },
  { href: "/dashboard/token-optimizer", label: "Token Optimizer", icon: "optimizer" },
  { href: "/dashboard/live-log", label: "Live Log", icon: "livelog" },
];

export default function Sidebar({ onClose }: any) {
  const pathname = useLocation().pathname;

  const isActive = (href: string) => {
    if (href === "/dashboard/endpoint") {
      return pathname === "/dashboard" || pathname.startsWith("/dashboard/endpoint");
    }
    return pathname.startsWith(href);
  };

  const renderNavItem = (item: { href: string; label: string; icon: NavIconName }) => (
    <Link
      key={item.href}
      to={item.href}
      onClick={onClose}
      className={cn(
        "flex items-center gap-3 px-3 py-1 rounded-lg transition-all group",
        isActive(item.href)
          ? "bg-primary/10 text-primary"
          : "text-text-muted hover:bg-surface-2 hover:text-text-main"
      )}
    >
      <NavIcon
        name={item.icon}
        size={18}
        className={isActive(item.href) ? undefined : "group-hover:text-primary transition-colors"}
      />
      <span className="text-[13px] font-medium">{item.label}</span>
    </Link>
  );

  return (
    <>
      <aside className="flex w-56 flex-col border-r border-border-subtle bg-vibrancy backdrop-blur-xl transition-colors duration-300 min-h-full">
        {/* Logo */}
        <div className="px-5 pt-4 pb-3 flex flex-col gap-2">
          <Link to="/dashboard" className="flex items-center gap-3">
            {/* Decorative: the brand name is announced by the h1 right next to it */}
            <BrandMark size={46} className="shrink-0" title="" />
            <div className="flex flex-col">
              <h1 className="text-lg font-semibold tracking-tight text-text-main">
                {APP_CONFIG.name}
              </h1>
              <span className="text-xs text-text-muted">v{APP_CONFIG.version}</span>
            </div>
          </Link>
        </div>

        {/* Navigation */}
        <nav className="flex-1 px-3 py-2 space-y-0.5 overflow-y-auto custom-scrollbar">
          {navItems.map(renderNavItem)}
        </nav>

        {/* 设置入口（系统区底部）。
            为何在侧边栏底部而不是顶栏：顶栏是「当前页」的语境（标题、面包屑、页面级搜索），
            设置是全局的模态框、不是一条路由——放顶栏既抢占页面语境的注意力，又只是个裸图标。
            底部这块以分隔线与导航列表分开，正好表达「它不属于内容导航」，且能带上文字标签
            （可发现性：这个入口当初存在的唯一理由就是 Windows/Linux 用户找不到设置）。
            空间也更宽裕：品牌行实测只剩 80px 余量，这里可占满整个侧边栏宽度。
            为何只发 window 事件、不直接调壳层：`ShellSettingsHost` 挂在 root layout 上监听
            `orlaya:open-settings`，浏览器形态下同样生效（只有「软件更新」等壳层专有分段不呈现）。
            因此这里**不需要**判断 `window.orlayaShell` 是否存在——判了反而会让浏览器形态丢入口。
            侧边栏在桌面与移动抽屉复用同一组件，故这一处改动三平台与窄屏一并生效。 */}
        <div className="shrink-0 border-t border-border-subtle px-3 py-2">
          <button
            type="button"
            onClick={() => {
              // 窄屏抽屉形态下先收起抽屉：否则关掉模态框后用户面对的是一个仍开着的抽屉。
              // 模态框 z-50 且挂在 root layout（DOM 在抽屉之后），开抽屉时也能正常盖住它。
              if (onClose) onClose();
              window.dispatchEvent(new Event("orlaya:open-settings"));
            }}
            // title 会被 runtime i18n 翻译（它监听 title 属性变化）；可见文字标签走文本节点匹配
            title="Settings"
            className="w-full flex items-center gap-3 px-3 py-1 rounded-lg transition-all group text-text-muted hover:bg-surface-2 hover:text-text-main"
          >
            <NavIcon name="settings" size={18} className="group-hover:text-primary transition-colors" />
            <span className="text-[13px] font-medium">Settings</span>
          </button>
        </div>
      </aside>
    </>
  );
}

Sidebar.propTypes = {
  onClose: PropTypes.func,
};
