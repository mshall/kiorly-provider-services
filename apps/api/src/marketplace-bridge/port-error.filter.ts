import { ArgumentsHost, HttpException, Logger } from '@nestjs/common';
import { AllExceptionsFilter } from '@kiorly/platform/common/errors';
import { isPayLedgerGuardError, PAY_LEDGER_NOT_OWNED_BODY } from './pay-ledger-guard-error';
import { isDatabaseUnavailableError, SERVICE_UNAVAILABLE_BODY, DB_RETRY_AFTER_SEC } from './db-unavailable-error';
import { PortError } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * The shared HTTP filter answers a PortError (what a degraded marketplace handle throws, and what the signed-port server maps by itself) as 500. Over HTTP the
 * provider answers it with the error's own status and stable code (503 MARKETPLACE_HANDLE_UNAVAILABLE), so callers see "marketplace down", not a server fault.
 */
export class ProviderExceptionsFilter extends AllExceptionsFilter {
  private readonly dbLog = new Logger('http');
  override catch(ex: unknown, host: ArgumentsHost) {
    if (ex instanceof PortError) return host.switchToHttp().getResponse().status(ex.status).json({ code: ex.code, message: ex.message });
    if (isPayLedgerGuardError(ex)) return host.switchToHttp().getResponse().status(503).json(PAY_LEDGER_NOT_OWNED_BODY); // F1: money state is never created on a database that does not own the Pay ledger
    if (!(ex instanceof HttpException) && isDatabaseUnavailableError(ex)) { // W569: Provider database down or saturated: typed retryable 503 on every route (the cause is logged server-side only)
      const res = host.switchToHttp().getResponse();
      this.dbLog.warn(`database unavailable mapped to 503: ${(ex as Error)?.name ?? 'error'} ${String((ex as { code?: unknown })?.code ?? '')}`);
      res.setHeader?.('Retry-After', String(DB_RETRY_AFTER_SEC));
      return res.status(503).json({ ...SERVICE_UNAVAILABLE_BODY });
    }
    return super.catch(ex, host);
  }
}
