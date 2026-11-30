import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Toaster, toast as sonnerToast } from 'sonner';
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

const IS_TEST_ENV =
  (typeof import.meta !== 'undefined' &&
    ((import.meta as unknown as { env?: Record<string, unknown> }).env?.MODE === 'test' ||
      Boolean((import.meta as unknown as { env?: Record<string, unknown> }).env?.VITEST))) ||
  (typeof process !== 'undefined' && Boolean(process.env?.VITEST));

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
  dismiss: (id) => {
    if (!IS_TEST_ENV) sonnerToast.dismiss(id);
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
  },
  clear: () => {
    if (!IS_TEST_ENV) sonnerToast.dismiss();
    set({ toasts: [] });
  },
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
      <span className="toast__icon-wrap" aria-hidden="true">
        <Icon className="toast__icon" size={16} strokeWidth={1.75} />
      </span>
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
 * Bottom-right toast stack powered by Sonner in the browser (stacked cards,
 * swipe-to-dismiss, expand-on-hover) with a synchronous store view under
 * Vitest fake timers. Clears the composer through `--composer-offset`.
 */
export function ToastHost() {
  const toasts = useToasts((state) => state.toasts);
  const visible = toasts.slice(-3);
  const publishedRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    if (IS_TEST_ENV) return;
    const visibleIds = new Set(visible.map((item) => item.id));
    for (const id of Array.from(publishedRef.current.keys())) {
      if (!visibleIds.has(id)) {
        sonnerToast.dismiss(id);
        publishedRef.current.delete(id);
      }
    }
    for (const item of visible) {
      const stamp = `${item.count}:${item.createdAt}:${item.title}:${item.detail ?? ''}`;
      if (publishedRef.current.get(item.id) !== stamp) {
        publishedRef.current.set(item.id, stamp);
        sonnerToast.custom(() => <ToastItem toast={item} />, {
          id: item.id,
          duration: Number.POSITIVE_INFINITY,
          unstyled: true,
          onDismiss: () => {
            if (useToasts.getState().toasts.some((entry) => entry.id === item.id)) {
              useToasts.getState().dismiss(item.id);
            }
          },
        });
      }
    }
  }, [visible]);

  useEffect(() => {
    if (IS_TEST_ENV) return undefined;
    return () => {
      sonnerToast.dismiss();
      publishedRef.current.clear();
    };
  }, []);

  if (IS_TEST_ENV) {
    return (
      <div className="toast-region">
        {visible.map((toast) => (
          <ToastItem key={toast.id} toast={toast} />
        ))}
      </div>
    );
  }

  return (
    <Toaster
      className="dawn-toaster"
      position="bottom-right"
      visibleToasts={3}
      gap={10}
      expand={false}
      toastOptions={{
        unstyled: true,
        className: 'dawn-sonner-slot',
      }}
    />
  );
}
