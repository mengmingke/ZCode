import { useEffect, useState, type FormEvent } from "react";
import {
  PET_CORNERS,
  PET_DISPLAYS,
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
import { usePlatform } from "@/hooks/usePlatform.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";
import type { customSettingsMessages } from "./messages.js";

type Messages = ReturnType<typeof customSettingsMessages>;

function getChanges(pet: DesktopPetSettings, data: FormData): DesktopPetUpdate["changes"] {
  const size = Number(data.get("size"));
  const marginX = Number(data.get("marginX"));
  const marginY = Number(data.get("marginY"));
  const corner = PET_CORNERS.find((option) => option === data.get("corner"));
  const display = PET_DISPLAYS.find((option) => option === data.get("display"));
  const fixedEnabled = data.has("fixed");
  const workStatusEnabled = data.has("workStatus");
  const position = {
    ...(corner && corner !== pet.position.corner ? { corner } : {}),
    ...(marginX !== pet.position.marginX ? { marginX } : {}),
    ...(marginY !== pet.position.marginY ? { marginY } : {}),
  };
  return {
    ...(size !== pet.size ? { size } : {}),
    ...(display && display !== pet.display ? { display } : {}),
    ...(fixedEnabled !== pet.fixedEnabled ? { fixedEnabled } : {}),
    ...(workStatusEnabled !== pet.workStatusEnabled ? { workStatusEnabled } : {}),
    ...(Object.keys(position).length ? { position } : {}),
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

  const reload = () => {
    setResult(undefined);
    setFeedback(undefined);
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

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !petSettings) return;
    const changes = getChanges(pet, new FormData(event.currentTarget));
    if (!Object.keys(changes).length) return;
    setSaving(true);
    setFeedback(undefined);
    try {
      const value = await petSettings.update({ id: pet.id, changes });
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
      <form key={`${pet.id}:${formRevision}`} onSubmit={save}>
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
        <SettingsRow
          label={messages.fixed}
          control={
            <Switch
              name="fixed"
              aria-label={messages.fixed}
              defaultChecked={pet.fixedEnabled}
              disabled={saving}
            />
          }
        />
        <SettingsRow
          label={messages.workStatus}
          control={
            <Switch
              name="workStatus"
              aria-label={messages.workStatus}
              defaultChecked={pet.workStatusEnabled}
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
