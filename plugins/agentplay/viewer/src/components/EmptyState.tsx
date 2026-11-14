import { Empty } from '@lumo/ui';
import type { ReactNode } from 'react';

/** Adapter for existing viewer callers; all empty content shares Lumo's artwork. */
interface EmptyStateProps {
  title: string;
  description: string;
  /** Legacy caller hint retained for API compatibility; the shared mascot is used. */
  icon?: ReactNode;
  action?: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
}
export function EmptyState({title, description, action, size='md', className}:EmptyStateProps) {
  return <Empty title={title} description={description} size={size==='sm'?'compact':'default'} className={className}>{action}</Empty>;
}
