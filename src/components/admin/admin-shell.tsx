"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import {
  ArrowUpRight,
  ClipboardCheck,
  Database,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  Menu,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  ReceiptText,
  Search,
  Sparkles,
  Sun,
  Ticket,
  Users,
  X,
} from "lucide-react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { Brand } from "@/components/app/brand";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { AdminAuthUser } from "@/lib/admin-auth";
import { authClient } from "@/lib/auth-client";
import { clearDeepSeekConfig } from "@/lib/deepseek-client";
import { withRequestTimeout } from "@/lib/request-timeout";
import { cn } from "@/lib/utils";
import {
  ADMIN_NAV_GROUPS,
  ALL_ADMIN_NAV_ITEMS,
  formatAdminAccountIdentifier,
  isAdminNavActive,
  type AdminNavIconKey,
  type AdminNavItem,
} from "./admin-nav";

const NAV_ICONS: Record<AdminNavIconKey, typeof LayoutDashboard> = {
  overview: LayoutDashboard,
  users: Users,
  promoCodes: Ticket,
  subscriptionEvents: ReceiptText,
  foodSubmissions: ClipboardCheck,
  foodReferences: Database,
  aiConfig: Sparkles,
};

export type AdminShellBadges = {
  pendingFoodSubmissions: number;
};

function NavItemRow({
  item,
  active,
  collapsed,
  badges,
  onNavigate,
}: {
  item: AdminNavItem;
  active: boolean;
  collapsed: boolean;
  badges: AdminShellBadges;
  onNavigate?: () => void;
}) {
  const Icon = NAV_ICONS[item.icon];
  const badgeCount = item.badgeKey ? badges[item.badgeKey] : 0;

  const content = (
    <>
      <Icon
        className={cn(
          "size-4 shrink-0 transition-colors",
          active ? "text-sidebar-primary-foreground" : "text-muted-foreground group-hover/nav:text-sidebar-foreground",
        )}
        aria-hidden
      />
      {!collapsed && (
        <>
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
          {badgeCount > 0 && (
            <span
              className={cn(
                "inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums",
                active
                  ? "bg-white/20 text-sidebar-primary-foreground"
                  : "bg-primary/12 text-primary",
              )}
            >
              {badgeCount > 99 ? "99+" : badgeCount}
            </span>
          )}
          {!item.available && item.stageHint && (
            <span className="rounded-md border border-border/80 bg-muted/60 px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
              {item.stageHint}
            </span>
          )}
        </>
      )}
      {collapsed && badgeCount > 0 && (
        <span
          aria-hidden
          className="absolute top-1.5 right-1.5 size-2 rounded-full bg-destructive ring-2 ring-sidebar"
        />
      )}
    </>
  );

  if (!item.available) {
    return (
      <div
        aria-disabled="true"
        title={`${item.title}（${item.stageHint ?? "待接入"}）`}
        className={cn(
          "relative flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-muted-foreground/65 select-none",
          collapsed && "justify-center px-0",
        )}
      >
        {content}
      </div>
    );
  }

  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      title={collapsed ? item.title : undefined}
      className={cn(
        "group/nav relative flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
        collapsed && "justify-center px-0",
        active
          ? "bg-sidebar-primary text-sidebar-primary-foreground shadow-xs"
          : "text-sidebar-foreground/85 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
      )}
    >
      {content}
    </Link>
  );
}

const emptySubscribe = () => () => {};

function ThemeToggleButton() {
  const { theme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );

  const current = mounted ? (theme ?? "system") : "system";
  const nextTheme =
    current === "light" ? "dark" : current === "dark" ? "system" : "light";
  const label =
    current === "light"
      ? "浅色主题（点击切换深色）"
      : current === "dark"
        ? "深色主题（点击切换跟随系统）"
        : "跟随系统主题（点击切换浅色）";

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      onClick={() => setTheme(nextTheme)}
    >
      {current === "light" ? (
        <Sun className="size-4" aria-hidden />
      ) : current === "dark" ? (
        <Moon className="size-4" aria-hidden />
      ) : (
        <Monitor className="size-4" aria-hidden />
      )}
    </Button>
  );
}

