"use client";

import type { KeyboardEvent, MouseEvent } from "react";
import {
  DEVICE_AVAILABILITY_META,
  DEVICE_CONNECTIVITY_META,
  type DeviceAvailability,
  type DeviceType,
  type ResourceStatus,
  type TwinDeviceDTO,
  type TwinMapDTO,
} from "@lab/shared";
import { resourceStatusColor, resourceStatusStyle } from "@/lib/status";

/* -------------------------------------------------------------------------- */
/* 颜色与工具                                                                  */
/* -------------------------------------------------------------------------- */

const AVAILABILITY_RING: Record<DeviceAvailability, string> = {
  AVAILABLE: "#3fbf8a",
  OCCUPIED: "#2dd4bf",
  MAINTENANCE: "#f0b34a",
  DISABLED: "#8a9a93",
};

const MONO_FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

function truncateLabel(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(1, max - 1))}…`;
}

function deviceAriaLabel(device: TwinDeviceDTO): string {
  const availability = DEVICE_AVAILABILITY_META[device.status]?.label ?? device.status;
  const connectivity = DEVICE_CONNECTIVITY_META[device.connectivity]?.label ?? device.connectivity;
  return `设备 ${device.name}（${device.code}），${availability}，${connectivity}${
    device.currentApplicationCode ? `，当前实验 ${device.currentApplicationCode}` : ""
  }`;
}

/* -------------------------------------------------------------------------- */
/* 设备类型图标（纯 SVG 自绘，随地图缩放）                                     */
/* -------------------------------------------------------------------------- */

function DeviceGlyph({ type, color }: { type: DeviceType | string; color: string }) {
  const stroke = {
    stroke: color,
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    fill: "none",
  };

  switch (type) {
    case "MOBILE_ROBOT":
      return (
        <g>
          <rect x={-9} y={-6.5} width={18} height={11.5} rx={3.6} {...stroke} />
          <path d="M-5.5 5v3.4M5.5 5v3.4" {...stroke} />
          <circle cx={-3} cy={-0.8} r={1.6} fill={color} />
          <circle cx={3} cy={-0.8} r={1.6} fill={color} />
          <path d="M0 -6.5v-3.2" {...stroke} />
          <circle cx={0} cy={-10.6} r={1.5} fill={color} />
        </g>
      );
    case "ROBOT_ARM":
      return (
        <g>
          <path d="M-8.5 9.5h9" {...stroke} />
          <path d="M-4 9.5V4.2l7.4-6.4 4.2 4.2" {...stroke} />
          <path d="M7.6 -2.2 10.4 -5M7.6 -2.2 5.2 -4.8" {...stroke} />
          <circle cx={-4} cy={4.2} r={1.7} fill={color} />
          <circle cx={3.4} cy={-2.2} r={1.7} fill={color} />
        </g>
      );
    case "CAMERA":
      return (
        <g>
          <rect x={-9} y={-4.6} width={18} height={12} rx={3.2} {...stroke} />
          <circle cx={0} cy={1.4} r={4.2} {...stroke} />
          <circle cx={0} cy={1.4} r={1.5} fill={color} />
          <path d="M-4.4 -4.6 -2.6 -7.8h5.2l1.8 3.2" {...stroke} />
        </g>
      );
    default:
      return (
        <g>
          <rect x={-7} y={-7} width={14} height={14} rx={3.2} {...stroke} />
          <path d="M-3 -3h6v6h-6z" {...stroke} />
          <path d="M0 -9.4v2.4M0 7v2.4M-9.4 0h2.4M7 0h2.4" {...stroke} />
        </g>
      );
  }
}

/* -------------------------------------------------------------------------- */
/* 工位 / 共享区域                                                             */
/* -------------------------------------------------------------------------- */

function ResourceBlock({
  kind,
  name,
  code,
  status,
  x,
  y,
  width,
  height,
  applicationCode,
  matched,
  unit,
}: {
  kind: "station" | "region";
  name: string;
  code: string;
  status: ResourceStatus | string;
  x: number;
  y: number;
  width: number;
  height: number;
  applicationCode: string | null;
  matched: boolean;
  unit: number;
}) {
  const color = resourceStatusColor(status);
  const style = resourceStatusStyle(status);
  const held = status === "HELD";
  const rx = (kind === "region" ? 18 : 12) * unit;
  const pad = 16 * unit;

  return (
    <g>
      <rect
        x={x}
        y={y}
        width={width}
        height={height}
        rx={rx}
        fill={color}
        fillOpacity={held ? 0.16 : 0.1}
        stroke={color}
        strokeOpacity={matched ? 1 : 0.72}
        strokeWidth={matched ? 2.6 : 1.5}
        strokeDasharray={kind === "region" ? "8 6" : undefined}
      />
      {held ? (
        <rect
          x={x}
          y={y}
          width={width}
          height={height}
          rx={rx}
          fill="url(#twin-hatch)"
          opacity={0.42}
        />
      ) : null}
      {matched ? (
        <rect
          x={x - 4 * unit}
          y={y - 4 * unit}
          width={width + 8 * unit}
          height={height + 8 * unit}
          rx={rx + 4 * unit}
          fill="none"
          stroke="#7ee7d8"
          strokeOpacity={0.55}
          strokeWidth={1.4}
          strokeDasharray="4 5"
        />
      ) : null}

      {/* 状态点 + 名称 + 编号（同一条文本流，避免与内部设备标签重叠） */}
      <circle cx={x + pad + 3 * unit} cy={y + 20 * unit} r={4 * unit} fill={color} />
      <text
        x={x + pad + 13 * unit}
        y={y + 24.5 * unit}
        fill="#f2fbf8"
        fontSize={13 * unit}
        fontWeight={600}
        paintOrder="stroke"
        stroke="#0a1512"
        strokeWidth={2.4 * unit}
        strokeLinejoin="round"
      >
        {truncateLabel(name, kind === "region" ? 11 : 10)}
        <tspan
          dx={7 * unit}
          fill="rgba(255,255,255,0.38)"
          fontSize={9 * unit}
          fontFamily={MONO_FONT}
          fontWeight={400}
          stroke="none"
        >
          {code}
        </tspan>
      </text>

      {/* 状态 + 当前关联实验（放在第二行，避开底部设备标签） */}
      <text x={x + pad} y={y + 42 * unit} fill={color} fontSize={10 * unit} fontWeight={600}>
        {style.label}
        {applicationCode ? (
          <tspan
            dx={8 * unit}
            fill="#9beade"
            fontSize={9.5 * unit}
            fontFamily={MONO_FONT}
            fontWeight={500}
          >
            {applicationCode}
          </tspan>
        ) : null}
      </text>
    </g>
  );
}

/* -------------------------------------------------------------------------- */
/* 设备标记                                                                    */
/* -------------------------------------------------------------------------- */

function DeviceMarker({
  device,
  selected,
  unit,
  mapWidth,
  mapHeight,
  onSelect,
}: {
  device: TwinDeviceDTO;
  selected: boolean;
  unit: number;
  mapWidth: number;
  mapHeight: number;
  onSelect: (id: string) => void;
}) {
  const radius = 24 * unit;
  // 容错：未配置坐标（0,0）或贴边的设备仍保证标记与标签落在画布内
  const labelSpace = Math.min(84 * unit, 88);
  const cx = Math.min(Math.max(device.x, radius + 18 * unit), mapWidth - radius - 18 * unit);
  const cy = Math.min(
    Math.max(device.y, radius + 44 * unit),
    mapHeight - radius - labelSpace,
  );
  const online = device.connectivity === "ONLINE";
  const lost = device.connectivity === "LOST";
  const ring = lost ? "#f87171" : (AVAILABILITY_RING[device.status] ?? "#8a9a93");
  const glyphColor = online ? "#e8f8f4" : "#a9b8b3";
  const opacity = selected ? 1 : lost ? 1 : online ? 1 : 0.56;
  const showAppCode = Boolean(
    device.currentApplicationCode && (selected || device.status === "OCCUPIED"),
  );
  const nameFill = selected ? "#ffffff" : online ? "#eef9f6" : "#c4d0cc";
  const appCode = device.currentApplicationCode ?? "";
  const chipWidth = Math.max(58 * unit, appCode.length * 6 * unit + 16 * unit);

  const handleKeyDown = (event: KeyboardEvent<SVGGElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      onSelect(device.id);
    }
  };

  const handleClick = (event: MouseEvent<SVGGElement>) => {
    event.stopPropagation();
    onSelect(device.id);
  };

  return (
    <g
      transform={`translate(${cx}, ${cy})`}
      style={{ transition: "transform 900ms linear, opacity 250ms ease" }}
      opacity={opacity}
      role="button"
      tabIndex={0}
      aria-label={deviceAriaLabel(device)}
      aria-pressed={selected}
      className="group cursor-pointer focus:outline-none"
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      {/* 失联脉冲环 */}
      {lost ? (
        <>
          <circle
            r={radius + 10 * unit}
            fill="none"
            stroke="#f87171"
            strokeOpacity={0.8}
            strokeWidth={2 * unit}
            className="twin-ping"
          />
          <circle
            r={radius + 5 * unit}
            fill="none"
            stroke="#f87171"
            strokeOpacity={0.35}
            strokeWidth={1.4 * unit}
          />
        </>
      ) : null}

      {/* 选中 / 悬停环 */}
      {selected ? (
        <>
          <circle r={radius + 13 * unit} fill="rgba(95,214,197,0.13)" />
          <circle
            r={radius + 6 * unit}
            fill="none"
            stroke="#7ee7d8"
            strokeWidth={2.4 * unit}
          />
        </>
      ) : (
        <circle
          r={radius + 5 * unit}
          fill="rgba(255,255,255,0.06)"
          className="opacity-0 transition-opacity duration-150 group-hover:opacity-100"
        />
      )}

      {/* 主体 */}
      <circle
        r={radius}
        fill={selected ? "#12332d" : "#0f231f"}
        stroke={ring}
        strokeWidth={3 * unit}
      />
      {!online && !lost ? (
        <circle
          r={radius - 5 * unit}
          fill="none"
          stroke="rgba(255,255,255,0.14)"
          strokeWidth={1}
          strokeDasharray="3 3"
        />
      ) : null}
      <g transform={`scale(${0.96 * unit})`}>
        <DeviceGlyph type={device.type} color={glyphColor} />
      </g>

      {/* 选中角标 */}
      {selected ? (
        <circle
          cx={radius * 0.72}
          cy={-radius * 0.72}
          r={5 * unit}
          fill="#7ee7d8"
          stroke="#0b1613"
          strokeWidth={2 * unit}
        />
      ) : null}

      {/* 失联警示角标 */}
      {lost ? (
        <g transform={`translate(${radius * 0.78}, ${-radius * 0.78})`}>
          <circle r={8.5 * unit} fill="#ef4444" stroke="#0b1613" strokeWidth={2 * unit} />
          <text
            textAnchor="middle"
            y={3.4 * unit}
            fontSize={10 * unit}
            fontWeight={700}
            fill="#ffffff"
            fontFamily={MONO_FONT}
          >
            !
          </text>
        </g>
      ) : null}

      {/* 名称 / 编号 */}
      <text
        x={0}
        y={radius + 17 * unit}
        textAnchor="middle"
        fill={nameFill}
        fontSize={13 * unit}
        fontWeight={selected ? 700 : 600}
        paintOrder="stroke"
        stroke="#0a1512"
        strokeWidth={3 * unit}
        strokeLinejoin="round"
      >
        {truncateLabel(device.name, 11)}
      </text>
      <text
        x={0}
        y={radius + 30 * unit}
        textAnchor="middle"
        fill={online ? "rgba(218,236,231,0.55)" : "rgba(196,208,204,0.5)"}
        fontSize={9.5 * unit}
        fontFamily={MONO_FONT}
        paintOrder="stroke"
        stroke="#0a1512"
        strokeWidth={2.4 * unit}
        strokeLinejoin="round"
      >
        {device.code}
      </text>

      {/* 当前任务（选中 / 占用时展示） */}
      {showAppCode && appCode ? (
        <g transform={`translate(${-chipWidth / 2}, ${radius + 36 * unit})`}>
          <rect
            width={chipWidth}
            height={17 * unit}
            rx={8.5 * unit}
            fill="rgba(45,212,191,0.16)"
            stroke="rgba(95,214,197,0.42)"
            strokeWidth={0.8}
          />
          <text
            x={chipWidth / 2}
            y={11.6 * unit}
            textAnchor="middle"
            fill="#9beade"
            fontSize={9 * unit}
            fontFamily={MONO_FONT}
          >
            {appCode}
          </text>
        </g>
      ) : null}
    </g>
  );
}

/* -------------------------------------------------------------------------- */
/* 地图主体                                                                    */
/* -------------------------------------------------------------------------- */

export interface TwinMapSvgProps {
  data: TwinMapDTO;
  selectedDeviceId: string | null;
  onSelectDevice: (id: string | null) => void;
}

export function TwinMapSvg({ data, selectedDeviceId, onSelectDevice }: TwinMapSvgProps) {
  const width = Math.max(480, data.layout.width || 1000);
  const height = Math.max(300, data.layout.height || 620);
  const unit = Math.max(0.74, Math.min(1.45, Math.min(width / 1000, height / 620)));

  const selectedDevice = data.devices.find((device) => device.id === selectedDeviceId) ?? null;
  const selectedAppCode = selectedDevice?.currentApplicationCode ?? null;

  // 选中的设备最后绘制，保证浮于其他标记之上
  const orderedDevices = [...data.devices].sort(
    (a, b) => Number(a.id === selectedDeviceId) - Number(b.id === selectedDeviceId),
  );

  const topTicks: number[] = [];
  for (let x = 100; x < width; x += 100) topTicks.push(x);
  const leftTicks: number[] = [];
  for (let y = 100; y < height; y += 100) leftTicks.push(y);

  return (
    <div
      className="relative w-full overflow-hidden"
      style={{ aspectRatio: `${width} / ${height}` }}
    >
      {/* CR-19：根节点由 role="img" 改为 role="group"，避免子级设备 role="button" 被读屏当作
          presentational 而不可操作；设备列表与“取消选中”按钮提供等价的键盘/读屏操作路径。 */}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="xMidYMid meet"
        className="absolute inset-0 h-full w-full select-none"
        role="group"
        aria-label={`${data.labArea.name} 数字孪生地图，共 ${data.devices.length} 台设备、${data.stations.length} 个工位、${data.sharedRegions.length} 个共享区域`}
        onClick={() => onSelectDevice(null)}
      >
        <defs>
          <radialGradient id="twin-bg" cx="50%" cy="42%" r="78%">
            <stop offset="0%" stopColor="#122a25" />
            <stop offset="58%" stopColor="#0c1c18" />
            <stop offset="100%" stopColor="#07120f" />
          </radialGradient>
          <pattern id="twin-grid-minor" width="40" height="40" patternUnits="userSpaceOnUse">
            <path
              d="M 40 0 L 0 0 0 40"
              fill="none"
              stroke="rgba(148,197,186,0.065)"
              strokeWidth="1"
            />
          </pattern>
          <pattern id="twin-grid-major" width="200" height="200" patternUnits="userSpaceOnUse">
            <path
              d="M 200 0 L 0 0 0 200"
              fill="none"
              stroke="rgba(148,197,186,0.11)"
              strokeWidth="1"
            />
          </pattern>
          <pattern
            id="twin-hatch"
            width="9"
            height="9"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line x1="0" y1="0" x2="0" y2="9" stroke="rgba(240,179,74,0.6)" strokeWidth="2.2" />
          </pattern>
          <radialGradient id="twin-vignette" cx="50%" cy="50%" r="75%">
            <stop offset="55%" stopColor="rgba(0,0,0,0)" />
            <stop offset="100%" stopColor="rgba(0,0,0,0.34)" />
          </radialGradient>
        </defs>

        {/* 背景 */}
        <rect width={width} height={height} fill="url(#twin-bg)" />
        <rect width={width} height={height} fill="url(#twin-grid-minor)" />
        <rect width={width} height={height} fill="url(#twin-grid-major)" />
        <rect width={width} height={height} fill="url(#twin-vignette)" pointerEvents="none" />

        {/* 刻度 */}
        <g aria-hidden pointerEvents="none">
          {topTicks.map((x) => (
            <g key={`tx-${x}`}>
              <line
                x1={x}
                y1={0}
                x2={x}
                y2={7}
                stroke="rgba(255,255,255,0.18)"
                strokeWidth={1}
              />
              <text
                x={x}
                y={20}
                textAnchor="middle"
                fill="rgba(255,255,255,0.24)"
                fontSize={8.5}
                fontFamily={MONO_FONT}
              >
                {x}
              </text>
            </g>
          ))}
          {leftTicks.map((y) => (
            <g key={`ly-${y}`}>
              <line
                x1={0}
                y1={y}
                x2={7}
                y2={y}
                stroke="rgba(255,255,255,0.18)"
                strokeWidth={1}
              />
              <text
                x={12}
                y={y + 3}
                fill="rgba(255,255,255,0.24)"
                fontSize={8.5}
                fontFamily={MONO_FONT}
              >
                {y}
              </text>
            </g>
          ))}
        </g>

        {/* 四角定位括号 */}
        <g aria-hidden pointerEvents="none" stroke="rgba(95,214,197,0.4)" strokeWidth={1.6} fill="none">
          <path d="M18 38V18h20" />
          <path d={`M${width - 38} 18h20v20`} />
          <path d={`M18 ${height - 38}v20h20`} />
          <path d={`M${width - 38} ${height - 18}h20v-20`} />
        </g>

        {/* 画布角标 */}
        <g aria-hidden pointerEvents="none">
          <text
            x={30}
            y={52}
            fill="rgba(255,255,255,0.32)"
            fontSize={9.5}
            fontFamily={MONO_FONT}
            letterSpacing={1.6}
          >
            {`TWIN VIEW · ${data.labArea.code}`}
          </text>
          <text
            x={width - 30}
            y={52}
            textAnchor="end"
            fill="rgba(255,255,255,0.28)"
            fontSize={9.5}
            fontFamily={MONO_FONT}
            letterSpacing={1.4}
          >
            {`LAYOUT ${data.layout.version} · 2D`}
          </text>
        </g>

        {/* 共享区域 */}
        {data.sharedRegions.map((region) => (
          <ResourceBlock
            key={region.id}
            kind="region"
            name={region.name}
            code={region.code}
            status={region.status}
            x={region.x}
            y={region.y}
            width={region.width}
            height={region.height}
            applicationCode={region.currentApplicationCode}
            matched={Boolean(
              selectedAppCode && region.currentApplicationCode === selectedAppCode,
            )}
            unit={unit}
          />
        ))}

        {/* 工位 */}
        {data.stations.map((station) => (
          <ResourceBlock
            key={station.id}
            kind="station"
            name={station.name}
            code={station.code}
            status={station.status}
            x={station.x}
            y={station.y}
            width={station.width}
            height={station.height}
            applicationCode={station.currentApplicationCode}
            matched={Boolean(
              selectedAppCode && station.currentApplicationCode === selectedAppCode,
            )}
            unit={unit}
          />
        ))}

        {/* 设备 */}
        {orderedDevices.map((device) => (
          <DeviceMarker
            key={device.id}
            device={device}
            selected={device.id === selectedDeviceId}
            unit={unit}
            mapWidth={width}
            mapHeight={height}
            onSelect={(id) => onSelectDevice(id)}
          />
        ))}
      </svg>

      {/* 空布局提示 */}
      {data.devices.length === 0 && data.stations.length === 0 && data.sharedRegions.length === 0 ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
          <div className="rounded-2xl border border-white/10 bg-[#0b1714]/85 px-5 py-4 text-center backdrop-blur-sm">
            <p className="text-[13px] font-medium text-white/85">该实验区尚未配置地图元素</p>
            <p className="mt-1 text-[11px] text-white/40">
              尚未绘制工位、共享区域与设备坐标；请先在设备台账登记设备，或联系管理员补充布局。
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** 地图图例配色（供页面图例复用）。 */
export const TWIN_LEGEND = {
  deviceStatus: [
    { label: "可用", color: AVAILABILITY_RING.AVAILABLE },
    { label: "占用", color: AVAILABILITY_RING.OCCUPIED },
    { label: "维护", color: AVAILABILITY_RING.MAINTENANCE },
    { label: "停用", color: AVAILABILITY_RING.DISABLED },
  ],
  connectivity: [
    { label: "在线", color: "#3fbf8a" },
    { label: "离线（降饱和）", color: "#8a9a93" },
    { label: "失联（红色脉冲）", color: "#f87171" },
  ],
  resource: [
    { label: "空闲", color: "#3fbf8a" },
    { label: "预留", color: "#5b93d8" },
    { label: "占用", color: "#2dd4bf" },
    { label: "保留", color: "#f0b34a" },
  ],
} as const;
