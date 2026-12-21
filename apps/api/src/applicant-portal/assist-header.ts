import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

/**
 * Assist-grant header. X-Kiorly-Assist is the canonical name;
 */
export const ASSIST_HEADER = 'x-kiorly-assist';

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

export function readAssistHeader(headers: Record<string, string | string[] | undefined>): string | undefined {
  return one(headers[ASSIST_HEADER]) || undefined;
}

export const AssistId = createParamDecorator((_data: unknown, ctx: ExecutionContext): string | undefined => readAssistHeader(ctx.switchToHttp().getRequest().headers ?? {}));
