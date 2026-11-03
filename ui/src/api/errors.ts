/** The Studio error model (SPEC §10.5). */

import { ValidationError } from './validators';

export type ApiErrorKind =
  | 'http'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'malformed'
  | 'not_connected'
  | 'invalid_request';

export interface ApiErrorInit {
  kind: ApiErrorKind;
  code?: string;
  message: string;
  status?: number | null;
  details?: string[];
  path?: string | null;
}

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly code: string;
  readonly status: number | null;
  readonly details: string[];
  readonly path: string | null;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = 'ApiError';
    this.kind = init.kind;
    this.code = init.code ?? init.kind;
    this.status = init.status ?? null;
    this.details = init.details ?? [];
    this.path = init.path ?? null;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  get isForbidden(): boolean {
    return this.status === 403;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function isUnauthorized(error: unknown): boolean {
  return isApiError(error) && error.isUnauthorized;
}

/** `code: message · details`, with `(401)`/`(403)` on auth errors. */
export function formatApiError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === 'network') {
      return `${error.code}: ${error.path ?? 'request'}: ${error.message}`;
    }
    if (error.kind === 'timeout') {
      return `${error.code}: ${error.message}`;
    }
    if (error.kind === 'cancelled') {
      return `${error.code}: ${error.message}`;
    }
    if (error.kind === 'malformed') {
      const details = [error.path, ...error.details].filter(Boolean).join(' · ');
      return `${error.code}: ${error.message}${details ? ` · ${details}` : ''}`;
    }
    const base = `${error.code}: ${error.message}`;
    const withDetails =
      error.details.length > 0 ? `${base} · ${error.details.join(' · ')}` : base;
    if (error.status === 401 || error.status === 403) {
      return `${withDetails} (${error.status})`;
    }
    return withDetails;
  }
  if (error instanceof ValidationError) {
    return error.path === 'invalid_request' ? error.message : `invalid_request: ${error.message}`;
  }
  if (error instanceof Error) return `error: ${error.message}`;
  return `error: ${String(error)}`;
}
