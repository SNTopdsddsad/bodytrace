import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { require as requireTs } from "tsx/cjs/api";

// 为包含惰性 MySQL 连接池的服务模块提供单元测试占位串（所有测试用例离线运行，不发起真实 TCP 连接）
process.env.DATABASE_URL ??= "mysql://unit_test:unit_test@127.0.0.1:3306/bodytrace_unit_test";

const {
  adminJsonResponse,
  parseAdminUserIds,
  requireAdminAccess,
  requireAdminPageSession,
  safeSecretEquals,
} = requireTs("../src/lib/admin-auth.ts", import.meta.url);

const {
  AdminServiceError,
  adminCreatePromoCodesSchema,
  adminListPromoCodesQuerySchema,
  adminListSubscriptionEventsQuerySchema,
  adminListUsersQuerySchema,
  adminOverviewQuerySchema,
  adminPatchPromoCodeSchema,
  adminUpdateUserEntitlementSchema,
  buildAdminOverviewDailySeries,
  computePromoCodeState,
  formatDateInAppTz,
  generateRandomPromoCode,
  isMysqlDuplicateKeyError,
  isMysqlSchemaNotMigratedError,
  resolveAccountStatus,
  resolveAdminGrantPeriodEnd,
} = requireTs("../src/services/admin.ts", import.meta.url);

const {
  adminCreateFoodReferenceSchema,
  adminListFoodReferencesQuerySchema,
  adminPatchFoodReferenceSchema,
  parsePositiveIntId,
} = requireTs("../src/services/admin-food-references.ts", import.meta.url);

const {
  adminApproveSubmissionSchema,
  adminListSubmissionsQuerySchema,
} = requireTs("../src/services/foods.ts", import.meta.url);

const {
  formatAdminAccountStatusLabel,
  formatAdminEntitlementStatusLabel,
  formatAdminPlanLabel,
  formatAdminSourceLabel,
  formatApiKeySourceLabel,
  formatFoodCaptureSourceLabel,
  formatFoodReferenceSourceLabel,
  formatFoodSubmissionStatusLabel,
  formatPromoStateLabel,
  fromDatetimeLocalInput,
  toDatetimeLocalInput,
} = requireTs("../src/components/admin/admin-format.ts", import.meta.url);

const { accountIdentity, syntheticAccountLabel } = requireTs("../src/lib/account-identity.ts", import.meta.url);
const {
  ALL_ADMIN_NAV_ITEMS,
  formatAdminAccountIdentifier,
} = requireTs("../src/components/admin/admin-nav.ts", import.meta.url);

const adminMeRoute = requireTs("../src/app/api/v1/admin/me/route.ts", import.meta.url);
const adminOverviewRoute = requireTs("../src/app/api/v1/admin/overview/route.ts", import.meta.url);
const adminUsersRoute = requireTs("../src/app/api/v1/admin/users/route.ts", import.meta.url);
const adminUserDetailRoute = requireTs("../src/app/api/v1/admin/users/[id]/route.ts", import.meta.url);
const adminUserEntitlementRoute = requireTs(
  "../src/app/api/v1/admin/users/[id]/entitlement/route.ts",
  import.meta.url,
);
const adminPromoCodesRoute = requireTs("../src/app/api/v1/admin/promo-codes/route.ts", import.meta.url);
const adminPromoCodePatchRoute = requireTs(
  "../src/app/api/v1/admin/promo-codes/[code]/route.ts",
  import.meta.url,
);
const adminSubEventsRoute = requireTs(
  "../src/app/api/v1/admin/subscription-events/route.ts",
  import.meta.url,
);
const adminFoodRefsRoute = requireTs(
  "../src/app/api/v1/admin/food-references/route.ts",
  import.meta.url,
);
const adminFoodRefByIdRoute = requireTs(
  "../src/app/api/v1/admin/food-references/[id]/route.ts",
  import.meta.url,
);
const adminFoodSubmissionsRoute = requireTs(
  "../src/app/api/v1/admin/food-submissions/route.ts",
  import.meta.url,
);
const adminFoodSubmissionApproveRoute = requireTs(
  "../src/app/api/v1/admin/food-submissions/[id]/approve/route.ts",
  import.meta.url,
);
const adminFoodSubmissionRejectRoute = requireTs(
  "../src/app/api/v1/admin/food-submissions/[id]/reject/route.ts",
  import.meta.url,
);

test.after(async () => {
  if (globalThis.bodytraceMySqlPool?.end) {
    await globalThis.bodytraceMySqlPool.end().catch(() => {});
  }
});

