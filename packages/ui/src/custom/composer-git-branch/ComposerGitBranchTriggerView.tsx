import React, { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { ChevronDownIcon, GitBranchIcon, LoaderCircle } from "lucide-react";
import type { ComposerGitBranchModel } from "./logic.js";
import type { ComposerGitBranchMessages } from "./messages.js";

export interface ComposerGitBranchTriggerViewProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "children"
> {
  model: ComposerGitBranchModel;
  messages: ComposerGitBranchMessages;
  loading?: boolean;
}

/**
 * 纯展示触发胶囊，只依赖 react 与 lucide-react（custom/tests 与静态预览用 SSR 直接渲染）。
 * 与 ModelStatusBar 胶囊共用 h-7、rounded-full、bg-card 与语义 token，兼容浅色/深色/液态玻璃主题。
 */
export const ComposerGitBranchTriggerView = forwardRef<
  HTMLButtonElement,
  ComposerGitBranchTriggerViewProps
>(function ComposerGitBranchTriggerView(
  { model, messages, loading = false, className, type = "button", ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={messages.triggerAriaLabel}
      data-testid="composer-git-branch-trigger"
      data-branch-detached={model.isDetached ? "true" : undefined}
      data-branch-worktree={model.isWorktree ? "true" : undefined}
      data-branch-running-locked={model.mutationsDisabled ? "true" : undefined}
      className={[
        "inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-full border-[0.5px] border-border bg-card px-2.5 text-ui-caption text-foreground-subtle backdrop-blur-md transition-colors hover:border-border-hover hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border-hover disabled:pointer-events-none disabled:opacity-60",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      {...props}
    >
      <GitBranchIcon
        aria-hidden="true"
        className={[
          "size-3.5 shrink-0",
          model.isDetached ? "text-warning" : "text-foreground-subtle",
        ].join(" ")}
      />
      <span className="min-w-0 truncate text-left text-foreground">{model.branchLabel}</span>
      {model.isWorktree ? (
        <span className="shrink-0 rounded-full bg-tag px-1.5 py-px text-ui-xs text-foreground-subtle @max-[22rem]/composer-footer:hidden">
          {messages.worktreeBadge}
        </span>
      ) : null}
      {loading ? (
        <LoaderCircle
          aria-hidden="true"
          className="size-3 shrink-0 animate-spin text-foreground-subtle"
        />
      ) : (
        <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0 text-foreground-subtle" />
      )}
    </button>
  );
});

/**
 * 输入框下方单行容器：左为 Git 分支胶囊，右为 ModelStatusBar（通过其自身 @container 按剩余宽度收起次要指标）。
 * 容器查询工具类保持完整字面量，确保 Tailwind 生成对应样式。
 */
export function ComposerFooterRowView({ left, right }: { left: ReactNode; right?: ReactNode }) {
  return (
    <div
      className="@container/composer-footer w-full px-2 pb-2 pt-1"
      data-testid="composer-footer-row"
    >
      <div className="flex w-full min-w-0 items-center justify-between gap-x-2 gap-y-1.5 @max-[18rem]/composer-footer:flex-wrap">
        <div className="flex min-w-0 max-w-60 shrink items-center @max-[30rem]/composer-footer:max-w-44 @max-[22rem]/composer-footer:max-w-32 @max-[18rem]/composer-footer:max-w-full">
          {left}
        </div>
        {right ? (
          <div className="flex min-w-0 flex-1 justify-end @max-[18rem]/composer-footer:w-full @max-[18rem]/composer-footer:flex-none">
            {right}
          </div>
        ) : null}
      </div>
    </div>
  );
}
