import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

const document = parse(readFileSync(new URL("../docs/openapi.yaml", import.meta.url), "utf8"));
const requiredBodies = [
  ["post", "/api/v1/energy"],
  ["put", "/api/v1/energy"],
  ["post", "/api/auth/sign-up/email"],
  ["post", "/api/auth/sign-in/email"],
  ["post", "/api/auth/phone-number/send-otp"],
  ["post", "/api/auth/phone-number/verify"],
  ["post", "/api/auth/apple/native"],
  ["post", "/api/auth/request-password-reset"],
  ["post", "/api/auth/reset-password"],
  ["post", "/api/v1/foods"],
  ["patch", "/api/v1/foods/{id}"],
  ["post", "/api/v1/meals"],
  ["delete", "/api/v1/meals"],
  ["post", "/api/v1/meals/copy"],
  ["patch", "/api/v1/meals/{id}"],
  ["post", "/api/v1/meal-photos"],
  ["put", "/api/v1/goals"],
  ["post", "/api/v1/measurements"],
  ["patch", "/api/v1/measurements/{id}"],
  ["delete", "/api/v1/measurements/{id}"],
  ["post", "/api/v1/supplements"],
  ["patch", "/api/v1/supplements/{id}"],
  ["post", "/api/v1/supplements/intakes"],
  ["post", "/api/v1/supplements/intakes/batch"],
  ["patch", "/api/v1/supplements/intakes/{id}"],
  ["delete", "/api/v1/supplements/intakes/{id}"],
  ["post", "/api/v1/workouts/exercises"],
  ["post", "/api/v1/workouts/exercises/reorder"],
  ["patch", "/api/v1/workouts/exercises/{id}"],
  ["post", "/api/v1/workouts/logs"],
  ["patch", "/api/v1/workouts/logs/{id}"],
  ["delete", "/api/v1/workouts/logs/{id}"],
  ["put", "/api/v1/profile"],
  ["post", "/api/v1/ai/consent"],
  ["post", "/api/v1/entitlement/redeem"],
  ["post", "/api/v1/entitlement/apple-verify"],
  ["post", "/api/v1/webhooks/apple"],
  ["post", "/api/v1/buddy/bind"],
  ["patch", "/api/v1/buddy/preferences"],
  ["post", "/api/v1/buddy/widget-nudge"],
  ["put", "/api/v1/devices/push-token"],
  ["patch", "/api/v1/period"],
  ["delete", "/api/v1/period"],
  ["put", "/api/v1/period/entries"],
  ["delete", "/api/v1/period/entries/{id}"],
  ["put", "/api/v1/period/logs/{date}"],
];

test("OpenAPI 必需请求体在 HTTP 层声明必填，包含版本删除和图片上传", () => {
  for (const [method, path] of requiredBodies) {
    const body = document.paths[path]?.[method]?.requestBody;
    assert.equal(body?.required, true, method.toUpperCase() + " " + path + " 必须提供请求体");
    assert.ok(body.content, "必填请求体须保留内容 schema");
  }
});

test("OpenAPI 保留字段必填与可选语义，无请求体的操作仍无需请求体", () => {
  const food = document.paths["/api/v1/foods"].post.requestBody.content["application/json"].schema;
  assert.deepEqual(food.required, ["name", "calories"]);
  const photo = document.paths["/api/v1/meal-photos"].post.requestBody.content["multipart/form-data"].schema;
  assert.deepEqual(new Set(photo.required), new Set(["date", "mealType", "file"]));
  assert.deepEqual(photo.not, { required: ["type"] });
  for (const operations of Object.values(document.paths)) {
    if (operations.get) assert.equal(operations.get.requestBody, undefined);
  }
  assert.equal(document.paths["/api/v1/records"].delete.requestBody, undefined);
  assert.equal(document.paths["/api/v1/account"].delete.requestBody, undefined);
  assert.deepEqual(document.paths["/api/v1/legal"].get.security, []);
});

