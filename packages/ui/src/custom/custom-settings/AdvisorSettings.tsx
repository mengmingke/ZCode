import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ADVISOR_COMMITMENT_SESSION_BUDGET_DEFAULT,
  ADVISOR_COMMITMENT_TURN_BUDGET_DEFAULT,
  ADVISOR_DEEP_SESSION_BUDGET_DEFAULT,
  ADVISOR_DEEP_TURN_BUDGET_DEFAULT,
  defaultAdvisorSettings,
  type AdvisorSettings,
  type AdvisorSettingsResult,
  type AdvisorSettingsUpdate,
} from "@zcode/shared";
import { useModelSelectionView, type ModelSelectionState } from "@/hooks/useModelSelectionView.js";
import { resolveModelThoughtOption } from "@/lib/modelThoughtOption.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Switch } from "@/components/ui/switch.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";
import type { customSettingsMessages } from "./messages.js";

type Messages = ReturnType<typeof customSettingsMessages>;

/** 活 catalog 视图类型经 ui hook 的公开导出派生：custom-settings 不直接依赖 services 实现。 */
type ModelSelectionView = Extract<ModelSelectionState, { status: "ready" }>["view"];

const modelKey = (model: { providerId: string; modelId: string }) =>
  `${model.providerId}/${model.modelId}`;

/** 下拉项携带 provider/model，提交时直接还原三元组，不做字符串反解。 */
interface AdvisorModelOption {
  value: string;
  label: string;
  providerId: string;
  modelId: string;
}

/** 主会话模型选择接口（ModelSelectionView）的全部选项，与 composer 模型菜单同一活 catalog（2026-12-05 放开 GLM 系限制）。 */
function advisorCatalogOptions(view: ModelSelectionView): AdvisorModelOption[] {
  return view.providers.flatMap((provider) =>
    provider.models.map((model) => ({
      value: modelKey({ providerId: provider.providerId, modelId: model.modelId }),
      label: model.modelId,
      providerId: provider.providerId,
      modelId: model.modelId,
    })),
  );
}

/**
 * 顾问推理档对齐主会话模型设置（2026-12-05）：档位来自活 catalog 中所选顾问模型的真实
 * optionSpecs.reasoningLevel.values（复用 resolveModelThoughtOption），不再硬编码三档——
 * 硬编码会让用户选到模型不支持的档（如 GLM-5.4 无 medium），core 静默回退被误判为缺陷。
 * catalog 未就绪或模型无档位目录时保留存档值可选，避免下拉空。
 */
function reasoningOptionsForModel(
  view: ModelSelectionView | null,
  model: { providerId: string; modelId: string },
  current: string,
): { value: string; label: string }[] {
  const thought = view
    ? resolveModelThoughtOption({
        modelSelectionView: view,
        providerId: model.providerId,
        modelId: model.modelId,
        currentValue: current,
      })
    : null;
  const options = (thought?.options ?? []).map((option) => ({
    value: option.value,
    label: option.name,
  }));
  return options.some((option) => option.value === current)
    ? options
    : [{ value: current, label: current }, ...options];
}

function readInt(data: FormData, name: string): number | undefined {
  const raw = data.get(name);
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isInteger(value) ? value : undefined;
}

/**
 * 只提交改动过的顶层键；model / fastTier / deepTier / timeoutMs 这类对象键整体替换，不做深合并。
 * 返回 undefined 表示表单数值非法，交给调用方提示。
 */
