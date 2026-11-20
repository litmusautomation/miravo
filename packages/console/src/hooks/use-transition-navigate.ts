import { addTransitionType, startTransition, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { preloadRoute } from "@/lib/route-preload";

interface TransitionNavigateOptions {
  readonly replace?: boolean;
  readonly transitionType?: string;
  readonly preload?: boolean;
}

function useTransitionNavigate() {
  const navigate = useNavigate();

  return useCallback(
    (to: string, options?: TransitionNavigateOptions) => {
      if (options?.preload !== false) {
        preloadRoute(to);
      }
      startTransition(() => {
        if (options?.transitionType) {
          addTransitionType(options.transitionType);
        }
        navigate(to, { replace: options?.replace });
      });
    },
    [navigate],
  );
}

export { useTransitionNavigate };
