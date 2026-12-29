import type { ReactNode } from 'react';
import { Icon } from './Icon';

/** Fills a view that has nothing to draw, and says what to do next. */
export function Notice({
  title,
  text,
  onRetry,
  children,
}: {
  title: string;
  text: string;
  onRetry?: () => void;
  children?: ReactNode;
}) {
  return (
    <div
      role="alert"
      className="absolute inset-0 grid place-content-center justify-items-center gap-3 p-6 text-center"
    >
      <p className="text-base font-semibold">{title}</p>
      <p className="max-w-md text-ink-2">{text}</p>
      {onRetry && (
        <button
          type="button"
          className="button button-outline"
          onClick={onRetry}
        >
          <Icon name="retry" /> Try again
        </button>
      )}
      {children}
    </div>
  );
}
