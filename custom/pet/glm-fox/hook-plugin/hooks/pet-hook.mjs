#!/usr/bin/env node
/**
 * ZCode hook → dsh-pet 工作状态桥。
 * 失败一律静默以 0 退出，避免影响主会话。
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const TERMINAL_KEEP_MS = 60_000;
const WORK_STATUS_PATH = "/dsh-pet-7340/work-status";
const STATE_PATH = "/dsh-pet-7340/state";
const REQUEST_TIMEOUT_MS = 1500;

export function toPetState(event) {
  switch (event?.hook_event_name ?? event?.hookEventName) {
    case "UserPromptSubmit":
      return "thinking";
    case "PreToolUse":
      return (event.tool_name ?? event.toolName) === "AskUserQuestion" ? "waiting" : "working";
    case "PermissionRequest":
      return "waiting";
    case "PostToolUse":
      return "result";
    case "PostToolUseFailure":
      return "error";
    case "Stop":
      return "success";
    default:
      return null;
  }
}

export function readPetRuntime(env = process.env) {
  const home = env.DSH_HOME || join(env.USERPROFILE || env.HOME || homedir(), ".dsh");
  try {
    const { port, token } = JSON.parse(
      readFileSync(join(home, "dsh-pet", "standalone-runtime.json"), "utf8"),
    );
    return Number.isInteger(port) && typeof token === "string" ? { port, token } : null;
  } catch {
    return null;
  }
}

function send(pet, method, path, body) {
  return new Promise((resolve) => {
    const payload = body === undefined ? "" : JSON.stringify(body);
    const req = request(
      {
        host: "127.0.0.1",
        port: pet.port,
        method,
        path,
        headers: {
          "x-dsh-pet-token": pet.token,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(payload),
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error("timeout")));
    req.on("error", () => resolve(null));
    req.end(payload);
  });
}

async function clearLater(pet, delayMs, terminal) {
  await new Promise((resolve) => setTimeout(resolve, delayMs));
  const res = await send(pet, "GET", STATE_PATH);
  if (res?.statusCode !== 200) return;
  const current = JSON.parse(res.body).sections?.workStatus?.data?.state;
  if (current === terminal) await send(pet, "DELETE", WORK_STATUS_PATH);
}

async function readStdin() {
  process.stdin.setEncoding("utf8");
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  return raw;
}

async function main() {
  const [mode, terminal] = process.argv.slice(2);
  const pet = readPetRuntime();
  if (!pet) return;

  if (mode === "--clear-later" && terminal) {
    await clearLater(pet, TERMINAL_KEEP_MS, terminal);
    return;
  }

  let event;
  try {
    event = JSON.parse(await readStdin());
  } catch {
    return;
  }
  const state = toPetState(event);
  if (!state) return;

  await send(pet, "POST", WORK_STATUS_PATH, { state });
  if (state === "success" || state === "error") {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--clear-later", state], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(() => {});
}
