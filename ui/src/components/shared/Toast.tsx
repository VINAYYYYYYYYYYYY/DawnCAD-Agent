import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { create } from 'zustand';

import { newId } from '../../lib/ids';
import { Button } from './Button';
import { IconButton } from './IconButton';

export type ToastTone = 'success' | 'error' | 'info' | 'warning';

export interface ToastAction {
  label: string;
  onClick(): void;
}

export interface ToastInput {
  title: string;
  detail?: string;
  tone?: ToastTone;
  action?: ToastAction;
  durationMs?: number;
}

export interface ToastRecord {
  id: string;
  title: string;
  detail?: string;
  tone: ToastTone;
  action?: ToastAction;
  durationMs?: number;
  count: number;
  createdAt: number;
}

interface ToastStore {
  toasts: ToastRecord[];
  push(input: ToastInput): string;
  dismiss(id: string): void;
  clear(): void;
}

const DEFAULT_DURATIONS: Record<ToastTone, number> = {
  success: 5_000,
  info: 5_000,
  warning: 8_000,
  error: Number.POSITIVE_INFINITY,
};

export const useToasts = create<ToastStore>()((set, get) => ({
  toasts: [],
  push: (input) => {
    const tone = input.tone ?? 'info';
    const existing = get().toasts.find(
      (toast) => toast.title === input.title && toast.detail === input.detail && toast.tone === tone,
    );
    if (existing) {
      set((state) => ({
        toasts: state.toasts.map((toast) =>
          toast.id === existing.id
            ? { ...toast, count: toast.count + 1, createdAt: Date.now() }
            : toast,
        ),
      }));
      return existing.id;
    }
    const record: ToastRecord = {
      id: newId(),
      title: input.title,
      tone,
      count: 1,
      createdAt: Date.now(),
    };
    if (input.detail !== undefined) record.detail = input.detail;
    if (input.action !== undefined) record.action = input.action;
    if (input.durationMs !== undefined) record.durationMs = input.durationMs;
    set((state) => ({ toasts: [...state.toasts, record] }));
    return record.id;
  },
  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),
  clear: () => set({ toasts: [] }),
}));

export function pushToast(input: ToastInput): string {
  return useToasts.getState().push(input);
}

export function dismissToast(id: string): void {
  useToasts.getState().dismiss(id);
}

export function toastSuccess(title: string, detail?: string): string {
  return pushToast(detail === undefined ? { title, tone: 'success' } : { title, detail, tone: 'success' });
}

export function toastError(title: string, detail?: string): string {
  return pushToast(detail === undefined ? { title, tone: 'error' } : { title, detail, tone: 'error' });
}

export function toastWarning(title: string, detail?: string): string {
  return pushToast(detail === undefined ? { title, tone: 'warning' } : { title, detail, tone: 'warning' });
}

export function toastInfo(title: string, detail?: string): string {
  return pushToast(detail === undefined ? { title, tone: 'info' } : { title, detail, tone: 'info' });
}

const ICONS = {
  success: CheckCircle2,
  error: XCircle,
  warning: AlertTriangle,
  info: Info,
} as const;

function ToastItem({ toast }: { toast: ToastRecord }) {
  const [paused, setPaused] = useState(false);
  const duration = toast.durationMs ?? DEFAULT_DURATIONS[toast.tone];
  useEffect(() => {
    if (!Number.isFinite(duration) || paused) return;
    const timer = setTimeout(() => {
      useToasts.getState().dismiss(toast.id);
    }, duration);
    return () => {
      clearTimeout(timer);
    };
  }, [duration, paused, toast.id, toast.createdAt]);
  const Icon = ICONS[toast.tone];
  return (
    <div
      className="toast"
      data-tone={toast.tone}
      role={toast.tone === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      <Icon className="toast__icon" size={16} strokeWidth={1.5} aria-hidden="true" />
      <div className="toast__body">
        <div className="toast__title">
          {toast.title}
          {toast.count > 1 ? ` (${toast.count})` : ''}
        </div>
        {toast.detail ? <div className="toast__detail">{toast.detail}</div> : null}
        {toast.action ? (
          <div className="toast__action">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                toast.action?.onClick();
                useToasts.getState().dismiss(toast.id);
              }}
            >
              {toast.action.label}
            </Button>
          </div>
        ) : null}
      </div>
      <div className="toast__close">
        <IconButton
          label="Dismiss"
          icon={X}
          size="sm"
          onClick={() => useToasts.getState().dismiss(toast.id)}
        />
      </div>
    </div>
  );
}

/**
 * Bottom-right stack, at most 3 visible. It sits above the chat composer
 * through the `--composer-offset` the composer publishes, and falls back to
 * 16 px above the status bar on screens without a composer.
 */
export function ToastHost() {
  const toasts = useToasts((state) => state.toasts);
  const visible = toasts.slice(-3);
  return (
    <div className="toast-region">
      {visible.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
