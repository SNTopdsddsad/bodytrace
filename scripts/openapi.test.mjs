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
    new Set(["ok", "graceDays", "deletionRequestedAt", "effectiveAt"]),
  );
  assert.deepEqual(
    new Set(responseSchema("/api/v1/legal", "get").required),
    new Set(["updatedAt", "operatorName", "contactEmail", "privacy", "terms"]),
  );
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