/* ==================== 1. 管理员鉴权工具与 /api/v1/admin/me ==================== */

test("管理员鉴权工具：常量时间密钥比对、白名单解析与 no-store 响应头", async () => {
  assert.equal(safeSecretEquals("secret-123", "secret-123"), true);
  assert.equal(safeSecretEquals("secret-123", "secret-124"), false);
  assert.equal(safeSecretEquals("secret-123", "short"), false);

  const ids = parseAdminUserIds(" user_a, user_b ,, user_c ");
  assert.deepEqual([...ids], ["user_a", "user_b", "user_c"]);
  assert.equal(parseAdminUserIds(undefined).size, 0);

  const resp = adminJsonResponse({ ok: true }, 201);
  assert.equal(resp.status, 201);
  assert.equal(resp.headers.get("cache-control"), "no-store");

  const prevSecret = process.env.ADMIN_SECRET;
  const prevUsers = process.env.ADMIN_USER_IDS;
  process.env.ADMIN_SECRET = "unit-test-admin-secret-xyz";
  process.env.ADMIN_USER_IDS = "";

  try {
    const missing = await requireAdminAccess(
      new Request("https://app.bodytrace.example/api/v1/admin/me"),
    );
    assert.equal(missing.ok, false);
    assert.equal(missing.response.status, 401);
    assert.equal(missing.response.headers.get("cache-control"), "no-store");

    const wrong = await requireAdminAccess(
      new Request("https://app.bodytrace.example/api/v1/admin/me", {
        headers: { Authorization: "Bearer wrong-secret" },
      }),
    );
    assert.equal(wrong.ok, false);
    assert.equal(wrong.response.status, 401);

    const valid = await requireAdminAccess(
      new Request("https://app.bodytrace.example/api/v1/admin/me", {
        headers: { Authorization: "Bearer unit-test-admin-secret-xyz" },
      }),
    );
    assert.equal(valid.ok, true);
    assert.equal(valid.actor, "admin_secret");
    assert.equal(valid.authMode, "secret");
    assert.equal(valid.user, null);

    const meRes = await adminMeRoute.GET(
      new Request("https://app.bodytrace.example/api/v1/admin/me", {
        headers: { Authorization: "Bearer unit-test-admin-secret-xyz" },
      }),
    );
    assert.equal(meRes.status, 200);
    assert.equal(meRes.headers.get("cache-control"), "no-store");
    assert.deepEqual(await meRes.json(), {
      admin: {
        actor: "admin_secret",
        authMode: "secret",
        user: null,
      },
    });
  } finally {
    if (prevSecret === undefined) delete process.env.ADMIN_SECRET;
    else process.env.ADMIN_SECRET = prevSecret;
    if (prevUsers === undefined) delete process.env.ADMIN_USER_IDS;
    else process.env.ADMIN_USER_IDS = prevUsers;
  }
});

/* ==================== 2. 运营总览按业务日归桶（跨午夜/跨年/补零） ==================== */

test("运营总览按上海时区业务日精准归桶、跨年连续补零并计算 7d/30d 新增", () => {
  assert.equal(
    formatDateInAppTz(new Date("2026-12-31T15:59:59.000Z"), "Asia/Shanghai"),
    "2026-12-31",
  );
  assert.equal(
    formatDateInAppTz(new Date("2026-12-31T16:00:00.000Z"), "Asia/Shanghai"),
    "2027-01-01",
  );

  const mealActiveByDate = new Map([
    ["2026-12-30", 5],
    ["2027-01-02", 9],
  ]);

  const result = buildAdminOverviewDailySeries({
    today: "2027-01-02",
    days: 7,
    timeZone: "Asia/Shanghai",
    mealActiveByDate,
    userCreatedAtDates: [
      new Date("2026-12-03T16:00:00.000Z"), // 2026-12-04（30天内：2026-12-04..2027-01-02 共30天）
      new Date("2026-12-03T15:59:59.000Z"), // 2026-12-03（30天窗口外）
      new Date("2026-12-26T16:00:00.000Z"), // 2026-12-27（7天窗口首日）
      new Date("2026-12-31T16:00:00.000Z"), // 2027-01-01（跨年午夜归入 1 月 1 日）
      new Date("2027-01-01T17:30:00.000Z"), // 2027-01-02
      new Date("2027-01-02T17:00:00.000Z"), // 2027-01-03（未来时间不计入）
    ],
  });

  assert.equal(result.dailySeries.length, 7);
  assert.equal(result.dailySeries[0].date, "2026-12-27");
  assert.equal(result.dailySeries[6].date, "2027-01-02");
  assert.equal(result.newUsers7d, 3);
  assert.equal(result.newUsers30d, 4);

  const byDate = new Map(result.dailySeries.map((pt) => [pt.date, pt]));
  assert.deepEqual(byDate.get("2026-12-27"), { date: "2026-12-27", newUsers: 1, activeMealUsers: 0 });
  assert.deepEqual(byDate.get("2026-12-30"), { date: "2026-12-30", newUsers: 0, activeMealUsers: 5 });
  assert.deepEqual(byDate.get("2026-12-31"), { date: "2026-12-31", newUsers: 0, activeMealUsers: 0 });
  assert.deepEqual(byDate.get("2027-01-01"), { date: "2027-01-01", newUsers: 1, activeMealUsers: 0 });
  assert.deepEqual(byDate.get("2027-01-02"), { date: "2027-01-02", newUsers: 1, activeMealUsers: 9 });
});

