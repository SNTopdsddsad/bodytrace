import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { require as requireTs } from "tsx/cjs/api";

const component = new URL("../src/components/app/meal-reuse-controls.tsx", import.meta.url);
const compiled = ts.transpileModule(readFileSync(component, "utf8"), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const sourceMeal = { date: "2026-11-28", mealType: "breakfast" };
const target = { date: "2026-11-29", today: "2026-11-29", mealType: "breakfast", mealLabel: "早餐" };
const saved = { entries: [{ id: "entry-1", calories: 150 }] };

// 执行两个页面共用的 hook，分别控制 POST 响应和服务端页面刷新的完成时机。
function setup(respond) {
  const requests = [];
  const hooks = [];
  let hookIndex = 0;
  let refreshing = false;
  let refreshCount = 0;
  const modules = {
    react: {
      useRef(initial) {
        return hooks[hookIndex++] ??= { current: initial };
      },
      useState(initial) {
        const index = hookIndex++;
        if (!(index in hooks)) hooks[index] = initial;
        return [hooks[index], value => { hooks[index] = value; }];
      },
      useEffect() {},
      useTransition: () => [refreshing, action => { refreshing = true; action(); }],
    },
    "next/navigation": { useRouter: () => ({ refresh: () => { refreshCount++; } }) },
    sonner: { toast: { success() {}, error() {} } },
    "@/lib/meal-reuse": requireTs("../src/lib/meal-reuse.ts", import.meta.url),
    "@/lib/request-timeout": requireTs("../src/lib/request-timeout.ts", import.meta.url),
    "@/lib/api-client": {
      ApiError: requireTs("../src/lib/api-client.ts", import.meta.url).ApiError,
      api(path, init) {
        assert.equal(path, "/api/v1/meals/copy");
        requests.push(JSON.parse(init.body));
        return respond(requests.length);
      },
    },
  };
  const exports = {};
  vm.runInNewContext(compiled, { exports, crypto: { randomUUID }, require: name => modules[name] ?? {} });
  return {
    render() { hookIndex = 0; return exports.useMealReuse(target); },
    finishRefresh() { assert.ok(refreshing); refreshing = false; },
    get refreshCount() { return refreshCount; },
    requests,
  };
}

test("提交中及成功后餐卡刷新期间，重复点击只发一次 POST", async () => {
  const response = Promise.withResolvers();
  const ui = setup(() => response.promise);
  const quickCopy = ui.render().copyMeal;
  const pending = quickCopy(sourceMeal);
  assert.equal(await quickCopy(sourceMeal), false);
  response.resolve(saved);
  assert.equal(await pending, true);
  assert.equal(ui.refreshCount, 1);
  assert.equal(ui.render().busy, true);
  assert.equal(await ui.render().copyMeal(sourceMeal), false);
  assert.equal(ui.requests.length, 1);
  ui.finishRefresh();
  assert.equal(ui.render().busy, false);
});

test("响应丢失后刷新核对只读，重试沿用原餐次和编号", async () => {
  const ui = setup(attempt => {
    if (attempt === 1) throw new Error("响应丢失");
    return saved;
  });
  assert.equal(await ui.render().copyMeal(sourceMeal), false);
  ui.render().refreshToVerify();
  assert.equal(ui.refreshCount, 1);
  ui.finishRefresh();
  assert.equal(ui.render().uncertainAttempt.requestId, ui.requests[0].requestId);
  assert.equal(await ui.render().copyMeal(sourceMeal), false);
  assert.equal(ui.requests.length, 1);
  assert.equal(await ui.render().retryUncertain(), true);
  assert.deepEqual(ui.requests[1], ui.requests[0]);
  assert.equal(ui.render().uncertainAttempt, null);
});