test("移动客户端契约保留号码约束、密码重置响应和可空字段", () => {
  for (const operation of ["send-otp", "verify"]) {
    const schema = document.paths[`/api/auth/phone-number/${operation}`].post.requestBody.content["application/json"].schema;
    assert.equal(schema.additionalProperties, false);
    assert.equal(schema.properties.phoneNumber.maxLength, 32);
  }
  const responseSchema = (path, method) => document.paths[path][method].responses["200"].content["application/json"].schema;
  assert.deepEqual(responseSchema("/api/auth/request-password-reset", "post").required, ["status", "message"]);
  assert.deepEqual(responseSchema("/api/auth/reset-password", "post").required, ["status"]);
  assert.ok(document.components.schemas.ReferenceFood.properties.category.type.includes("null"));
  assert.ok(responseSchema("/api/v1/meal-photos", "get").properties.photo.anyOf.some(schema => schema.type === "null"));
  const mealCopySchema = document.paths["/api/v1/meals/copy"].post.requestBody.content["application/json"].schema;
  assert.equal(mealCopySchema.additionalProperties, false);
  assert.deepEqual(
    new Set(mealCopySchema.required),
    new Set(["date", "mealType", "requestId", "sourceDate", "sourceMealType"]),
  );
  assert.ok(document.components.schemas.Profile.properties.deletionRestoredAt.type.includes("null"));
  assert.deepEqual(
    new Set(responseSchema("/api/v1/account", "delete").required),
    new Set(["ok", "graceDays", "deletionRequestedAt", "effectiveAt", "deletionReceipt", "receiptExpiresAt"]),
  );
  assert.deepEqual(
    new Set(responseSchema("/api/v1/legal", "get").required),
    new Set(["updatedAt", "operatorName", "contactEmail", "privacy", "terms"]),
  );
});

test("单条编辑、旧版改克数与移动请求互斥，编辑校验版本且至少传一个改动", () => {
  const patch = document.paths["/api/v1/meals/{id}"].patch;
  const variants = patch.requestBody.content["application/json"].schema.anyOf;
  assert.equal(variants.length, 3);
  const grams = variants.find(schema => schema.properties.grams);
  const move = variants.find(schema => schema.properties.mealType);
  const edit = variants.find(schema => schema.properties.changes);
  for (const [schema, keys] of [[grams, ["grams"]], [move, ["mealType", "expectedMealType"]], [edit, ["expectedVersion", "changes"]]]) {
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(new Set(Object.keys(schema.properties)), new Set(keys));
    assert.deepEqual(new Set(schema.required), new Set(keys));
  }
  assert.deepEqual(move.properties.expectedMealType.enum, move.properties.mealType.enum);
  const { changes, expectedVersion } = edit.properties;
  assert.equal(changes.minProperties, 1);
  assert.equal(changes.additionalProperties, false);
  assert.deepEqual(new Set(Object.keys(changes.properties)), new Set(["name", "grams", "calories", "protein", "carbs", "fat"]));
  assert.ok(Object.values(changes.properties).every(property => !("default" in property)));
  const record = document.components.schemas.MealEntry;
  assert.equal(expectedVersion.pattern, record.properties.editVersion.pattern);
  for (const key of ["editVersion", "per100g", "referenceCode"]) assert.ok(record.required.includes(key));
  assert.ok(!("nutritionBasis" in record.properties));
  assert.ok(!("editVersion" in document.components.schemas.ExportMealEntry.properties));
  for (const status of [200, 400, 401, 404, 409]) assert.ok(patch.responses[status]);
});