/* ==================== 3. 人工 Pro 授权计算与校验 ==================== */

test("人工 Pro 授权：顺延/覆写到期时间、终身免到期与参数冲突拦截", () => {
  const now = new Date("2026-12-14T08:00:00.000Z");
  const existingEnd = new Date("2027-01-01T00:00:00.000Z");
  const activeProView = {
    isPro: true,
    plan: "pro_monthly",
    status: "active",
    expiresAt: existingEnd.toISOString(),
    autoRenew: false,
    source: "promo_code",
  };

  // extendFromCurrent = true -> 在原到期日顺延 30 天
  const extended = resolveAdminGrantPeriodEnd({
    plan: "pro_monthly",
    durationDays: 30,
    extendFromCurrent: true,
    currentView: activeProView,
    currentPeriodEnd: existingEnd,
    now,
  });
  assert.equal(extended.toISOString(), "2027-01-31T00:00:00.000Z");

  // extendFromCurrent = false -> 从当前时间起算 30 天
  const resetFromNow = resolveAdminGrantPeriodEnd({
    plan: "pro_monthly",
    durationDays: 30,
    extendFromCurrent: false,
    currentView: activeProView,
    currentPeriodEnd: existingEnd,
    now,
  });
  assert.equal(resetFromNow.toISOString(), "2027-01-13T08:00:00.000Z");

  // pro_lifetime -> 始终为 null
  const lifetime = resolveAdminGrantPeriodEnd({
    plan: "pro_lifetime",
    extendFromCurrent: true,
    currentView: activeProView,
    currentPeriodEnd: existingEnd,
    now,
  });
  assert.equal(lifetime, null);

  // 指定过去时间必须拒绝
  assert.throws(
    () =>
      resolveAdminGrantPeriodEnd({
        plan: "pro_monthly",
        expiresAt: "2026-12-14T07:59:59.000Z",
        extendFromCurrent: true,
        currentView: activeProView,
        currentPeriodEnd: existingEnd,
        now,
      }),
    (err) => err instanceof AdminServiceError && err.code === "INVALID_EXPIRES_AT",
  );

  // Schema 校验
  assert.equal(
    adminUpdateUserEntitlementSchema.safeParse({
      action: "grant",
      plan: "pro_monthly",
    }).success,
    false,
  );
  assert.equal(
    adminUpdateUserEntitlementSchema.safeParse({
      action: "grant",
      plan: "pro_monthly",
      durationDays: 30,
      expiresAt: "2027-02-01T00:00:00.000Z",
    }).success,
    false,
  );
  assert.equal(
    adminUpdateUserEntitlementSchema.safeParse({
      action: "grant",
      plan: "pro_lifetime",
      reason: "早期核心用户",
    }).success,
    true,
  );
  assert.equal(
    adminUpdateUserEntitlementSchema.safeParse({
      action: "revoke",
      reason: "测试撤回",
    }).success,
    true,
  );
});

/* ==================== 4. 兑换码生成、状态派生与校验 ==================== */

