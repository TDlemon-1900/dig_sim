import { Bot, Camera, Cog, Cpu } from "lucide-react";
import type { DeviceType } from "@lab/shared";

/**
 * 设备类型图标组件。
 * 用 switch 直接渲染图标，避免在 render 期间动态创建组件（React Compiler 静态检查要求）。
 */
export function DeviceTypeGlyph({
  type,
  className,
}: {
  type: DeviceType | string | null | undefined;
  className?: string;
}) {
  switch (type) {
    case "MOBILE_ROBOT":
      return <Bot aria-hidden className={className} />;
    case "ROBOT_ARM":
      return <Cog aria-hidden className={className} />;
    case "CAMERA":
      return <Camera aria-hidden className={className} />;
    default:
      return <Cpu aria-hidden className={className} />;
  }
}
