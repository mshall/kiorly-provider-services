import { ArgumentsHost } from '@nestjs/common';
import { AllExceptionsFilter } from '@kiorly/platform/common/errors';
import { isPayLedgerGuardError, PAY_LEDGER_NOT_OWNED_BODY } from './pay-ledger-guard-error';
import { PortError } from '@kiorly/platform/service-ports/service-ports-public';

/**
 * The shared HTTP filter answers a PortError (what a degraded marketplace handle throws, and what the signed-port server maps by itself) as 500. Over HTTP the
 * provider answers it with the error's own status and stable code (503 MARKETPLACE_HANDLE_UNAVAILABLE), so callers see "marketplace down", not a server fault.
 */
export class ProviderExceptionsFilter extends AllExceptionsFilter {
  override catch(ex: unknown, host: ArgumentsHost) {
    if (ex instanceof PortError) return host.switchToHttp().getResponse().status(ex.status).json({ code: ex.code, message: ex.message });
    if (isPayLedgerGuardError(ex)) return host.switchToHttp().getResponse().status(503).json(PAY_LEDGER_NOT_OWNED_BODY); // F1: money state is never created on a database that does not own the Pay ledger
    return super.catch(ex, host);
  }
}