test("兑换码工具：排除易混淆字符、状态优先级与创建/修改校验", () => {
  const seen = new Set();
  for (let i = 0; i < 100; i += 1) {
    const code = generateRandomPromoCode("bt26");
    assert.match(code, /^BT26-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    assert.equal(/[01OIL]/.test(code.slice(5)), false);
    seen.add(code);
  }
  assert.ok(seen.size >= 98, "100 次随机生成应几乎零碰撞");

  const defaultCode = generateRandomPromoCode();
  assert.match(defaultCode, /^BT-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);

  const now = new Date("2026-12-14T08:00:00.000Z");
  assert.equal(
    computePromoCodeState(
      { expiresAt: new Date("2026-12-14T07:00:00.000Z"), redeemedCount: 1, maxRedemptions: 1 },
      now,
    ),
    "expired",
  );
  assert.equal(
    computePromoCodeState({ expiresAt: null, redeemedCount: 5, maxRedemptions: 5 }, now),
    "depleted",
  );
  assert.equal(
    computePromoCodeState(
      { expiresAt: new Date("2027-01-01T00:00:00.000Z"), redeemedCount: 0, maxRedemptions: 5 },
      now,
    ),
    "active",
  );

  // 创建校验：自定义码转大写、与 count>1 / prefix 互斥、非终身必填 durationDays
  const customOk = adminCreatePromoCodesSchema.safeParse({
    code: "vip_2026",
    grantPlan: "pro_yearly",
    durationDays: 365,
    maxRedemptions: 10,
  });
  assert.equal(customOk.success, true);
  assert.equal(customOk.data.code, "VIP_2026");

  assert.equal(
    adminCreatePromoCodesSchema.safeParse({
      code: "VIP_2026",
      count: 2,
      grantPlan: "pro_monthly",
      durationDays: 30,
    }).success,
    false,
  );
  assert.equal(
    adminCreatePromoCodesSchema.safeParse({
      code: "VIP_2026",
      prefix: "BT",
      grantPlan: "pro_monthly",
      durationDays: 30,
    }).success,
    false,
  );
  assert.equal(
    adminCreatePromoCodesSchema.safeParse({
      grantPlan: "pro_monthly",
    }).success,
    false,
  );
  assert.equal(
    adminCreatePromoCodesSchema.safeParse({
      prefix: "SEED",
      count: 5,
      grantPlan: "pro_lifetime",
    }).success,
    true,
  );

  // PATCH 校验
  assert.equal(adminPatchPromoCodeSchema.safeParse({}).success, false);
  assert.equal(
    adminPatchPromoCodeSchema.safeParse({
      revoke: true,
      expiresAt: "2027-01-01T00:00:00.000Z",
    }).success,
    false,
  );
  assert.equal(adminPatchPromoCodeSchema.safeParse({ revoke: true }).success, true);

  // 账号状态与 MySQL 唯一索引错误识别
  assert.equal(
    resolveAccountStatus({ deletedAt: new Date(), deletionRequestedAt: new Date() }),
    "archived",
  );
  assert.equal(
    resolveAccountStatus({ deletedAt: null, deletionRequestedAt: new Date() }),
    "pending_deletion",
  );
  assert.equal(
    resolveAccountStatus({ deletedAt: null, deletionRequestedAt: null }),
    "active",
  );
  assert.equal(isMysqlDuplicateKeyError({ code: "ER_DUP_ENTRY" }), true);
  assert.equal(isMysqlDuplicateKeyError({ cause: { errno: 1062 } }), true);
  assert.equal(isMysqlDuplicateKeyError(new Error("other")), false);
});

/* ==================== 5. 公共食物参考库与审核列表参数校验 ==================== */

test("公共食物参考库与众包审核查询参数：ID 校验、营养范围与分页兼容性", () => {
  assert.equal(parsePositiveIntId("42"), 42);
  assert.equal(parsePositiveIntId("0"), null);
  assert.equal(parsePositiveIntId("-5"), null);
  assert.equal(parsePositiveIntId("1.5"), null);
  assert.equal(parsePositiveIntId("12abc"), null);
  assert.equal(parsePositiveIntId(""), null);

  const createOk = adminCreateFoodReferenceSchema.safeParse({
    name: "鸡胸肉丸（精选）",
    calories: 145,
    protein: 22.5,
    carbs: 4.2,
    fat: 3.8,
    servingGrams: 100,
    servingUnit: "袋",
    searchBoost: 20,
  });
  assert.equal(createOk.success, true);
  assert.equal(createOk.data.source, "curated");

  assert.equal(
    adminCreateFoodReferenceSchema.safeParse({
      name: "超范围热量",
      calories: 2500,
    }).success,
    false,
  );
  assert.equal(
    adminCreateFoodReferenceSchema.safeParse({
      foodCode: "非法编码!",
      name: "测试",
      calories: 100,
    }).success,
    false,
  );
  assert.equal(adminPatchFoodReferenceSchema.safeParse({}).success, false);
  assert.equal(adminPatchFoodReferenceSchema.safeParse({ searchBoost: 50 }).success, true);

  // 单份量词与单份克数配对校验：有 servingUnit 但无 servingGrams 时必须拦截
  assert.equal(
    adminCreateFoodReferenceSchema.safeParse({
      name: "悬空量词测试",
      calories: 120,
      servingUnit: "袋",
    }).success,
    false,
  );
  assert.equal(
    adminPatchFoodReferenceSchema.safeParse({
      servingUnit: "瓶",
      servingGrams: null,
    }).success,
    false,
  );

  // 众包审核发布 Schema：服务端校验 foodCode 正则与单份量词配对
  assert.equal(adminApproveSubmissionSchema.safeParse({}).success, true);
  assert.equal(
    adminApproveSubmissionSchema.safeParse({ foodCode: "非法编码!" }).success,
    false,
  );
  assert.equal(
    adminApproveSubmissionSchema.safeParse({
      foodCode: "COMM_VALID_01",
      servingGrams: 85,
      servingUnit: "块",
      aliases: null,
    }).success,
    true,
  );
  assert.equal(
    adminApproveSubmissionSchema.safeParse({
      servingUnit: "袋",
      servingGrams: null,
    }).success,
    false,
  );

  const subQuery = adminListSubmissionsQuerySchema.safeParse({
    status: "all",
    q: "盒马",
    page: "2",
    pageSize: "25",
  });
  assert.equal(subQuery.success, true);
  assert.equal(subQuery.data.status, "all");
  assert.equal(subQuery.data.page, 2);
  assert.equal(subQuery.data.pageSize, 25);

  assert.equal(adminOverviewQuerySchema.safeParse({ days: "6" }).success, false);
  assert.equal(adminOverviewQuerySchema.safeParse({ days: "91" }).success, false);
  assert.equal(adminListUsersQuerySchema.safeParse({ tier: "pro", pageSize: "50" }).success, true);
  assert.equal(
    adminListPromoCodesQuerySchema.safeParse({ status: "depleted", grantPlan: "pro_yearly" }).success,
    true,
  );
  assert.equal(
    adminListSubscriptionEventsQuerySchema.safeParse({ source: "admin_grant" }).success,
    true,
  );
  assert.equal(
    adminListFoodReferencesQuerySchema.safeParse({ source: "cfcd", sort: "boost" }).success,
    true,
  );
});

/* ==================== 6. 全量新增后台路由 401 守卫与 400 边界校验 ==================== */

test("全部后台路由强制执行 401 鉴权（含 no-store）并在参数非法时 400 拒绝", async () => {
  const prevSecret = process.env.ADMIN_SECRET;
  const prevUsers = process.env.ADMIN_USER_IDS;
  process.env.ADMIN_SECRET = "route-guard-test-secret-001";
  process.env.ADMIN_USER_IDS = "";

  const authHeaders = {
    Authorization: "Bearer route-guard-test-secret-001",
    "Content-Type": "application/json",
  };

  try {
    // 1. 未认证请求一律 401 + no-store
    const unauthResponses = await Promise.all([
      adminMeRoute.GET(new Request("https://app.bodytrace.example/api/v1/admin/me")),
      adminOverviewRoute.GET(new Request("https://app.bodytrace.example/api/v1/admin/overview")),
      adminUsersRoute.GET(new Request("https://app.bodytrace.example/api/v1/admin/users")),
      adminUserDetailRoute.GET(
        new Request("https://app.bodytrace.example/api/v1/admin/users/u1"),
        { params: Promise.resolve({ id: "u1" }) },
      ),
      adminUserEntitlementRoute.POST(
        new Request("https://app.bodytrace.example/api/v1/admin/users/u1/entitlement", {
          method: "POST",
          body: JSON.stringify({ action: "revoke" }),
        }),
        { params: Promise.resolve({ id: "u1" }) },
      ),
      adminPromoCodesRoute.GET(new Request("https://app.bodytrace.example/api/v1/admin/promo-codes")),
      adminPromoCodesRoute.POST(
        new Request("https://app.bodytrace.example/api/v1/admin/promo-codes", {
          method: "POST",
          body: JSON.stringify({ grantPlan: "pro_lifetime" }),
        }),
      ),
      adminPromoCodePatchRoute.PATCH(
        new Request("https://app.bodytrace.example/api/v1/admin/promo-codes/BT-1234", {
          method: "PATCH",
          body: JSON.stringify({ revoke: true }),
        }),
        { params: Promise.resolve({ code: "BT-1234" }) },
      ),
      adminSubEventsRoute.GET(
        new Request("https://app.bodytrace.example/api/v1/admin/subscription-events"),
      ),
      adminFoodRefsRoute.GET(
        new Request("https://app.bodytrace.example/api/v1/admin/food-references"),
      ),
      adminFoodRefsRoute.POST(
        new Request("https://app.bodytrace.example/api/v1/admin/food-references", {
          method: "POST",
          body: JSON.stringify({ name: "测试", calories: 100 }),
        }),
      ),
      adminFoodRefByIdRoute.GET(
        new Request("https://app.bodytrace.example/api/v1/admin/food-references/1"),
        { params: Promise.resolve({ id: "1" }) },
      ),
      adminFoodRefByIdRoute.PATCH(
        new Request("https://app.bodytrace.example/api/v1/admin/food-references/1", {
          method: "PATCH",
          body: JSON.stringify({ searchBoost: 5 }),
        }),
        { params: Promise.resolve({ id: "1" }) },
      ),
      adminFoodRefByIdRoute.DELETE(
        new Request("https://app.bodytrace.example/api/v1/admin/food-references/1", {
          method: "DELETE",
        }),
        { params: Promise.resolve({ id: "1" }) },
      ),
      adminFoodSubmissionsRoute.GET(
        new Request("https://app.bodytrace.example/api/v1/admin/food-submissions"),
      ),
      adminFoodSubmissionApproveRoute.POST(
        new Request("https://app.bodytrace.example/api/v1/admin/food-submissions/s1/approve", {
          method: "POST",
        }),
        { params: Promise.resolve({ id: "s1" }) },
      ),
      adminFoodSubmissionRejectRoute.POST(
        new Request("https://app.bodytrace.example/api/v1/admin/food-submissions/s1/reject", {
          method: "POST",
        }),
        { params: Promise.resolve({ id: "s1" }) },
      ),
    ]);

    for (const res of unauthResponses) {
      assert.equal(res.status, 401);
      assert.equal(res.headers.get("cache-control"), "no-store");
    }

    // 2. 已鉴权但参数非法 -> 400（不触碰数据库）
    const badOverview = await adminOverviewRoute.GET(
      new Request("https://app.bodytrace.example/api/v1/admin/overview?days=999", {
        headers: authHeaders,
      }),
    );
    assert.equal(badOverview.status, 400);

    const badRefIdGet = await adminFoodRefByIdRoute.GET(
      new Request("https://app.bodytrace.example/api/v1/admin/food-references/not-a-number", {
        headers: authHeaders,
      }),
      { params: Promise.resolve({ id: "not-a-number" }) },
    );
    assert.equal(badRefIdGet.status, 400);

    const badPromoPost = await adminPromoCodesRoute.POST(
      new Request("https://app.bodytrace.example/api/v1/admin/promo-codes", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ grantPlan: "pro_monthly" }),
      }),
    );
    assert.equal(badPromoPost.status, 400);

    const badEntPost = await adminUserEntitlementRoute.POST(
      new Request("https://app.bodytrace.example/api/v1/admin/users/u1/entitlement", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ action: "grant", plan: "pro_yearly" }),
      }),
      { params: Promise.resolve({ id: "u1" }) },
    );
    assert.equal(badEntPost.status, 400);

    const emptyPatchRef = await adminFoodRefByIdRoute.PATCH(
      new Request("https://app.bodytrace.example/api/v1/admin/food-references/10", {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: "10" }) },
    );
    assert.equal(emptyPatchRef.status, 400);

    // 众包审核 approve / reject：损坏的非空 JSON 或数组请求体必须返回 400，不得静默降级为 {}
    const brokenApproveJson = await adminFoodSubmissionApproveRoute.POST(
      new Request("https://app.bodytrace.example/api/v1/admin/food-submissions/s1/approve", {
        method: "POST",
        headers: authHeaders,
        body: "{broken-json",
      }),
      { params: Promise.resolve({ id: "s1" }) },
    );
    assert.equal(brokenApproveJson.status, 400);

    const arrayRejectJson = await adminFoodSubmissionRejectRoute.POST(
      new Request("https://app.bodytrace.example/api/v1/admin/food-submissions/s1/reject", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify(["not-an-object"]),
      }),
      { params: Promise.resolve({ id: "s1" }) },
    );
    assert.equal(arrayRejectJson.status, 400);

    const invalidApproveCode = await adminFoodSubmissionApproveRoute.POST(
      new Request("https://app.bodytrace.example/api/v1/admin/food-submissions/s1/approve", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ foodCode: "非法!" }),
      }),
      { params: Promise.resolve({ id: "s1" }) },
    );
    assert.equal(invalidApproveCode.status, 400);
  } finally {
    if (prevSecret === undefined) delete process.env.ADMIN_SECRET;
    else process.env.ADMIN_SECRET = prevSecret;
    if (prevUsers === undefined) delete process.env.ADMIN_USER_IDS;
    else process.env.ADMIN_USER_IDS = prevUsers;
  }
});