function getChanges(
  base: AdvisorSettings,
  data: FormData,
  modelOptions: readonly AdvisorModelOption[],
): AdvisorSettingsUpdate | undefined {
  const intervalSteps = readInt(data, "intervalSteps");
  const perTurnBudget = readInt(data, "perTurnBudget");
  const perSessionBudget = readInt(data, "perSessionBudget");
  const cooldownSteps = readInt(data, "cooldownSteps");
  const minNewTokens = readInt(data, "minNewTokens");
  const fastMaxOutputTokens = readInt(data, "fastMaxOutputTokens");
  const deepMaxOutputTokens = readInt(data, "deepMaxOutputTokens");
  const deepPerTurnBudget = readInt(data, "deepPerTurnBudget");
  const deepPerSessionBudget = readInt(data, "deepPerSessionBudget");
  const commitmentTurnBudget = readInt(data, "commitmentTurnBudget");
  const commitmentSessionBudget = readInt(data, "commitmentSessionBudget");
  const timeoutFast = readInt(data, "timeoutFast");
  const timeoutDeep = readInt(data, "timeoutDeep");
  if (
    intervalSteps === undefined ||
    perTurnBudget === undefined ||
    perSessionBudget === undefined ||
    cooldownSteps === undefined ||
    minNewTokens === undefined ||
    fastMaxOutputTokens === undefined ||
    deepMaxOutputTokens === undefined ||
    deepPerTurnBudget === undefined ||
    deepPerSessionBudget === undefined ||
    commitmentTurnBudget === undefined ||
    commitmentSessionBudget === undefined ||
    timeoutFast === undefined ||
    timeoutDeep === undefined ||
    intervalSteps < 1 ||
    perTurnBudget < 1 ||
    perSessionBudget < 1 ||
    cooldownSteps < 0 ||
    minNewTokens < 0 ||
    fastMaxOutputTokens < 1 ||
    deepMaxOutputTokens < 1 ||
    deepPerTurnBudget < 1 ||
    deepPerSessionBudget < 1 ||
    commitmentTurnBudget < 1 ||
    commitmentSessionBudget < 1 ||
    timeoutFast < 1 ||
    timeoutDeep < 1
  ) {
    return undefined;
  }

  const changes: AdvisorSettingsUpdate = {};
  const enabled = data.has("enabled");
  if (enabled !== base.enabled) changes.enabled = enabled;
  if (intervalSteps !== base.intervalSteps) changes.intervalSteps = intervalSteps;
  if (perTurnBudget !== base.perTurnBudget) changes.perTurnBudget = perTurnBudget;
  if (perSessionBudget !== base.perSessionBudget) changes.perSessionBudget = perSessionBudget;
  if (cooldownSteps !== base.cooldownSteps) changes.cooldownSteps = cooldownSteps;
  if (minNewTokens !== base.minNewTokens) changes.minNewTokens = minNewTokens;

  // 顾问模型是完整三元组：换模型时沿用当前推理档，不静默改档。
  // 提交值必须在当前下拉项里：不在即视为未改动，保留存档三元组。
  const selected = modelOptions.find((option) => option.value === data.get("model"));
  const model = selected
    ? {
        providerId: selected.providerId,
        modelId: selected.modelId,
        reasoningLevel: base.model.reasoningLevel,
      }
    : { ...base.model };
  if (model.providerId !== base.model.providerId || model.modelId !== base.model.modelId) {
    changes.model = model;
  }

  const fastReasoningLevel = String(data.get("fastReasoningLevel") ?? base.fastTier.reasoningLevel);
  if (
    fastReasoningLevel !== base.fastTier.reasoningLevel ||
    fastMaxOutputTokens !== base.fastTier.maxOutputTokens
  ) {
    changes.fastTier = { reasoningLevel: fastReasoningLevel, maxOutputTokens: fastMaxOutputTokens };
  }
  const deepReasoningLevel = String(data.get("deepReasoningLevel") ?? base.deepTier.reasoningLevel);
  const baseDeepTurnBudget = base.deepTier.perTurnBudget ?? ADVISOR_DEEP_TURN_BUDGET_DEFAULT;
  const baseDeepSessionBudget =
    base.deepTier.perSessionBudget ?? ADVISOR_DEEP_SESSION_BUDGET_DEFAULT;
  if (
    deepReasoningLevel !== base.deepTier.reasoningLevel ||
    deepMaxOutputTokens !== base.deepTier.maxOutputTokens ||
    deepPerTurnBudget !== baseDeepTurnBudget ||
    deepPerSessionBudget !== baseDeepSessionBudget
  ) {
    changes.deepTier = {
      reasoningLevel: deepReasoningLevel,
      maxOutputTokens: deepMaxOutputTokens,
      perTurnBudget: deepPerTurnBudget,
      perSessionBudget: deepPerSessionBudget,
    };
  }
  if (timeoutFast !== base.timeoutMs.fast || timeoutDeep !== base.timeoutMs.deep) {
    changes.timeoutMs = { fast: timeoutFast, deep: timeoutDeep };
  }
  const baseCommitmentTurn =
    base.commitmentTier.perTurnBudget ?? ADVISOR_COMMITMENT_TURN_BUDGET_DEFAULT;
  const baseCommitmentSession =
    base.commitmentTier.perSessionBudget ?? ADVISOR_COMMITMENT_SESSION_BUDGET_DEFAULT;
  if (
    commitmentTurnBudget !== baseCommitmentTurn ||
    commitmentSessionBudget !== baseCommitmentSession
  ) {
    changes.commitmentTier = {
      perTurnBudget: commitmentTurnBudget,
      perSessionBudget: commitmentSessionBudget,
    };
  }
  return changes;
}

