// 安装包版本号 .xm.N 后缀的回归检查。规格见 docs/custom/version-suffix.md。
// 运行：node --import tsx --test custom/tests/version-suffix.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const repoRoot = resolve(import.meta.dirname, "../..");
const read = (relativePath) => readFileSync(resolve(repoRoot, relativePath), "utf8");

test("根 package.json 保持官方纯 semver，appVersion = 官方版本号 + .xm.{N}", async () => {
  const { version } = JSON.parse(read("package.json"));
  assert.match(
    version,
    /^\d+\.\d+\.\d+$/,
    "根 package.json 必须保持官方纯 semver，同步 diff 与更新比较都按官方版本走",
  );

  const { collectBuildMetadata } = await import(
    "../../packages/desktop/scripts/build-metadata.mjs"
  );
  const { CUSTOM_RELEASE_NUMBER } = await import(
    "../../packages/desktop/scripts/custom-product-name.mjs"
  );
  assert.equal(
    collectBuildMetadata().appVersion,
    `${version}.xm.${CUSTOM_RELEASE_NUMBER}`,
  );
});

test("接缝带标记且只有一处拼接，minCompatibleVersion 保持官方值", async () => {
  const source = read("packages/desktop/scripts/build-metadata.mjs");
  const count = (text) => (text.match(/\[custom\] version-suffix/g) ?? []).length;
  assert.equal(count(source), 2, "version-suffix 接缝标记应恰好 2 处（import + 拼接处）");

  const { collectBuildMetadata } = await import(
    "../../packages/desktop/scripts/build-metadata.mjs"
  );
  const { version } = JSON.parse(read("package.json"));
  assert.equal(collectBuildMetadata().minCompatibleVersion, version);
});
