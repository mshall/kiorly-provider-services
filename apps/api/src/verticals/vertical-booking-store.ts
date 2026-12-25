import { Injectable, Logger } from '@nestjs/common';
import type { MarketplaceOwnedAccess } from '@kiorly/platform/common/ports/owner-reads.port';
import { PortError } from '@kiorly/platform/service-ports/service-ports-public';
import { FlagsService } from '@kiorly/platform/control-plane/control-plane-public';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';

/** D09 wave 6 step P4 (W528): kill switch of the switch. ON (default): the provider reads and writes its OWN VerticalBooking table. OFF: the previous Marketplace access path. */
export const OWNED_STORE_FLAG = 'kiorly.vertical_booking_owned_store';
const MARKET = 'EG';

/** The six operations the vertical module uses (the shape of the Marketplace access, which is the narrower of the two stores). */
export type VerticalBookingDelegate = ReturnType<MarketplaceOwnedAccess['verticalBooking']>;
type Row = Record<string, unknown> & { id: string };

/**
 * The single seam between the vertical module and the table that holds vertical bookings (D09 wave 6, AH-C2). Every read and write of the module goes through it.
 *  - Flag ON  (default): the provider's own table is the primary; every write is then mirrored best effort to the Marketplace copy (when that port is remote), so turning the flag OFF
 *    finds current rows.
 *  - Flag OFF: the Marketplace access of the previous release is the primary (it answers a typed 503 when that port is not remote); every write is then mirrored to the own table, so
 *    turning the flag ON again finds current rows.
 * A mirror failure never fails the caller's operation: it is logged once per kind (operation and direction, never a value, an id or an account) and counted in `mirrorFailures`.
 * Reads are never mirrored. The mirror and the OFF path are removed at the contract step (P5), after the owner holds and serves everything.
 */
@Injectable()
export class VerticalBookingStore {
  private readonly log = new Logger('VerticalBookingStore');
  private readonly logged = new Set<string>();
  readonly mirrorFailures: Record<string, number> = {};
  private marketplace?: () => VerticalBookingDelegate;
  constructor(private readonly prisma: PrismaService, private readonly flags: FlagsService) {}

  /**
   * The legacy Marketplace path. It is registered by `VerticalsService`, the single holder of the Marketplace access handle for this table, so no second handle site exists (the R7 handle-reads
   * ratchet only falls). Removed with the OFF path at the contract step (P5).
   */
  useMarketplace(f: () => VerticalBookingDelegate): void { this.marketplace = f; }
  private market(): VerticalBookingDelegate {
    if (!this.marketplace) throw new PortError(503, 'MARKETPLACE_HANDLE_UNAVAILABLE', 'vertical bookings of the Marketplace are not reachable from the provider service');
    return this.marketplace();
  }

  /** True when the provider's own table is the primary store. */
  async owned(): Promise<boolean> { return this.flags.isEnabled(OWNED_STORE_FLAG, { market: MARKET }); }

  private own(): VerticalBookingDelegate { return this.prisma.verticalBooking as unknown as VerticalBookingDelegate; }

  private async mirror(kind: string, run: () => Promise<unknown>): Promise<void> {
    try { await run(); } catch (e) {
      this.mirrorFailures[kind] = (this.mirrorFailures[kind] ?? 0) + 1;
      if (!this.logged.has(kind)) { this.logged.add(kind); this.log.warn(`vertical booking mirror ${kind} failed (${(e as { code?: string }).code ?? (e as Error).name}); the primary write stands`); }
    }
  }

  /** The delegate the module calls: primary reads and writes, best-effort mirror of every write. */
  async vb(): Promise<VerticalBookingDelegate> {
    const owned = await this.owned();
    const primary = owned ? this.own() : this.market();
    const secondary = (): VerticalBookingDelegate => (owned ? this.market() : this.own());
    const dir = owned ? 'to-marketplace' : 'to-own';
    const copy = async (row: Row | null) => { if (row) { const { id, ...rest } = row; await secondary().upsert({ where: { id }, update: rest, create: row } as never); } };
    return {
      findFirst: (a: never) => primary.findFirst(a),
      findMany: (a: never) => primary.findMany(a),
      findUnique: (a: never) => primary.findUnique(a),
      upsert: (async (a: never) => { const r = (await primary.upsert(a)) as Row; await this.mirror(`upsert:${dir}`, () => copy(r)); return r; }),
      update: (async (a: never) => { const r = (await primary.update(a)) as Row; await this.mirror(`update:${dir}`, () => copy(r)); return r; }),
      updateMany: (async (a: never) => { const r = await primary.updateMany(a); await this.mirror(`updateMany:${dir}`, () => secondary().updateMany(a)); return r; }),
    } as unknown as VerticalBookingDelegate;
  }
}