test("桌面未绑定快照可返回空搭子，邀请必须携带绑定、日期和时段", () => {
  const { BuddyWidgetSnapshot, BuddyTodayResponse } = document.components.schemas;
  for (const schema of [BuddyWidgetSnapshot, BuddyTodayResponse]) {
    const alternatives = schema.properties.buddy.anyOf;
    assert.ok(alternatives.some((item) => item.type === "null"));
    assert.ok(alternatives.some((item) => item.$ref));
    assert.ok(schema.properties.linkId.type.includes("null"));
  }
  const post = document.paths["/api/v1/buddy/widget-nudge"].post;
  const request = post.requestBody.content["application/json"].schema;
  assert.deepEqual(new Set(request.required), new Set(["bizDate", "linkId", "period", "requestId", "presetKey"]));
  assert.deepEqual(request.properties.presetKey.enum, ["remind_meal"]);
  for (const status of [200, 201, 409, 429]) {
    const reply = post.responses[status].content["application/json"].schema;
    assert.equal(reply.properties.snapshot.$ref, "#/components/schemas/BuddyWidgetSnapshot");
  }
});

test("能量授权须校验版本，完整区间上传和待校准状态在接口文档中可见", () => {
  const energy = document.paths["/api/v1/energy"];
  const [enable, pause] = energy.post.requestBody.content["application/json"].schema.oneOf;
  assert.ok(enable.required.includes("expectedRevision"));
  assert.ok(!pause.required.includes("expectedRevision"));
  assert.ok(energy.post.responses["409"]);
  const batch = energy.put.requestBody.content["application/json"].schema;
  assert.deepEqual(batch.required, ["syncId", "from", "asOf", "days"]);
  const [status, report] = energy.get.responses["200"].content["application/json"].schema.anyOf;
  assert.ok(status.required.includes("revision"));
  assert.ok(report.properties.days.items.required.includes("lastCompleteAt"));
  assert.ok(report.properties.days.items.required.includes("pending"));
});

test("Apple 原生登录的严格请求体、签名响应头及注销吊销契约", () => {
  const operation = document.paths["/api/auth/apple/native"].post;
  const schema = operation.requestBody.content["application/json"].schema;
  assert.deepEqual(operation.security, []);
  assert.deepEqual(schema.required, ["identityToken", "rawNonce"]);
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.rawNonce.minLength, 16);
  assert.equal(schema.properties.rawNonce.maxLength, 256);
  assert.equal(schema.properties.identityToken.maxLength, 8192);
  assert.equal(schema.properties.authorizationCode.maxLength, 4096);
  assert.ok(schema.properties.givenName.type.includes("null"));
  assert.equal(schema.properties.familyName.maxLength, 120);
  const ok = operation.responses["200"];
  assert.ok(ok.headers["set-auth-token"]);
  assert.deepEqual(ok.content["application/json"].schema.required, ["status", "token", "user"]);
  assert.match(operation.responses["401"].description, /APPLE_TOKEN_REPLAYED/);
  assert.match(operation.description, /生产环境必须换码/);
  assert.match(operation.responses["503"].description, /invalid_client/);
  assert.match(document.paths["/api/v1/account"].delete.description, /同一事务/);
  assert.match(document.paths["/api/v1/account"].delete.description, /Apple.*吊销/);
});

const jsonRequest = (operation) => operation.requestBody.content["application/json"].schema;
const jsonResponse = (operation, status = 200) => operation.responses[status].content["application/json"].schema;

