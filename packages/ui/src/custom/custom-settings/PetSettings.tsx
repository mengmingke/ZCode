import { useEffect, useState, type FormEvent } from "react";
import {
  PET_CORNERS,
  PET_DISPLAYS,
  PET_FONT_FAMILIES,
  PET_FONT_SIZE_MAX,
  PET_FONT_SIZE_MIN,
  type DesktopPetGlobals,
  type DesktopPetScopeResult,
  type DesktopPetSettings,
  type DesktopPetSettingsResult,
  type DesktopPetUpdate,
} from "@zcode/shared";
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
import { Textarea } from "@/components/ui/textarea.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";
import type { customSettingsMessages } from "./messages.js";

type Messages = ReturnType<typeof customSettingsMessages>;

/** 字体预设 id → 文案键（按 PET_FONT_FAMILIES 穷举，缺一个就编译不过）。 */
const FONT_LABEL_KEYS = {
  candy: "fontCandy",
  yahei: "fontYahei",
  youyuan: "fontYouyuan",
  kaiti: "fontKaiti",
  simsun: "fontSimsun",
  comic: "fontComic",
  system: "fontSystem",
} as const satisfies Record<(typeof PET_FONT_FAMILIES)[number], keyof Messages>;

type FormDiff = {
  changes: DesktopPetUpdate["changes"];
  globals: DesktopPetUpdate["globals"];
};