/* ==================== 7. 隐私与 HealthKit 物理隔离静态审计 ==================== */

function collectTsFiles(dirPath) {
  if (!existsSync(dirPath)) return [];
  const results = [];
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(fullPath));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

test("服务端页面鉴权守卫：未配置白名单、未登录、非白名单账号均抛 404，白名单账号正常放行", async () => {
  const isNotFoundError = (err) =>
    Boolean(
      err &&
        typeof err === "object" &&
        "digest" in err &&
        String(err.digest).includes("404"),
    );

  const prevUsers = process.env.ADMIN_USER_IDS;
  try {
    // 1. 未配置 ADMIN_USER_IDS -> 404（甚至不调用 resolveSession）
    process.env.ADMIN_USER_IDS = "";
    let sessionCalled = false;
    await assert.rejects(
      () =>
        requireAdminPageSession(async () => {
          sessionCalled = true;
          return null;
        }),
      isNotFoundError,
    );
    assert.equal(sessionCalled, false);

    // 2. 已配置白名单，但当前未登录 -> 404
    process.env.ADMIN_USER_IDS = "admin_1, admin_2";
    await assert.rejects(
      () => requireAdminPageSession(async () => null),
      isNotFoundError,
    );

    // 3. 已登录普通用户（不在白名单） -> 404
    await assert.rejects(
      () =>
        requireAdminPageSession(async () => ({
          user: {
            id: "normal_user_99",
            name: "普通用户",
            email: "u@example.com",
            phoneNumber: null,
          },
        })),
      isNotFoundError,
    );

    // 4. 已登录白名单管理员 -> 放行并返回标准化身份
    const allowed = await requireAdminPageSession(async () => ({
      user: {
        id: "admin_2",
        name: "管理员二号",
        email: "admin2@example.com",
        phoneNumber: "+8613800000000",
      },
    }));
    assert.deepEqual(allowed, {
      actor: "admin_2",
      user: {
        id: "admin_2",
        name: "管理员二号",
        email: "admin2@example.com",
        phoneNumber: "+8613800000000",
      },
    });
  } finally {
    if (prevUsers === undefined) delete process.env.ADMIN_USER_IDS;
    else process.env.ADMIN_USER_IDS = prevUsers;
  }

  // 补充缺表/缺列识别精准度测试（仅识别 1146 / 1054，不把连接拒绝误判为未迁移）
  assert.equal(isMysqlSchemaNotMigratedError({ code: "ER_NO_SUCH_TABLE" }), true);
  assert.equal(isMysqlSchemaNotMigratedError({ cause: { errno: 1146 } }), true);
  assert.equal(isMysqlSchemaNotMigratedError({ cause: { errno: 1054 } }), true);
  assert.equal(isMysqlSchemaNotMigratedError({ code: "ECONNREFUSED" }), false);
  assert.equal(isMysqlSchemaNotMigratedError(new Error("Pool closed")), false);
});