test("AI 授权需要显式布尔值，核对头可选，撤回回执不能被读成同意", () => {
  const { get, post } = document.paths["/api/v1/ai/consent"];
  for (const operation of [get, post]) {
    const header = operation.parameters.find((p) => p.name === "X-BodyTrace-Expected-User");
    assert.equal(header.in, "header");
    assert.equal(header.required, false);
    assert.equal(header.schema.maxLength, 3060);
    assert.equal(operation.security, undefined);
    assert.ok(operation.responses[401]);
    assert.ok(operation.responses[200].headers["Cache-Control"]);
    const [grant, revoke] = jsonResponse(operation).anyOf;
    assert.deepEqual(grant.properties.aiConsentGranted.enum, [true]);
    assert.deepEqual(revoke.properties.aiConsentGranted.enum, [false]);
    assert.equal(grant.properties.grantedAt.format, "date-time");
    assert.equal(revoke.properties.grantedAt.type, "null");
    assert.deepEqual(revoke.properties.version.enum, [0]);
    for (const branch of [grant, revoke]) {
      assert.deepEqual(new Set(branch.required), new Set(Object.keys(branch.properties)));
    }
  }
  const request = jsonRequest(post);
  assert.deepEqual(request.required, ["accepted"]);
  assert.deepEqual(request.properties.accepted, { type: "boolean" });
  assert.deepEqual(request.properties.version, { type: "integer", minimum: 1, maximum: 100, default: 1 });
  const [grant, revoke] = jsonResponse(post).anyOf;
  assert.deepEqual(grant.properties.accepted.enum, [true]);
  assert.deepEqual(revoke.properties.accepted.enum, [false]);
  assert.deepEqual(revoke.properties.ok.enum, [true]);
  assert.ok(post.responses[400]);
  assert.ok(post.responses[409]);
});

test("Apple 通知免用户会话，只有客户端验签在权益快照之外强制提供交易回执", () => {
  const entitlement = document.paths["/api/v1/entitlement"].get;
  const redeem = document.paths["/api/v1/entitlement/redeem"].post;
  const verify = document.paths["/api/v1/entitlement/apple-verify"].post;
  const webhook = document.paths["/api/v1/webhooks/apple"].post;
  for (const operation of [entitlement, verify, redeem]) {
    assert.equal(operation.security, undefined);
    assert.ok(operation.responses[401]);
  }
  for (const operation of [entitlement, redeem]) {
    assert.equal(jsonResponse(operation).$ref, "#/components/schemas/EntitlementSnapshot");
  }
  const snapshot = document.components.schemas.EntitlementSnapshot;
  assert.equal(snapshot.properties.appleTransaction, undefined);
  const [current, receipt] = jsonResponse(verify).allOf;
  assert.equal(current.$ref, "#/components/schemas/EntitlementSnapshot");
  assert.deepEqual(receipt.required, ["appleTransaction"]);
  const transaction = receipt.properties.appleTransaction;
  assert.deepEqual(transaction.required, [
    "transactionId", "originalTransactionId", "environment", "productId", "revoked", "recorded",
  ]);
  for (const key of ["transactionId", "originalTransactionId", "environment", "productId"]) {
    assert.equal(transaction.properties[key].type, "string");
  }
  assert.deepEqual(transaction.properties.environment.enum, ["Production", "Sandbox"]);
  assert.equal(transaction.properties.revoked.type, "boolean");
  assert.equal(transaction.properties.recorded.type, "boolean");
  assert.deepEqual(transaction.properties.recorded.enum, [true]);
  assert.deepEqual(jsonResponse(verify, 422).properties.code.enum, [
    "APPLE_TRANSACTION_NOT_RECORDED", "APPLE_RESTORE_PROOF_REQUIRED", "APPLE_RESTORE_NOT_ACTIVE",
  ]);
  const proof = verify.requestBody.content["application/json"].schema.properties;
  assert.equal(proof.signedAppTransaction.type, "string");
  assert.deepEqual(proof.restoreAfterDeletion.enum, [true]);
  assert.deepEqual(document.paths["/api/v1/account/deletion-status"].get.security, [{ deletionReceipt: [] }]);
  assert.equal(webhook.responses[422], undefined);
  assert.match(verify.description, /recorded=true.*finish/);
  assert.deepEqual(verify.responses[200].headers["Cache-Control"].schema.enum, ["private, no-store"]);
  assert.equal(verify.responses[404], undefined);
  assert.ok(webhook.responses[404]);
  assert.match(verify.responses[401].description, /SESSION_EXPIRED/);
  assert.equal(jsonResponse(verify, 401).$ref, "#/components/schemas/ServiceError");
  assert.equal(jsonResponse(webhook).properties.appleTransaction, undefined);
  assert.equal(webhook.responses[401], undefined);
  assert.deepEqual(snapshot.required, ["storeEnvironment", "restoredOriginalTransactionIds", "entitlement", "quotas", "limits", "aiConsentGranted"]);
  assert.deepEqual(snapshot.properties.storeEnvironment.enum, ["Production", "Sandbox"]);
  for (const operation of [entitlement, verify]) {
    const header = operation.parameters.find(item => item.name === "X-BodyTrace-App-Transaction");
    assert.equal(header.in, "header");
    assert.equal(header.required, false);
    assert.deepEqual(operation.responses[200].headers["Cache-Control"].schema.enum, ["private, no-store"]);
  }
  assert.deepEqual(snapshot.properties.quotas.required, ["vision", "text"]);
  assert.deepEqual(snapshot.properties.limits.required, ["maxFreeTrendDays", "allowDataExport", "allowProThemes"]);
  assert.ok(snapshot.properties.entitlement.properties.expiresAt.type.includes("null"));
  for (const key of ["autoRenew", "autoRenewKnown"]) {
    assert.ok(snapshot.properties.entitlement.required.includes(key));
    assert.equal(snapshot.properties.entitlement.properties[key].type, "boolean");
  }
  assert.deepEqual(jsonRequest(redeem).required, ["code"]);
  assert.ok(redeem.responses[404]);
  assert.deepEqual(jsonRequest(verify).required, ["signedTransactionInfo"]);
  assert.equal(jsonRequest(verify).properties.signedRenewalInfo.maxLength, 131072);
  assert.equal(jsonRequest(verify).properties.productId.maxLength, 128);
  assert.deepEqual(webhook.security, []);
  assert.deepEqual(jsonRequest(webhook).required, ["signedPayload"]);
  assert.deepEqual(jsonResponse(webhook).required, ["ok", "handledType"]);
  assert.deepEqual(jsonResponse(webhook).properties.duplicate.enum, [true]);
  assert.ok(webhook.responses[500]);
  for (const operation of [verify, webhook]) {
    for (const status of [400, 409, 413, 503]) assert.ok(operation.responses[status]);
  }
});