function numberField(data: FormData, name: string): number | undefined {
  const raw = data.get(name);
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

function textField(data: FormData, name: string): string {
  const raw = data.get(name);
  return typeof raw === "string" ? raw.trim() : "";
}

/** 表单 → 本次要提交的差异（只带改动项；physics / font 一旦改动就整段提交）。 */
function getDiff(pet: DesktopPetSettings, globals: DesktopPetGlobals, data: FormData): FormDiff {
  const size = numberField(data, "size");
  const marginX = numberField(data, "marginX");
  const marginY = numberField(data, "marginY");
  const corner = PET_CORNERS.find((option) => option === data.get("corner"));
  const display = PET_DISPLAYS.find((option) => option === data.get("display"));
  const fixedEnabled = data.has("fixed");
  const workStatusEnabled = data.has("workStatus");
  const whisperEnabled = data.has("whisper");
  const name = textField(data, "name");
  const persona = textField(data, "persona");
  const position = {
    ...(corner && corner !== pet.position.corner ? { corner } : {}),
    ...(marginX !== undefined && marginX !== pet.position.marginX ? { marginX } : {}),
    ...(marginY !== undefined && marginY !== pet.position.marginY ? { marginY } : {}),
  };
  const changes: DesktopPetUpdate["changes"] = {
    ...(size !== undefined && size !== pet.size ? { size } : {}),
    ...(display && display !== pet.display ? { display } : {}),
    ...(fixedEnabled !== pet.fixedEnabled ? { fixedEnabled } : {}),
    ...(workStatusEnabled !== pet.workStatusEnabled ? { workStatusEnabled } : {}),
    ...(whisperEnabled !== pet.whisperEnabled ? { whisperEnabled } : {}),
    ...(name && name !== pet.name ? { name } : {}),
    // 空串 = 清除实例级人设（回落条目级）；原本人设为空且没填 = 不改动。
    ...(persona !== (pet.whisperPrompt ?? "")
      ? { whisperPrompt: persona === "" ? null : persona }
      : {}),
    ...(Object.keys(position).length ? { position } : {}),
  };

  const notificationsEnabled = data.has("notifications");
  const confineToScreen = data.has("confineToScreen");
  const physics = {
    gravity: numberField(data, "gravity") ?? globals.physics.gravity,
    restitution: numberField(data, "restitution") ?? globals.physics.restitution,
    groundFriction: numberField(data, "groundFriction") ?? globals.physics.groundFriction,
    ceilingBounce: data.has("ceilingBounce"),
    throwPower: numberField(data, "throwPower") ?? globals.physics.throwPower,
    petCollision: data.has("petCollision"),
  };
  const font = {
    family:
      PET_FONT_FAMILIES.find((option) => option === data.get("fontFamily")) ?? globals.font.family,
    size: numberField(data, "fontSize") ?? globals.font.size,
    followPet: data.has("followPet"),
  };
  const physicsChanged = (Object.keys(physics) as Array<keyof typeof physics>).some(
    (key) => physics[key] !== globals.physics[key],
  );
  const fontChanged = (Object.keys(font) as Array<keyof typeof font>).some(
    (key) => font[key] !== globals.font[key],
  );
  const globalsDiff = {
    ...(notificationsEnabled !== globals.notificationsEnabled ? { notificationsEnabled } : {}),
    ...(confineToScreen !== globals.confineToScreen ? { confineToScreen } : {}),
    ...(physicsChanged ? { physics } : {}),
    ...(fontChanged ? { font } : {}),
  };
  return {
    changes,
    globals: Object.keys(globalsDiff).length ? globalsDiff : undefined,
  };
}

function PetChoice({
  name,
  label,
  value,
  options,
  onValueChange,
  disabled,
}: {
  name?: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onValueChange?: (value: string) => void;
  disabled: boolean;
}) {
  return (
    <SettingsRow
      label={label}
      control={
        <Select
          name={name}
          defaultValue={name ? value : undefined}
          value={name ? undefined : value}
          onValueChange={onValueChange}
          disabled={disabled}
        >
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

function SectionTitle({ children }: { children: string }) {
  return (
    <SettingsRow
      label={<span className="text-muted-foreground text-xs font-medium">{children}</span>}
      control={null}
    />
  );
}

export function PetSettings({ messages }: { messages: Messages }) {
  const { petSettings } = usePlatform();
  const [revision, setRevision] = useState(0);
  const [formRevision, setFormRevision] = useState(0);
  const [result, setResult] = useState<DesktopPetSettingsResult>();
  const [selectedId, selectPet] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [feedback, setFeedback] = useState<
    "saved" | "unavailable" | "invalidConfig" | "failed" | "launchFailed"
  >();
  const [scope, setScope] = useState<DesktopPetScopeResult>();
  const [scopeSaving, setScopeSaving] = useState(false);
  const [scopeFeedback, setScopeFeedback] = useState<"scopeSaved" | "scopeFailed">();

  useEffect(() => {
    let current = true;
    const read = petSettings?.read() ?? Promise.resolve({ status: "unavailable" } as const);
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
  }, [petSettings, revision]);

  // 显示范围归 pet-overlay 所有；这里只读当前值，开关切换立即生效（不进表单提交）。
  useEffect(() => {
    let current = true;
    const read = petSettings?.readScope() ?? Promise.resolve({ status: "unavailable" } as const);
    void read.then(
      (value) => {
        if (current) setScope(value);
      },
      () => {
        if (current) setScope({ status: "failed" });
      },
    );
    return () => {
      current = false;
    };
  }, [petSettings, revision]);

  const reload = () => {
    setResult(undefined);
    setFeedback(undefined);
    setScopeFeedback(undefined);
    setRevision(revision + 1);
  };

  const launch = async () => {
    if (!petSettings || launching) return;
    setLaunching(true);
    setFeedback(undefined);
    try {
      const value = await petSettings.launch();
      if (value.status === "ready") {
        setRevision(revision + 1);
      } else {
        setFeedback("launchFailed");
      }
    } catch {
      setFeedback("launchFailed");
    } finally {
      setLaunching(false);
    }
  };

  const applyScope = async (appOnly: boolean) => {
    if (!petSettings || scopeSaving) return;
    setScopeSaving(true);
    setScopeFeedback(undefined);
    try {
      const value = await petSettings.updateScope({ appOnly });
      setScope(value);
      setScopeFeedback(value.status === "ready" ? "scopeSaved" : "scopeFailed");
    } catch {
      setScopeFeedback("scopeFailed");
    } finally {
      setScopeSaving(false);
    }
  };

  const pet =
    result?.status === "ready"
      ? (result.pets.find(({ id }) => id === selectedId) ??
        result.pets.find(({ display }) => display !== "none") ??
        result.pets[0])
      : undefined;
  if (result?.status !== "ready" || !petSettings || !pet) {
    const status = result?.status;
    const message =
      status === "invalid-config"
        ? "invalidConfig"
        : status === "ready"
          ? "unavailable"
          : (status ?? "loading");
    // 桌宠没起来（unavailable/failed）时给一个启动入口；配置损坏时启动无益，只留重试。
    const canLaunch = status === "unavailable" || status === "failed";
    return (
      <SettingsGroupCard>
        <SettingsRow
          label={
            <span role="status">
              {messages[message]}
              {feedback === "launchFailed" ? ` ${messages.launchFailed}` : ""}
            </span>
          }
          control={
            <>
              {canLaunch ? (
                <Button size="sm" onClick={launch} disabled={launching || !result}>
                  {launching ? messages.launching : messages.launch}
                </Button>
              ) : null}
              <Button variant="outline" size="sm" onClick={reload} disabled={!result || launching}>
                {messages.retry}
              </Button>
            </>
          }
        />
      </SettingsGroupCard>
    );
  }

  const globals = result.globals;
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !petSettings) return;
    const { changes, globals: globalsDiff } = getDiff(
      pet,
      globals,
      new FormData(event.currentTarget),
    );
    if (!Object.keys(changes).length && !globalsDiff) return;
    setSaving(true);
    setFeedback(undefined);
    try {
      const value = await petSettings.update({ id: pet.id, changes, globals: globalsDiff });
      if (value.status === "ready") {
        setResult(value);
        setFormRevision((previous) => previous + 1);
        setFeedback("saved");
      } else {
        setFeedback(value.status === "invalid-config" ? "invalidConfig" : value.status);
      }
    } catch {
      setFeedback("failed");
    } finally {
      setSaving(false);
    }
  };

  const scopeReady = scope?.status === "ready";

  return (
    <SettingsGroupCard>
      {result.pets.length > 1 && (
        <PetChoice
          label={messages.pet}
          value={pet.id}
          options={result.pets.map(({ id, name }) => ({ value: id, label: name }))}
          disabled={saving}
          onValueChange={(id) => {
            selectPet(id);
            setFeedback(undefined);
          }}
        />
      )}
      <SettingsRow
        label={<span className="text-muted-foreground text-xs">{messages.maidHint}</span>}
        control={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void petSettings?.openMaidGuide()}
            >
              {messages.maidGuideBtn}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void petSettings?.openConfigDir()}
            >
              {messages.maidConfigDirBtn}
            </Button>
          </>
        }
      />
      <SettingsRow
        label={messages.appOnly}
        description={
          <span role="status">
            {scopeReady ? messages.appOnlyHint : messages.scopeUnavailable}
            {scopeFeedback ? ` ${messages[scopeFeedback]}` : ""}
          </span>
        }
        control={
          <Switch
            aria-label={messages.appOnly}
            checked={scopeReady ? scope.scope.appOnly : false}
            disabled={!scopeReady || scopeSaving || saving}
            onCheckedChange={(value) => void applyScope(value)}
          />
        }
      />
      <form key={`${pet.id}:${formRevision}`} onSubmit={save}>
        <SectionTitle>{messages.petSection}</SectionTitle>
        <SettingsRow
          label={messages.name}
          control={
            <Input
              name="name"
              aria-label={messages.name}
              type="text"
              required
              maxLength={64}
              defaultValue={pet.name}
              disabled={saving}
            />
          }
        />
        {(
          [
            ["size", pet.size, 1],
            ["marginX", pet.position.marginX, undefined],
            ["marginY", pet.position.marginY, undefined],
          ] as const
        ).map(([name, value, min]) => (
          <SettingsRow
            key={name}
            label={messages[name]}
            control={
              <Input
                name={name}
                aria-label={messages[name]}
                type="number"
                step="any"
                min={min}
                required
                defaultValue={value}
                disabled={saving}
              />
            }
          />
        ))}
        <PetChoice
          name="corner"
          label={messages.corner}
          value={pet.position.corner}
          options={PET_CORNERS.map((value) => ({ value, label: messages[value] }))}
          disabled={saving}
        />
        <PetChoice
          name="display"
          label={messages.display}
          value={pet.display}
          options={PET_DISPLAYS.map((value) => ({ value, label: messages[value] }))}
          disabled={saving}
        />
        {(
          [
            ["fixed", pet.fixedEnabled],
            ["workStatus", pet.workStatusEnabled],
            ["whisper", pet.whisperEnabled],
          ] as const
        ).map(([name, checked]) => (
          <SettingsRow
            key={name}
            label={messages[name]}
            control={
              <Switch
                name={name}
                aria-label={messages[name]}
                defaultChecked={checked}
                disabled={saving}
              />
            }
          />
        ))}
        <SettingsRow
          label={messages.persona}
          description={messages.personaHint}
          control={null}
          detail={
            <Textarea
              name="persona"
              aria-label={messages.persona}
              defaultValue={pet.whisperPrompt ?? ""}
              disabled={saving}
            />
          }
        />
        <SectionTitle>{messages.globalSection}</SectionTitle>
        {(
          [
            ["notifications", globals.notificationsEnabled],
            ["confineToScreen", globals.confineToScreen],
            ["ceilingBounce", globals.physics.ceilingBounce],
            ["petCollision", globals.physics.petCollision],
          ] as const
        ).map(([name, checked]) => (
          <SettingsRow
            key={name}
            label={messages[name]}
            control={
              <Switch
                name={name}
                aria-label={messages[name]}
                defaultChecked={checked}
                disabled={saving}
              />
            }
          />
        ))}
        {(
          [
            ["gravity", globals.physics.gravity, 0, undefined],
            ["restitution", globals.physics.restitution, 0, 1],
            ["groundFriction", globals.physics.groundFriction, 0, undefined],
            ["throwPower", globals.physics.throwPower, 0.01, undefined],
            ["fontSize", globals.font.size, PET_FONT_SIZE_MIN, PET_FONT_SIZE_MAX],
          ] as const
        ).map(([name, value, min, max]) => (
          <SettingsRow
            key={name}
            label={messages[name]}
            control={
              <Input
                name={name}
                aria-label={messages[name]}
                type="number"
                step="any"
                min={min}
                max={max}
                required
                defaultValue={value}
                disabled={saving}
              />
            }
          />
        ))}
        <PetChoice
          name="fontFamily"
          label={messages.fontFamily}
          value={globals.font.family}
          options={PET_FONT_FAMILIES.map((value) => ({
            value,
            label: messages[FONT_LABEL_KEYS[value]],
          }))}
          disabled={saving}
        />
        <SettingsRow
          label={messages.followPet}
          control={
            <Switch
              name="followPet"
              aria-label={messages.followPet}
              defaultChecked={globals.font.followPet}
              disabled={saving}
            />
          }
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
