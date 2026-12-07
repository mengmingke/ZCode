import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const repo = fileURLToPath(new URL("../../../", import.meta.url));

// 只挂载真实弹层内容，不启动宿主；未挂载的胶囊外壳是唯一替身。
const fixture = `
  import { createElement } from 'react';
  import { createRoot } from 'react-dom/client';
  import { AdvisorConsultDetails } from '@/custom/advisor-card/AdvisorStatusCapsule.js';
  import { buildAdvisorCardModel } from '@/custom/advisor-card/advisorCardJoin.js';
  import { getAdvisorCardMessages } from '@/custom/advisor-card/messages.js';
  const root = createRoot(document.body.appendChild(document.createElement('main')));
  window.showConsults = consults => root.render(createElement(AdvisorConsultDetails, {
    messages: getAdvisorCardMessages('zh-CN'), model: buildAdvisorCardModel({ consults }),
  }));
`;

const consult = (sequence, trigger) => ({
  consultId: `id-${sequence}`,
  sequence,
  trigger,
  tier: "fast",
  state: "approved",
  adviceText: `建议 ${sequence}`,
  reasoningText: `思考 ${sequence}`,
});

test("展开历史后思考仍收起；键盘切换相互独立，下一次最新咨询不继承展开状态", async (t) => {
  const bundle = await build({
    absWorkingDir: repo,
    stdin: { contents: fixture, resolveDir: repo },
    tsconfig: "packages/ui/tsconfig.json",
    alias: {
      "@/v4/ConversationStatusPanel.js":
        "data:text/javascript,export const StatusCapsule=undefined",
    },
    bundle: true,
    write: false,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const browser = await chromium.launch(
    process.env.CHROMIUM_PATH
      ? { executablePath: process.env.CHROMIUM_PATH }
      : { channel: process.platform === "win32" ? "msedge" : undefined },
  );
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const rows = [consult(1, "step"), consult(3, "active"), consult(2, "tool")];
  const show = (entries) => page.evaluate((data) => window.showConsults(data), entries);
  const text = (name) => page.getByText(name, { exact: true });
  await show(rows);
  await text("建议 3").waitFor();

  const latest = page.getByTestId("advisor-card-reasoning").getByRole("button");
  const history = page.getByRole("listitem").first();
  const summary = history.getByRole("button", { name: /工具级/ });
  assert.equal(await latest.getAttribute("aria-expanded"), "false");
  assert.equal(await summary.getAttribute("aria-expanded"), "false");
  await summary.press("Enter");
  await text("建议 2").waitFor();
  const thought = history.getByRole("button", { name: "顾问思考" });
  assert.equal(await thought.getAttribute("aria-expanded"), "false");
  assert.equal(await text("思考 2").isVisible(), false);
  await thought.press("Space");
  await text("思考 2").waitFor();
  assert.equal(await latest.getAttribute("aria-expanded"), "false");
  await latest.press("Enter");
  await text("思考 3").waitFor();
  await thought.press("Space");
  await text("思考 2").waitFor({ state: "hidden" });
  assert.ok(await text("思考 3").isVisible());

  await show([...rows, consult(4, "stop")]);
  await text("建议 4").waitFor();
  assert.equal(await latest.getAttribute("aria-expanded"), "false");
  assert.equal(await text("思考 4").isVisible(), false);
});