test("搭子和设备写入可携带绑定编号，允许无正文的旧调用仍区分失败和幂等重放", () => {
  const preferences = document.paths["/api/v1/buddy/preferences"].patch;
  const nudge = document.paths["/api/v1/buddy/nudge"].post;
  const unbind = document.paths["/api/v1/buddy"].delete;
  const mark = document.paths["/api/v1/buddy/nudges/read"].post;
  const devices = document.paths["/api/v1/devices/push-token"];
  for (const operation of [preferences, nudge, unbind, mark, devices.put]) {
    const input = jsonRequest(operation);
    assert.equal(input.properties.expectedLinkId.format, "uuid");
    assert.ok(!input.required?.includes("expectedLinkId"));
    assert.equal(input.additionalProperties, false);
    assert.match(operation.responses[409].description, /BUDDY_LINK_CHANGED/);
    assert.ok(operation.responses[400]);
  }
  assert.deepEqual(jsonRequest(preferences).anyOf, [{ required: ["sharePhotos"] }, { required: ["shareCalories"] }]);
  for (const operation of [nudge, unbind, mark, devices.delete]) {
    assert.equal(operation.requestBody.required, false);
    assert.ok(operation.responses[400]);
  }
  assert.deepEqual(jsonResponse(nudge), jsonResponse(nudge, 201));
  assert.ok(jsonResponse(nudge).required.includes("linkId"));
  assert.ok(nudge.responses[429].headers["Retry-After"]);
  assert.deepEqual(jsonRequest(devices.put).required, ["deviceId"]);
  assert.deepEqual(Object.keys(jsonRequest(devices.delete).properties), ["deviceId"]);
  assert.ok(jsonResponse(devices.put).properties.device.required.includes("widgetToken"));
  assert.deepEqual(jsonResponse(devices.delete).required, ["ok", "removed"]);
});