test("后台隐私隔离审计：全部后台模块（API、服务、页面与组件）不引用个人健康、身体测量、餐照与 HealthKit 能量服务", () => {
  const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const coreServiceTargets = [
    "../src/lib/admin-auth.ts",
    "../src/services/admin.ts",
    "../src/services/admin-food-references.ts",
    "../src/services/ai-config.ts",
  ].map((rel) => path.resolve(scriptDir, rel));

  const apiRouteTargets = collectTsFiles(
    path.resolve(scriptDir, "../src/app/api/v1/admin"),
  );
  const uiTargets = [
    ...collectTsFiles(path.resolve(scriptDir, "../src/app/admin")),
    ...collectTsFiles(path.resolve(scriptDir, "../src/components/admin")),
  ];
  assert.ok(apiRouteTargets.length >= 15, "应扫描到 src/app/api/v1/admin 下的全部后台路由文件");
  assert.ok(uiTargets.length >= 16, "应扫描到 src/app/admin 与 src/components/admin 下的全部 7 大模块页面与组件文件");

  const forbiddenModules = [
    "energy",
    "measurements",
    "profile",
    "meal-photos",
    "supplements",
    "workouts",
  ];
  const forbiddenPatterns = [
    ...forbiddenModules.map(
      (mod) =>
        new RegExp(
          `(?:from\\s+|import\\s*\\(\\s*|require\\s*\\(\\s*|import\\s+)["'][^"']*${mod}[^"']*["']`,
        ),
    ),
    /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)["'][^"']*\/cos["']/,
    /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)["']node:fs["']/,
  ];

  for (const fullPath of [...coreServiceTargets, ...apiRouteTargets, ...uiTargets]) {
    const code = stripComments(readFileSync(fullPath, "utf8"));
    const displayPath = path.relative(path.resolve(scriptDir, ".."), fullPath);
    for (const forbidden of forbiddenPatterns) {
      assert.equal(
        forbidden.test(code),
        false,
        `${displayPath} 不得引用个人健康明细或文件存储模块: ${forbidden}`,
      );
    }
  }
});

