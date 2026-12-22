"use client";

import { useEffect, useState } from "react";

/** 防抖值：输入停止 delay 毫秒后才更新，用于搜索框联动查询。 */
export function useDebouncedValue<T>(value: T, delay = 350): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);

  return debounced;
}