test("桌面受限令牌仅适用两个入口，邀请回执的快照可省略", () => {
  const snapshot = document.paths["/api/v1/buddy/widget-snapshot"].get;
  const invitation = document.paths["/api/v1/buddy/widget-nudge"].post;
  assert.equal(document.components.securitySchemes.widgetToken.name, "X-Widget-Token");
  assert.deepEqual(document.security, [{ cookieAuth: [] }, { bearerAuth: [] }]);
  assert.deepEqual(snapshot.security, [{ widgetToken: [] }, ...document.security]);
  assert.deepEqual(invitation.security, [{ widgetToken: [] }]);
  assert.ok(snapshot.responses[409]);
  assert.ok(document.paths["/api/v1/buddy/today"].get.responses[409]);
  for (const status of [200, 201, 409, 429]) {
    const reply = jsonResponse(invitation, status);
    assert.ok(!reply.required.includes("snapshot"));
    assert.ok(invitation.responses[status].headers["Cache-Control"]);
  }
});

test("生理期同步接口带版本控制、禁缓存头与清空记录联动计数", () => {
  const periodRoot = document.paths["/api/v1/period"];
  const entries = document.paths["/api/v1/period/entries"];
  const entryItem = document.paths["/api/v1/period/entries/{id}"];
  const logItem = document.paths["/api/v1/period/logs/{date}"];
  for (const op of [periodRoot.get, periodRoot.patch, periodRoot.delete, entries.put, entryItem.delete, logItem.put]) {
    assert.equal(op.security, undefined);
    assert.ok(op.responses[401]);
    assert.deepEqual(op.responses[200].headers["Cache-Control"].schema.enum, ["private, no-store"]);
    assert.equal(jsonResponse(op).$ref, "#/components/schemas/PeriodJournalState");
  }
  for (const op of [periodRoot.patch, periodRoot.delete, entries.put, entryItem.delete, logItem.put]) {
    assert.ok(jsonRequest(op).required.includes("expectedRevision"));
    assert.equal(jsonRequest(op).additionalProperties, false);
    assert.equal(jsonResponse(op, 409).$ref, "#/components/schemas/PeriodConflictError");
  }
  assert.deepEqual(jsonRequest(periodRoot.delete).required, ["expectedRevision"]);
  assert.equal(jsonRequest(periodRoot.delete).properties.expectedRevision.minimum, 0);
  assert.ok(periodRoot.delete.responses[400]);
  const clearedProps = jsonResponse(document.paths["/api/v1/records"].delete).properties.cleared.properties;
  assert.equal(clearedProps.periodEntries.type, "integer");
  assert.equal(clearedProps.periodLogs.type, "integer");
});

test("Pro 数据导出端点声明商店环境头、禁缓存响应与四大核心模块结构", () => {
  const exportOp = document.paths["/api/v1/export"].get;
  assert.equal(exportOp.security, undefined);
  const appTxHeader = exportOp.parameters.find((p) => p.name === "X-BodyTrace-App-Transaction");
  assert.equal(appTxHeader.in, "header");
  assert.equal(appTxHeader.required, false);
  const scopeParam = exportOp.parameters.find((p) => p.name === "scope");
  assert.deepEqual(scopeParam.schema.enum, ["all", "90d", "30d", "day"]);
  assert.deepEqual(exportOp.responses[200].headers["Cache-Control"].schema.enum, ["private, no-store"]);
  assert.ok(exportOp.responses[401]);
  assert.ok(exportOp.responses[403]);
  const schema = document.components.schemas.JournalExportResponse;
  assert.deepEqual(
    new Set(schema.required),
    new Set([
      "storeEnvironment",
      "today",
      "timeZone",
      "scope",
      "from",
      "to",
      "goals",
      "meals",
      "measurements",
      "supplementIntakes",
      "workoutLogs",
    ]),
  );
  assert.ok(schema.properties.from.type.includes("null"));
});
