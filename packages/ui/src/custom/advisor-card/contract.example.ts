import type { AdvisorStatusCapsuleProps } from "./contract.js";

/**
 * 调用方必须提供的一组属性。在 SessionPane 的胶囊行（statusCapsules）里：
 * `<AdvisorStatusCapsule advisor={snapshot?.advisor} locale={locale} />`。
 * `advisor` 缺席（顾问默认关闭）或没有咨询记录时组件不渲染。
 */
export const exampleAdvisorStatusCapsuleProps: AdvisorStatusCapsuleProps = {
  advisor: {
    lastSequence: 2,
    consults: [
      {
        consultId: "consult-1",
        trigger: "step",
        tier: "fast",
        state: "approved",
        sequence: 2,
      },
    ],
  },
  locale: "zh-CN",
};
