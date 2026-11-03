import { describe, expect, it } from 'vitest';

import { ApiError, formatApiError, isApiError, isUnauthorized } from './errors';
import { ValidationError } from './validators';

describe('the error model', () => {
  it('renders code, message and joined details', () => {
    const error = new ApiError({
      kind: 'http',
      status: 422,
      code: 'invalid_request',
      message: 'the request is invalid',
      details: ['body.prompt: Field required', 'body.focus: too long'],
    });
    expect(formatApiError(error)).toBe(
      'invalid_request: the request is invalid · body.prompt: Field required · body.focus: too long',
    );
    expect(isApiError(error)).toBe(true);
  });

  it('adds the status for auth errors only', () => {
    const unauthorized = new ApiError({
      kind: 'http',
      status: 401,
      code: 'unauthorized',
      message: 'the bearer token is missing',
    });
    expect(formatApiError(unauthorized)).toBe('unauthorized: the bearer token is missing (401)');
    expect(isUnauthorized(unauthorized)).toBe(true);
    const forbidden = new ApiError({
      kind: 'http',
      status: 403,
      code: 'consent_required',
      message: 'consent required',
    });
    expect(formatApiError(forbidden)).toBe('consent_required: consent required (403)');
    const conflict = new ApiError({
      kind: 'http',
      status: 409,
      code: 'conflict',
      message: 'no',
    });
    expect(formatApiError(conflict)).toBe('conflict: no');
  });

  it('names the failing path for a network error', () => {
    const error = new ApiError({
      kind: 'network',
      code: 'network',
      message: 'Failed to fetch',
      path: '/api/studio/health',
    });
    expect(formatApiError(error)).toBe('network: /api/studio/health: Failed to fetch');
  });

  it('keeps timeout and cancellation as different messages', () => {
    const timeout = new ApiError({
      kind: 'timeout',
      code: 'timeout',
      message: '/api/studio/chat exceeded its 4500 s budget',
      path: '/api/studio/chat',
    });
    const cancelled = new ApiError({
      kind: 'cancelled',
      message: 'the request was cancelled',
      path: '/api/studio/chat',
    });
    expect(formatApiError(timeout)).toContain('timeout:');
    expect(formatApiError(cancelled)).toBe('cancelled: the request was cancelled');
    expect(formatApiError(timeout)).not.toBe(formatApiError(cancelled));
  });

  it('describes a malformed payload without pretending it rendered', () => {
    const error = new ApiError({
      kind: 'malformed',
      code: 'malformed_response',
      message: 'the backend returned a payload this client does not understand',
      details: ['design.view: expected an object'],
      path: '/api/studio/chat',
    });
    expect(formatApiError(error)).toContain('malformed_response');
    expect(formatApiError(error)).toContain('design.view: expected an object');
  });

  it('formats a non-API error without inventing a code', () => {
    expect(formatApiError(new Error('boom'))).toBe('error: boom');
    expect(formatApiError('boom')).toBe('error: boom');
  });

  it('formats a local request guard as invalid_request', () => {
    const error = new ValidationError('invalid_request', 'the prompt is empty');
    expect(formatApiError(error)).toBe('invalid_request: the prompt is empty');
  });
});
