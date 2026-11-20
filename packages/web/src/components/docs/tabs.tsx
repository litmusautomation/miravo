"use client";

import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useId,
  useMemo,
  useState,
} from "react";

type TabItemProps = {
  children: ReactNode;
  label: string;
};

type TabChild = ReactElement<TabItemProps, typeof TabItem>;

export function TabItem({ children }: TabItemProps) {
  return <>{children}</>;
}

export function Tabs({ children }: { children: ReactNode }) {
  const tabs = useMemo(
    () =>
      Children.toArray(children).filter(
        (child): child is TabChild => isValidElement<TabItemProps>(child) && child.type === TabItem,
      ),
    [children],
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const id = useId();

  if (tabs.length === 0) {
    return null;
  }

  return (
    <div className="not-prose my-6 rounded-[var(--miravo-radius-stadium-sm)] border border-[color:var(--color-fd-border)] bg-[color:var(--color-fd-card)]">
      <div className="flex flex-wrap gap-2 border-b border-[color:var(--color-fd-border)] p-2">
        {tabs.map((tab, index) => (
          <button
            key={`${id}-${tab.props.label}`}
            type="button"
            role="tab"
            aria-selected={index === activeIndex}
            aria-controls={`${id}-panel-${index}`}
            className={`rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
              index === activeIndex
                ? "bg-[color:var(--color-fd-primary)] text-[color:var(--color-fd-primary-foreground)]"
                : "bg-transparent text-[color:var(--color-fd-muted-foreground)] hover:bg-[color:var(--color-fd-accent)] hover:text-[color:var(--color-fd-foreground)]"
            }`}
            onClick={() => setActiveIndex(index)}
          >
            {tab.props.label}
          </button>
        ))}
      </div>
      <div id={`${id}-panel-${activeIndex}`} role="tabpanel" className="p-4">
        {tabs[activeIndex]?.props.children}
      </div>
    </div>
  );
}
