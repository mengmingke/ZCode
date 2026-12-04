/**
 * pet-overlay 标准调用示例：agent 靠模仿写代码，这里放的就是该模仿的那份。
 */
import { createPetOverlay, registerPetOverlayIpc, registerPetOverlayProtocol } from "./index.js";

export function examplePetOverlay(logger: {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}): void {
  // app ready 前：注册 bridge 特权 scheme。
  registerPetOverlayProtocol();
  const controller = createPetOverlay(logger);
  registerPetOverlayIpc(controller);
  // app ready 后：部署素材 + 拉起 host + 建透明窗。
  void controller.start();
  // app 退出时：关停 host 与窗口。
  // void controller.stop();
}
