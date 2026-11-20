import type { MouseEvent, ReactNode } from "react";
import { NavLink, type NavLinkProps, type NavLinkRenderProps } from "react-router-dom";
import { useTransitionNavigate } from "@/hooks/use-transition-navigate";
import { preloadRoute } from "@/lib/route-preload";

interface TransitionNavLinkProps extends Omit<NavLinkProps, "to" | "onClick" | "children"> {
  readonly to: string;
  readonly transitionType?: string;
  readonly preloadOnIntent?: boolean;
  readonly onClick?: NavLinkProps["onClick"];
  readonly children?: ReactNode | ((props: NavLinkRenderProps) => ReactNode);
}

function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.button === 0 && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey;
}

function TransitionNavLink({
  to,
  transitionType,
  preloadOnIntent = true,
  onClick,
  ...props
}: TransitionNavLinkProps) {
  const transitionNavigate = useTransitionNavigate();

  return (
    <NavLink
      {...props}
      to={to}
      onMouseEnter={(event) => {
        props.onMouseEnter?.(event);
        if (preloadOnIntent) preloadRoute(to);
      }}
      onFocus={(event) => {
        props.onFocus?.(event);
        if (preloadOnIntent) preloadRoute(to);
      }}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        if (props.reloadDocument) return;
        if (props.target && props.target !== "_self") return;
        if (props.download) return;
        if (!isPlainLeftClick(event)) return;
        event.preventDefault();
        transitionNavigate(to, { transitionType });
      }}
    />
  );
}

export { TransitionNavLink };
