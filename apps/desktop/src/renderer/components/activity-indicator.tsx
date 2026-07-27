import type { ReactNode } from "react";

export interface ActivityIndicatorProps {
  readonly size?: "small" | "medium";
}

export function ActivityIndicator({ size = "small" }: ActivityIndicatorProps) {
  return <span aria-hidden="true" className={`activity-indicator activity-indicator--${size}`} />;
}

export interface LoadingStateProps {
  readonly children: ReactNode;
  readonly compact?: boolean;
  readonly className?: string;
  readonly id?: string;
}

export function LoadingState({ children, compact = false, className = "", id }: LoadingStateProps) {
  return (
    <div
      aria-busy="true"
      aria-live="polite"
      className={`loading-state${compact ? " loading-state--compact" : ""}${
        className.length > 0 ? ` ${className}` : ""
      }`}
      id={id}
      role="status"
    >
      <ActivityIndicator size={compact ? "small" : "medium"} />
      <span>{children}</span>
    </div>
  );
}