test("资料页、导航与后台隐藏内部账号邮箱，正常展示 Apple 转发邮箱并保留手机号脱敏", () => {
  for (const [email, label] of [
    ["abc@apple.bodytrace.invalid", "Apple 登录账号"],
    ["abc@phone.bodytrace.invalid", "手机号注册账号"],
    ["abc@deleted.bodytrace.invalid", "已封存账号"],
  ]) {
    assert.equal(syntheticAccountLabel(email), label);
    assert.deepEqual(accountIdentity({ email }), { label: "登录方式", value: label });
    assert.equal(formatAdminAccountIdentifier({ email, phoneNumber: null }), label);
  }
  for (const email of ["relay@privaterelay.appleid.com", "real@example.com", "a@apple.bodytrace.invalid.example"]) {
    assert.equal(syntheticAccountLabel(email), null);
    assert.deepEqual(accountIdentity({ email }), { label: "注册邮箱", value: email });
    assert.equal(formatAdminAccountIdentifier({ email, phoneNumber: null }), email);
  }
  const phoneUser = { phoneNumber: "+8613800000000", phoneNumberVerified: true, email: "u@phone.bodytrace.invalid" };
  assert.deepEqual(accountIdentity(phoneUser), { label: "登录手机号", value: "138****0000" });
  assert.equal(formatAdminAccountIdentifier(phoneUser), phoneUser.phoneNumber);
});

