export type AdminNavIconKey =
  | "overview"
  | "users"
  | "promoCodes"
  | "subscriptionEvents"
  | "foodSubmissions"
  | "foodReferences"
  | "aiConfig";

export type AdminNavItem = {
  href: string;
  title: string;
  description: string;
  icon: AdminNavIconKey;
  keywords: string[];
  badgeKey?: "pendingFoodSubmissions";
  /** 当前阶段是否已开放页面路由（未开放项在侧栏与 ⌘K 中标记待接入，避免无效跳转） */
  available: boolean;
  stageHint?: string;
};

export type AdminNavGroup = {
  label: string;
  items: AdminNavItem[];
};

export const ADMIN_NAV_GROUPS: AdminNavGroup[] = [
  {
    label: "运营总览",
    items: [
      {
        href: "/admin",
        title: "数据总览",
        description: "有效注册规模、近 7/30/90 日新增与记餐活跃趋势",
        icon: "overview",
        keywords: ["overview", "dashboard", "总览", "盘子", "趋势", "活跃", "kpi"],
        available: true,
      },
      {
        href: "/admin/users",
        title: "用户与会员",
        description: "检索用户运营档案、AI 配额与人工开通/撤销 Pro",
        icon: "users",
        keywords: ["users", "pro", "用户", "会员", "手机号", "邮箱", "配额"],
        available: false,
        stageHint: "阶段 2",
      },
    ],
  },
  {
    label: "商业化与审计",
    items: [
      {
        href: "/admin/promo-codes",
        title: "Pro 兑换码",
        description: "批量随机发码、自定义活动码、核销进度与作废",
        icon: "promoCodes",
        keywords: ["promo", "code", "兑换码", "激活码", "发码", "核销"],
        available: false,
        stageHint: "阶段 2",
      },
      {
        href: "/admin/subscription-events",
        title: "订阅与授权流水",
        description: "App Store、兑换码与人工授权幂等审计账本",
        icon: "subscriptionEvents",
        keywords: ["subscription", "events", "audit", "订阅", "流水", "审计", "账本"],
        available: false,
        stageHint: "阶段 2",
      },
    ],
  },
  {
    label: "食物库与 AI",
    items: [
      {
        href: "/admin/food-submissions",
        title: "众包食物审核",
        description: "审核用户上报包装食品并发布入库，驳回脏数据",
        icon: "foodSubmissions",
        keywords: ["submissions", "food", "众包", "审核", "包装食品", "待审"],
        badgeKey: "pendingFoodSubmissions",
        available: false,
        stageHint: "阶段 3",
      },
      {
        href: "/admin/food-references",
        title: "公共食物参考库",
        description: "维护官方成分表、精选食物条目与搜索排序加权",
        icon: "foodReferences",
        keywords: ["references", "cfcd", "curated", "参考库", "食物库", "成分表", "加权"],
        available: false,
        stageHint: "阶段 3",
      },
      {
        href: "/admin/ai-config",
        title: "云端 AI 配置",
        description: "热更新视觉/文本模型网关、加密密钥、分层配额与全局熔断",
        icon: "aiConfig",
        keywords: ["ai", "deepseek", "qwen", "vision", "模型", "密钥", "配额", "熔断"],
        available: false,
        stageHint: "阶段 3",
      },
    ],
  },
];

export const ALL_ADMIN_NAV_ITEMS: AdminNavItem[] = ADMIN_NAV_GROUPS.flatMap(
  (group) => group.items,
);

export function isAdminNavActive(pathname: string, href: string): boolean {
  if (href === "/admin") {
    return pathname === "/admin";
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function formatAdminAccountIdentifier(user: {
  email: string;
  phoneNumber: string | null;
}): string {
  if (user.phoneNumber) return user.phoneNumber;
  if (user.email.endsWith("@phone.bodytrace.invalid")) return "手机号注册账号";
  return user.email;
}
