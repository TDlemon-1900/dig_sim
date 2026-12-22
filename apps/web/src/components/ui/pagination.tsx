"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";

export interface PaginationProps {
  page: number;
  totalPages: number;
  total: number;
  /** 量词，如 “项实验”“条记录” */
  unit?: string;
  onPageChange: (page: number) => void;
  disabled?: boolean;
  className?: string;
}

function buildPageItems(current: number, totalPages: number): Array<number | "ellipsis"> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }
  const pages = new Set<number>([1, totalPages, current, current - 1, current + 1]);
  if (current <= 3) {
    pages.add(2);
    pages.add(3);
    pages.add(4);
  }
  if (current >= totalPages - 2) {
    pages.add(totalPages - 1);
    pages.add(totalPages - 2);
    pages.add(totalPages - 3);
  }
  const sorted = Array.from(pages)
    .filter((page) => page >= 1 && page <= totalPages)
    .sort((a, b) => a - b);

  const items: Array<number | "ellipsis"> = [];
  let previous = 0;
  for (const page of sorted) {
    if (previous !== 0 && page - previous > 1) items.push("ellipsis");
    items.push(page);
    previous = page;
  }
  return items;
}

/** 分页条：总数信息 + 上一页/页码/下一页。 */
export function Pagination({ page, totalPages, total, unit = "条记录", onPageChange, disabled = false, className }: PaginationProps) {
  if (totalPages <= 0) return null;

  const items = buildPageItems(page, totalPages);
  const safePage = Math.min(Math.max(page, 1), totalPages);
  const prevDisabled = disabled || safePage <= 1;
  const nextDisabled = disabled || safePage >= totalPages;

  const buttonBase =
    "inline-flex h-8 min-w-8 items-center justify-center rounded-lg px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:pointer-events-none disabled:opacity-40";

  return (
    <div
      className={cn(
        "flex flex-col items-center justify-between gap-3 border-t border-line/80 px-4 py-3 sm:flex-row sm:px-5",
        className,
      )}
    >
      <p className="text-xs text-muted">
        共 <span className="font-semibold tabular-nums text-ink-soft">{total}</span> {unit}
        <span className="mx-1.5 text-line-strong">·</span>
        第 <span className="font-semibold tabular-nums text-ink-soft">{safePage}</span> / {totalPages} 页
      </p>
      {totalPages > 1 ? (
        <nav aria-label="分页" className="flex items-center gap-1">
          <button
            type="button"
            className={cn(buttonBase, "gap-1 border border-line-strong bg-surface px-2.5 text-ink-soft hover:bg-surface-soft")}
            onClick={() => onPageChange(safePage - 1)}
            disabled={prevDisabled}
            aria-label="上一页"
          >
            <ChevronLeft aria-hidden className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">上一页</span>
          </button>
          {items.map((item, index) =>
            item === "ellipsis" ? (
              <span key={`ellipsis-${index}`} className="px-1 text-xs text-muted-soft" aria-hidden>
                …
              </span>
            ) : (
              <button
                key={item}
                type="button"
                onClick={() => onPageChange(item)}
                disabled={disabled}
                aria-label={`第 ${item} 页`}
                aria-current={item === safePage ? "page" : undefined}
                className={cn(
                  buttonBase,
                  item === safePage
                    ? "bg-ink text-white shadow-[0_6px_14px_-8px_rgba(16,32,27,0.6)]"
                    : "text-ink-soft hover:bg-surface-soft",
                )}
              >
                {item}
              </button>
            ),
          )}
          <button
            type="button"
            className={cn(buttonBase, "gap-1 border border-line-strong bg-surface px-2.5 text-ink-soft hover:bg-surface-soft")}
            onClick={() => onPageChange(safePage + 1)}
            disabled={nextDisabled}
            aria-label="下一页"
          >
            <span className="hidden sm:inline">下一页</span>
            <ChevronRight aria-hidden className="h-3.5 w-3.5" />
          </button>
        </nav>
      ) : null}
    </div>
  );
}