test("后台前端展示格式化工具：枚举标签映射与时间表单转换", () => {
  assert.equal(formatAdminPlanLabel("pro_lifetime"), "Pro 终身");
  assert.equal(formatAdminEntitlementStatusLabel("grace_period"), "账单宽限期");
  assert.equal(formatAdminSourceLabel("admin_grant"), "后台人工授权");
  assert.equal(formatAdminAccountStatusLabel("pending_deletion"), "注销冷静期");
  assert.equal(formatPromoStateLabel("depleted"), "已领完");
  assert.equal(formatFoodReferenceSourceLabel("cfcd"), "官方成分表");
  assert.equal(formatFoodCaptureSourceLabel("nutrition_table"), "拍营养表");
  assert.equal(formatFoodSubmissionStatusLabel("approved"), "已发布");
  assert.equal(formatApiKeySourceLabel("db"), "数据库加密覆盖");

  assert.equal(ALL_ADMIN_NAV_ITEMS.length, 7);
  assert.equal(
    ALL_ADMIN_NAV_ITEMS.every((item) => item.available === true),
    true,
  );

  const iso = "2027-03-15T06:30:00.000Z";
  assert.equal(toDatetimeLocalInput(iso, "Asia/Shanghai"), "2027-03-15T14:30");
  assert.equal(
    fromDatetimeLocalInput("2027-03-15T14:30", "Asia/Shanghai"),
    iso,
  );
  // 覆盖夏令时与冬令时跨时区反解（不依赖宿主机本地时区）
  assert.equal(
    toDatetimeLocalInput("2027-07-01T16:00:00.000Z", "America/New_York"),
    "2027-07-01T12:00",
  );
  assert.equal(
    fromDatetimeLocalInput("2027-07-01T12:00", "America/New_York"),
    "2027-07-01T16:00:00.000Z",
  );
  assert.equal(
    fromDatetimeLocalInput("2027-01-15T12:00", "America/New_York"),
    "2027-01-15T17:00:00.000Z",
  );
  // 非法日历日期拒绝
  assert.equal(fromDatetimeLocalInput("2027-02-30T10:00", "Asia/Shanghai"), null);
  assert.equal(fromDatetimeLocalInput("invalid-date", "Asia/Shanghai"), null);
});
