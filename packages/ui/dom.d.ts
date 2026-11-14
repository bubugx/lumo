export function message(content: string, type?: 'info' | 'success' | 'warning' | 'error', options?: {duration?: number; container?: Element; onClose?: () => void}): () => void;
export function confirmAction(content: string, options?: {title?: string; confirmText?: string; danger?: boolean}): Promise<boolean>;
export function mountControls(root?: Element): () => void;

export function createId(): string;
export function emptyMarkup(options?: {title?:string;description?:string;size?:'default'|'compact';action?:{id:string;label:string}}): string;