function AdvisorSelect({
  name,
  label,
  value,
  options,
  disabled,
}: {
  name: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
  disabled: boolean;
}) {
  return (
    <SettingsRow
      label={label}
      control={
        <Select name={name} defaultValue={value} disabled={disabled}>
          <SelectTrigger aria-label={label} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  );
}

function AdvisorNumber({
  name,
  label,
  value,
  min,
  disabled,
}: {
  name: string;
  label: string;
  value: number;
  min: number;
  disabled: boolean;
}) {
  return (
    <SettingsRow
      label={label}
      control={
        <Input
          name={name}
          aria-label={label}
          type="number"
          step="1"
          min={min}
          required
          defaultValue={value}
          disabled={disabled}
        />
      }
    />
  );
}

export function AdvisorSettings({
  messages,
  workspacePath,
  workspaceIdentity,
}: {
  messages: Messages;
  /** 主会话模型选择接口的读取目标：设置页当前工作区；为空时下拉只保留存档值。 */
  workspacePath?: string | null;
  workspaceIdentity?: string | null;
}) {
  const { advisorSettings } = usePlatform();
  // 顾问模型清单复用主会话模型选择接口：同一 Host 的活 catalog，自动跟随供应商配置变化。
  const modelSelection = useModelSelectionView(
    workspacePath ?? null,
    undefined,
    workspaceIdentity ?? null,
  );
  const [revision, setRevision] = useState(0);
  const [formRevision, setFormRevision] = useState(0);
  const [result, setResult] = useState<AdvisorSettingsResult>();
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<"saved" | "advisorInvalidInput" | "advisorFailed">();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    const read = advisorSettings?.read() ?? Promise.resolve({ status: "failed" } as const);
    void read.then(
      (value) => {
        if (current) setResult(value);
      },
      () => {
        if (current) setResult({ status: "failed" });
      },
    );
    return () => {
      current = false;
    };
  }, [advisorSettings, revision]);

  const reload = () => {
    setResult(undefined);
    setFeedback(undefined);
    setRevision((previous) => previous + 1);
  };

  // 文件缺失时用默认配置（默认关闭）填表，保存即创建配置文件。
  const base =
    result?.status === "ready"
      ? result.settings
      : result?.status === "missing"
        ? defaultAdvisorSettings
        : undefined;

  const view = modelSelection.state.status === "ready" ? modelSelection.state.view : null;
  const modelOptions = useMemo(() => {
    if (!base) return [];
    const catalog = view ? advisorCatalogOptions(view) : [];
    const currentKey = modelKey(base.model);
    if (catalog.some((option) => option.value === currentKey)) return catalog;
    // 存档值不在清单（清单未就绪或模型已下架）时前置保留，存档三元组永远可选。
    return [
      {
        value: currentKey,
        label: base.model.modelId,
        providerId: base.model.providerId,
        modelId: base.model.modelId,
      },
      ...catalog,
    ];
  }, [base, view]);

  if (!base || !advisorSettings) {
    const status = result?.status;
    const message =
      status === "invalid" ? "advisorInvalid" : status === "failed" ? "advisorFailed" : "loading";
    return (
      <SettingsGroupCard>
        <SettingsRow
          label={<span role="status">{messages[message]}</span>}
          control={
            <Button variant="outline" size="sm" onClick={reload} disabled={!result}>
              {messages.retry}
            </Button>
          }
        />
      </SettingsGroupCard>
    );
  }

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !advisorSettings) return;
    const changes = getChanges(base, new FormData(event.currentTarget), modelOptions);
    if (!changes) {
      setFeedback("advisorInvalidInput");
      return;
    }
    if (!Object.keys(changes).length) return;
    setSaving(true);
    setFeedback(undefined);
    try {
      const value = await advisorSettings.update(changes);
      if (!mountedRef.current) return;
      if (value.status === "ready") {
        setResult(value);
        setFormRevision((previous) => previous + 1);
        setFeedback("saved");
      } else {
        setFeedback(value.status === "invalid" ? "advisorInvalidInput" : "advisorFailed");
      }
    } catch {
      if (!mountedRef.current) return;
      setFeedback("advisorFailed");
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const currentModelKey = modelKey(base.model);

  return (
    <SettingsGroupCard>
      <form key={formRevision} onSubmit={save}>
        {/* 开关必须在 form 内：FormData 只收 form 的后代，而 Radix Switch 不在 form 内时连隐藏
            checkbox 都不渲染（react-switch 用 button.closest("form") 判定 isFormControl），
            data.has("enabled") 会恒为 false —— 那样既永远开不起来，保存其它项时还会把已开启的
            顾问静默关掉（审查缺陷 1）。formRevision 重挂载同时让开关按保存结果回写显示值。 */}
        <SettingsRow
          label={messages.advisorEnabled}
          description={messages.advisorHint}
          control={
            <Switch
              name="enabled"
              aria-label={messages.advisorEnabled}
              defaultChecked={base.enabled}
              disabled={saving}
            />
          }
        />
        <AdvisorSelect
          name="model"
          label={messages.advisorModel}
          value={currentModelKey}
          options={modelOptions}
          disabled={saving}
        />
        <AdvisorNumber
          name="intervalSteps"
          label={messages.advisorIntervalSteps}
          value={base.intervalSteps}
          min={1}
          disabled={saving}
        />
        <AdvisorNumber
          name="perTurnBudget"
          label={messages.advisorPerTurnBudget}
          value={base.perTurnBudget}
          min={1}
          disabled={saving}
        />
        <AdvisorNumber
          name="perSessionBudget"
          label={messages.advisorPerSessionBudget}
          value={base.perSessionBudget}
          min={1}
          disabled={saving}
        />
        <AdvisorNumber
          name="cooldownSteps"
          label={messages.advisorCooldownSteps}
          value={base.cooldownSteps}
          min={0}
          disabled={saving}
        />
        <AdvisorNumber
          name="minNewTokens"
          label={messages.advisorMinNewTokens}
          value={base.minNewTokens}
          min={0}
          disabled={saving}
        />
        <AdvisorSelect
          name="fastReasoningLevel"
          label={messages.advisorFastReasoning}
          value={base.fastTier.reasoningLevel}
          options={reasoningOptionsForModel(view, base.model, base.fastTier.reasoningLevel)}
          disabled={saving}
        />
        <AdvisorNumber
          name="fastMaxOutputTokens"
          label={messages.advisorFastMaxOutput}
          value={base.fastTier.maxOutputTokens}
          min={1}
          disabled={saving}
        />
        <AdvisorSelect
          name="deepReasoningLevel"
          label={messages.advisorDeepReasoning}
          value={base.deepTier.reasoningLevel}
          options={reasoningOptionsForModel(view, base.model, base.deepTier.reasoningLevel)}
          disabled={saving}
        />
        <AdvisorNumber
          name="deepMaxOutputTokens"
          label={messages.advisorDeepMaxOutput}
          value={base.deepTier.maxOutputTokens}
          min={1}
          disabled={saving}
        />
        <AdvisorNumber
          name="deepPerTurnBudget"
          label={messages.advisorDeepPerTurnBudget}
          value={base.deepTier.perTurnBudget ?? ADVISOR_DEEP_TURN_BUDGET_DEFAULT}
          min={1}
          disabled={saving}
        />
        <AdvisorNumber
          name="deepPerSessionBudget"
          label={messages.advisorDeepPerSessionBudget}
          value={base.deepTier.perSessionBudget ?? ADVISOR_DEEP_SESSION_BUDGET_DEFAULT}
          min={1}
          disabled={saving}
        />
        <AdvisorNumber
          name="commitmentTurnBudget"
          label={messages.advisorCommitmentPerTurnBudget}
          value={base.commitmentTier.perTurnBudget ?? ADVISOR_COMMITMENT_TURN_BUDGET_DEFAULT}
          min={1}
          disabled={saving}
        />
        <AdvisorNumber
          name="commitmentSessionBudget"
          label={messages.advisorCommitmentPerSessionBudget}
          value={base.commitmentTier.perSessionBudget ?? ADVISOR_COMMITMENT_SESSION_BUDGET_DEFAULT}
          min={1}
          disabled={saving}
        />
        <AdvisorNumber
          name="timeoutFast"
          label={messages.advisorTimeoutFast}
          value={base.timeoutMs.fast}
          min={1}
          disabled={saving}
        />
        <AdvisorNumber
          name="timeoutDeep"
          label={messages.advisorTimeoutDeep}
          value={base.timeoutMs.deep}
          min={1}
          disabled={saving}
        />
        <SettingsRow
          label={<span role="status">{feedback ? messages[feedback] : ""}</span>}
          control={
            <>
              <Button type="button" variant="outline" size="sm" onClick={reload} disabled={saving}>
                {messages.reload}
              </Button>
              <Button type="submit" size="sm" disabled={saving}>
                {saving ? messages.saving : messages.save}
              </Button>
            </>
          }
        />
      </form>
    </SettingsGroupCard>
  );
}