export function AdminShell({
  user,
  badges,
  children,
}: {
  user: AdminAuthUser;
  badges: AdminShellBadges;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [signingOut, setSigningOut] = useState(false);
  const signOutLock = useRef(false);
  const commandOptionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const activeNav = useMemo(
    () =>
      ALL_ADMIN_NAV_ITEMS.find((item) => isAdminNavActive(pathname, item.href)) ??
      ALL_ADMIN_NAV_ITEMS[0],
    [pathname],
  );

  const filteredItems = useMemo(() => {
    const q = commandQuery.trim().toLowerCase();
    if (!q) return ALL_ADMIN_NAV_ITEMS;
    return ALL_ADMIN_NAV_ITEMS.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.href.toLowerCase().includes(q) ||
        item.keywords.some((kw) => kw.toLowerCase().includes(q)),
    );
  }, [commandQuery]);

  const safeSelectedIndex =
    filteredItems.length === 0
      ? 0
      : Math.min(selectedIndex, filteredItems.length - 1);

  function handleCommandOpenChange(nextOpen: boolean) {
    setCommandOpen(nextOpen);
    setSelectedIndex(0);
    if (!nextOpen) {
      setCommandQuery("");
    }
  }

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    function handleBreakpointChange(event: MediaQueryListEvent) {
      if (event.matches) {
        setMobileOpen(false);
      }
    }
    media.addEventListener("change", handleBreakpointChange);
    return () => media.removeEventListener("change", handleBreakpointChange);
  }, []);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.isComposing) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((prev) => {
          const next = !prev;
          setSelectedIndex(0);
          if (!next) setCommandQuery("");
          return next;
        });
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  async function handleSignOut() {
    if (signOutLock.current) return;
    signOutLock.current = true;
    setSigningOut(true);
    try {
      const result = await withRequestTimeout((signal) =>
        authClient.signOut({ fetchOptions: { signal } }),
      );
      if (result?.error) {
        toast.error("退出登录失败，请稍后重试。");
        return;
      }
      clearDeepSeekConfig();
      router.push("/login");
      router.refresh();
    } catch {
      toast.error("退出登录失败，请检查网络后重试。");
    } finally {
      signOutLock.current = false;
      setSigningOut(false);
    }
  }

  function handleSelectCommandItem(item: AdminNavItem) {
    if (!item.available) {
      toast.info(`「${item.title}」将在${item.stageHint ?? "后续阶段"}接入。`);
      return;
    }
    setCommandOpen(false);
    setCommandQuery("");
    router.push(item.href);
  }

  const accountSubtitle = formatAdminAccountIdentifier(user);

  const renderSidebarBody = (isMobile: boolean) => {
    const isCollapsed = !isMobile && collapsed;
    return (
      <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
        {/* 顶部品牌栏 */}
        <div
          className={cn(
            "flex h-16 shrink-0 items-center border-b border-sidebar-border px-4",
            isCollapsed ? "justify-center px-2" : "justify-between gap-2",
          )}
        >
          {isCollapsed ? (
            <Link
              href="/admin"
              aria-label="BodyTrace 运营台首页"
              className="flex size-10 items-center justify-center rounded-2xl bg-primary text-primary-foreground"
            >
              <span className="text-sm font-bold">BT</span>
            </Link>
          ) : (
            <div className="flex min-w-0 items-center gap-2.5">
              <Link href="/admin" onClick={() => isMobile && setMobileOpen(false)}>
                <Brand className="gap-2.5 [&_span:last-child]:text-lg" />
              </Link>
              <Badge variant="secondary" className="px-2 text-[11px]">
                运营台
              </Badge>
            </div>
          )}
          {isMobile && (
            <DialogPrimitive.Close
              render={
                <Button variant="ghost" size="icon-sm" aria-label="关闭导航菜单" />
              }
            >
              <X className="size-4" aria-hidden />
            </DialogPrimitive.Close>
          )}
        </div>

        {/* 导航分组列表 */}
        <nav
          aria-label="后台管理主导航"
          className="flex-1 space-y-5 overflow-y-auto px-3 py-4"
        >
          {ADMIN_NAV_GROUPS.map((group) => (
            <div key={group.label} className="space-y-1">
              {!isCollapsed && (
                <p className="px-3 pb-1 text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
                  {group.label}
                </p>
              )}
              <div className="space-y-1">
                {group.items.map((item) => (
                  <NavItemRow
                    key={item.href}
                    item={item}
                    active={isAdminNavActive(pathname, item.href)}
                    collapsed={isCollapsed}
                    badges={badges}
                    onNavigate={isMobile ? () => setMobileOpen(false) : undefined}
                  />
                ))}
              </div>
            </div>
          ))}
        </nav>

        {/* 底部返回主站与当前管理员账号 */}
        <div className="shrink-0 space-y-2 border-t border-sidebar-border p-3">
          <Link
            href="/"
            title={isCollapsed ? "返回个人手账主站" : undefined}
            className={cn(
              "flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
              isCollapsed && "justify-center px-0",
            )}
          >
            <ArrowUpRight className="size-4 shrink-0" aria-hidden />
            {!isCollapsed && <span>返回个人手账主站</span>}
          </Link>

          <div
            className={cn(
              "flex items-center gap-2.5 rounded-xl border border-sidebar-border/80 bg-muted/35 p-2.5",
              isCollapsed && "flex-col justify-center p-2",
            )}
          >
            <div
              aria-hidden
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary"
            >
              {(user.name?.trim()?.[0] ?? "A").toUpperCase()}
            </div>
            {!isCollapsed && (
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-sidebar-foreground">
                  {user.name || "管理员"}
                </p>
                <p className="truncate font-mono text-[11px] text-muted-foreground">
                  {accountSubtitle}
                </p>
              </div>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={signingOut}
              aria-label="退出管理员登录"
              title="退出登录"
              onClick={handleSignOut}
            >
              {signingOut ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden />
              ) : (
                <LogOut className="size-4 text-muted-foreground" aria-hidden />
              )}
            </Button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-h-svh flex-1 bg-background text-foreground">
      {/* 桌面固定侧边栏 */}
      <aside
        className={cn(
          "sticky top-0 hidden h-svh shrink-0 border-r border-sidebar-border transition-[width] duration-200 ease-out lg:block",
          collapsed ? "w-[4.5rem]" : "w-64",
        )}
      >
        {renderSidebarBody(false)}
      </aside>

      {/* 移动端侧滑导航抽屉（复用 Base UI Dialog 保障焦点管理与键盘 Esc） */}
      <DialogPrimitive.Root open={mobileOpen} onOpenChange={setMobileOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/30 backdrop-blur-xs lg:hidden" />
          <DialogPrimitive.Popup
            aria-label="后台导航菜单"
            className="fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] border-r border-sidebar-border bg-sidebar shadow-2xl outline-none lg:hidden"
          >
            <DialogPrimitive.Title className="sr-only">
              后台导航菜单
            </DialogPrimitive.Title>
            {renderSidebarBody(true)}
          </DialogPrimitive.Popup>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      {/* 右侧主工作区 */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center justify-between gap-3 border-b bg-background/85 px-4 backdrop-blur-md sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-2.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="lg:hidden"
              aria-label="打开后台导航菜单"
              onClick={() => setMobileOpen(true)}
            >
              <Menu className="size-4" aria-hidden />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="hidden lg:inline-flex"
              aria-label={collapsed ? "展开侧边栏" : "收起侧边栏"}
              title={collapsed ? "展开侧边栏" : "收起侧边栏"}
              onClick={() => setCollapsed((prev) => !prev)}
            >
              {collapsed ? (
                <PanelLeftOpen className="size-4" aria-hidden />
              ) : (
                <PanelLeftClose className="size-4" aria-hidden />
              )}
            </Button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="hidden sm:inline">BodyTrace Admin</span>
                <span className="hidden sm:inline" aria-hidden>
                  /
                </span>
                <span className="truncate font-medium text-foreground">
                  {activeNav.title}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="打开快捷页面搜索（Ctrl+K 或 Command+K）"
              onClick={() => setCommandOpen(true)}
              className="h-8 gap-2 px-2.5 text-xs text-muted-foreground"
            >
              <Search className="size-3.5" aria-hidden />
              <span className="hidden sm:inline">快捷跳转…</span>
              <kbd className="hidden rounded border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline-block">
                ⌘K
              </kbd>
            </Button>
            <ThemeToggleButton />
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8">
          {children}
        </main>
      </div>

      {/* ⌘K 全局快捷跳转弹窗 */}
      <Dialog open={commandOpen} onOpenChange={handleCommandOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>快捷页面跳转</DialogTitle>
            <DialogDescription>
              输入模块名称、功能关键词或路径快速切换后台工作台。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                type="search"
                autoFocus
                role="combobox"
                aria-expanded={true}
                aria-autocomplete="list"
                aria-controls="admin-command-listbox"
                aria-activedescendant={
                  filteredItems.length > 0
                    ? `admin-command-option-${safeSelectedIndex}`
                    : undefined
                }
                aria-label="搜索后台页面"
                placeholder="例如：总览、用户、兑换码、审核、AI…"
                value={commandQuery}
                onChange={(e) => {
                  setCommandQuery(e.target.value);
                  setSelectedIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || filteredItems.length === 0) {
                    return;
                  }
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    const nextIndex =
                      (safeSelectedIndex + 1) % filteredItems.length;
                    setSelectedIndex(nextIndex);
                    commandOptionRefs.current[nextIndex]?.scrollIntoView({
                      block: "nearest",
                    });
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    const nextIndex =
                      (safeSelectedIndex - 1 + filteredItems.length) %
                      filteredItems.length;
                    setSelectedIndex(nextIndex);
                    commandOptionRefs.current[nextIndex]?.scrollIntoView({
                      block: "nearest",
                    });
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    const target = filteredItems[safeSelectedIndex];
                    if (target) handleSelectCommandItem(target);
                  }
                }}
                className="pl-9"
              />
            </div>

            <div
              id="admin-command-listbox"
              role="listbox"
              aria-label="匹配的后台模块"
              className="max-h-72 space-y-1 overflow-y-auto"
            >
              {filteredItems.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  未找到匹配的后台模块
                </p>
              ) : (
                filteredItems.map((item, idx) => {
                  const Icon = NAV_ICONS[item.icon];
                  const selected = idx === safeSelectedIndex;
                  const badgeCount = item.badgeKey ? badges[item.badgeKey] : 0;
                  return (
                    <button
                      key={item.href}
                      ref={(el) => {
                        commandOptionRefs.current[idx] = el;
                      }}
                      id={`admin-command-option-${idx}`}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-selected={selected}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => handleSelectCommandItem(item)}
                      className={cn(
                        "flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-colors outline-none",
                        selected ? "bg-accent text-accent-foreground" : "hover:bg-muted/60",
                        !item.available && "opacity-65",
                      )}
                    >
                      <Icon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium">{item.title}</span>
                          {badgeCount > 0 && (
                            <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                              {badgeCount} 待审
                            </Badge>
                          )}
                          {!item.available && item.stageHint && (
                            <span className="rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              {item.stageHint}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">
                          {item.description}
                        </p>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
