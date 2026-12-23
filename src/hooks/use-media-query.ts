import { useCallback, useSyncExternalStore } from "react";

// CSSだけでは切り替えられない配置に使う。サーバーでは幅が分からないためfalseを返す。
export const useMediaQuery = (query: string) =>
  useSyncExternalStore(
    useCallback(
      (onChange: () => void) => {
        const media = window.matchMedia(query);
        media.addEventListener("change", onChange);
        return () => media.removeEventListener("change", onChange);
      },
      [query],
    ),
    () => window.matchMedia(query).matches,
    () => false,
  );
