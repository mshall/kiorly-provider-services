import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { FLAG_CATALOGUE as CONTRACT_FLAGS } from '@kiorly/contracts';
import { FLAG_CATALOGUE as PLATFORM_FLAGS } from '@kiorly/platform/control-plane/control-plane-public';

/**
 * D-AR PMA (AH-C3 slice 2, U4) acceptance guards: T6 static import/conversion guard, T7 launch-locked flag guard and
 * T8 data-split cross-access register guard. Synthetic/static only: no database, no network.
 */

const SRC = join(__dirname, '..');
const ROOT = join(__dirname, '../../../..');
const read = (p: string) => readFileSync(p, 'utf8');
const stripComments = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const sourceFiles = (): string[] => {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (n.endsWith('.ts') && !/\.(unit|int|e2e)\.spec\.ts$/.test(n) && !n.endsWith('.d.ts')) out.push(p);
    }
  };
  walk(SRC);
  return out.sort();
};

// ───────────────────────── T6: static import + converted call sites ─────────────────────────

describe('T6 static guard: evaluator path has no Marketplace client and the five call sites use the provider-side gate', () => {
  const evaluatorPath = [
    'provider-availability/provider-market.gate.core.ts',
    'provider-availability/availability-snapshot.reader.ts',
    'provider-availability/provider-market.shadow.ts',
    'marketplace-bridge/provider-availability.ts',
  ];

  it('the PMA evaluation path imports nothing from the Marketplace client (MarketService, SVC.marketState, service-handle-marketplace)', () => {
    for (const rel of evaluatorPath) {
      const raw = read(join(SRC, rel));
      for (const forbidden of [/from ['"]@kiorly\/platform\/market\//, /service-handle-marketplace/, /SVC\.marketState/, /\bMarketService\b/]) {
        expect({ rel, forbidden: String(forbidden), hit: forbidden.test(raw) }).toMatchObject({ hit: false });
      }
    }
  });

  it('ProviderMarketGate.evaluate performs pure PMA evaluation only (no markets.* / no MarketService call inside its body)', () => {
    const raw = read(join(SRC, 'provider-availability/provider-market.gate.ts'));
    const body = raw.slice(raw.indexOf('async evaluate('), raw.indexOf('async assertChannelAccess('));
    expect(body.length).toBeGreaterThan(100);
    expect(body).not.toMatch(/this\.markets\./);
    expect(body).not.toMatch(/this\.flags\./); // flag is read, never gating the PMA result inside evaluate()
  });

  it('the five converted MarketService call sites call the provider-side gate and no longer call markets.assertLive / markets.isLive directly', () => {
    const sites: Record<string, string[]> = {
      'booking/booking.service.ts': ['assertBookingChannel'],
      'catalog/catalog.controller.ts': ['assertChannelAccess'],
      'catalog/catalog.service.ts': ['assertChannelAccess'],
      'waitlist/waitlist.service.ts': ['assertBookingChannel'],
      'partner-onboarding/partner-onboarding.service.ts': ['onboardingMarket'],
    };
    for (const [rel, methods] of Object.entries(sites)) {
      const raw = read(join(SRC, rel));
      for (const m of methods) expect({ rel, m, has: new RegExp(`marketGate\\.${m}\\(`).test(raw) }).toMatchObject({ has: true });
      expect({ rel, directAssert: /\.markets\.(assertLive|isLive)\b/.test(raw) }).toMatchObject({ directAssert: false });
    }
    // The other four call sites no longer import MarketService at all; catalog keeps it only for discovery/specialties.
    for (const rel of ['booking/booking.service.ts', 'catalog/catalog.controller.ts', 'waitlist/waitlist.service.ts', 'partner-onboarding/partner-onboarding.service.ts']) {
      expect({ rel, importsMarketService: /from ['"]@kiorly\/platform\/market\/market-public['"]/.test(read(join(SRC, rel))) }).toMatchObject({ importsMarketService: false });
    }
    const catalog = read(join(SRC, 'catalog/catalog.service.ts'));
    const calls = [...catalog.matchAll(/this\.markets\.(\w+)/g)].map((m) => m[1]);
    expect([...new Set(calls)].sort()).toEqual(['enabledSpecialties', 'liveMarkets']); // search discovery stays Marketplace-gated (6.3)
  });
});

// ───────────────────────── T7: no LAUNCH_LOCKED / market.*.live change ─────────────────────────

const canonicalLocked = (rows: Array<Record<string, any>>) => JSON.stringify(rows.map((r) => ({
  key: r.key, class: r.class, product: r.product, scopes: r.scopes, dependsOn: r.dependsOn,
  launchLocked: !!r.launchLocked, gateHint: r.gateHint ?? null, gateIds: r.gateIds ?? [],
})).sort((a, b) => a.key.localeCompare(b.key)));
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

describe('T7 guard: no LAUNCH_LOCKED flag or market.*.live key created/renamed/altered; the one new flag is MODULE, default ON', () => {
  it('the contracts LAUNCH_LOCKED catalogue hash is unchanged', () => {
    const locked = CONTRACT_FLAGS.filter((r: any) => r.launchLocked || r.class === 'Launch-locked' || r.class === 'LAUNCH_LOCKED');
    expect(locked.length).toBe(118);
    expect(sha256(canonicalLocked(locked as any))).toBe('f6ca05c0f3a0b511ecd8203affee5ed8411042da2b6ab9effca614618a38f2ff');
  });

  it('the merged platform LAUNCH_LOCKED catalogue hash is unchanged for the pinned platform version', () => {
    const pkg = JSON.parse(read(join(ROOT, 'vendor/kiorly-platform/package.json'))) as { version: string };
    const locked = PLATFORM_FLAGS.filter((r: any) => r.launchLocked || r.class === 'LAUNCH_LOCKED');
    // 0.101.0 (libs.lock.json pin, Q-597): hash changed by exactly three ADDED launch-locked flags; see the entry below.
    // 0.87.0 (libs.lock.json pin, Q-308 re-pin): no flag catalogue file changed between 0.64.0 and 0.87.0 in backend-components (git diff 5d2df9c4..e6a0e055 touches no flag or launchLocked line), so the hash is expected identical; hosted CI is the measurement.
    // 0.64.0 (previous pin): the same hash as 0.32.1, so no launch lock was added, removed or altered by the pin bump.
    // 0.32.1 (previous pin): the two onboarding flags unlocked by 8646f80 are no longer launch-locked.
    // 0.32.0 entry is the previously pinned local vendor copy, kept so the guard also runs on an older offline vendor.
    const expected: Record<string, string> = {
      '0.101.0': 'c84710fd8a01288ce4e8316d3c01347a539d71c244fe1910add44c5c49e5f32a', // Q-597 re-pin (fe63271f): MEASURED; differs from 0.87.0 because three launch-locked OFF flags were ADDED (platform.ai_interface, platform.ai_external_providers, clinic.direct_site_api_v1); none removed or unlocked (git diff e6a0e055..fe63271f flag-catalogue.ts)
      '0.87.0': '7c6d970ec8777e64ef97a06d379105377138c08377c961f3e7187ea47a60a287', // Q-308 re-pin (e6a0e055): expected identical to 0.64.0 (UNVERIFIED locally, confirmed by CI)
      '0.64.0': '7c6d970ec8777e64ef97a06d379105377138c08377c961f3e7187ea47a60a287', // P12-04 pin: measured identical to 0.32.1 (the LAUNCH_LOCKED set did not change)
      '0.32.1': '7c6d970ec8777e64ef97a06d379105377138c08377c961f3e7187ea47a60a287',
      '0.32.0': '35afae6afdcdd705860e29dfafc2852f4407be3e3715ac7bfb031c96077ee154',
    };
    expect(expected[pkg.version]).toBeDefined();
    expect(sha256(canonicalLocked(locked as any))).toBe(expected[pkg.version]);
  });

  it('provider.market_availability_policy is the one new flag: class MODULE, not launch-locked, no gate, default ON catalogue entry', () => {
    const contract = CONTRACT_FLAGS.find((f: any) => f.key === 'provider.market_availability_policy') as any;
    expect(contract).toMatchObject({ key: 'provider.market_availability_policy', class: 'Module', launchLocked: false, gate: null, keyPattern: false });
    expect(contract.product).toBe('all');
    expect(contract.scopes).toContain('global');
    const platform = PLATFORM_FLAGS.find((f: any) => f.key === 'provider.market_availability_policy') as any;
    expect(platform).toMatchObject({ key: 'provider.market_availability_policy', class: 'MODULE', product: 'all' });
    expect(!!platform.launchLocked).toBe(false);
    expect(platform.gateHint ?? null).toBeNull();
    expect(platform.gateIds ?? []).toEqual([]);
    expect(platform.dependsOn ?? []).toEqual([]);
    // not a market.<cc>.live key and not a launch-equivalent name
    expect(platform.key).not.toMatch(/^market\./i);
    expect(platform.key).not.toMatch(/launch/i);
    expect(platform.key).not.toMatch(/\.live$/i);
    expect(platform.whenOff).toMatch(/slice 1/i);
  });

  it('no new launchLocked:true literal was added to the provider source (baseline: the three existing onboarding flag descriptors only)', () => {
    const hits: string[] = [];
    for (const file of sourceFiles()) {
      const text = stripComments(read(file));
      for (const line of text.split('\n')) {
        if (!/launchLocked\s*:\s*true/.test(line)) continue;
        const key = /key:\s*['"]([^'"]+)['"]/.exec(line)?.[1] ?? line.trim();
        hits.push(`${relative(SRC, file)}::${key}`);
      }
    }
    expect(hits.sort()).toEqual([
      'partner-onboarding/steps.ts::kiorly.lab_bookings',
      'partner-onboarding/steps.ts::kiorly.pharmacy_orders',
      'partner-onboarding/steps.ts::radiology.partner_api',
    ]);
  });

  it('no quoted market.*.live key literal and no registerDefinition call exist in provider source', () => {
    for (const file of sourceFiles()) {
      const text = stripComments(read(file));
      expect({ file: relative(SRC, file), marketLive: /['"`]market\.[^'"`]+\.live['"`]/.test(text) }).toMatchObject({ marketLive: false });
      expect({ file: relative(SRC, file), registerDefinition: /\bregisterDefinition\s*\(/.test(text) }).toMatchObject({ registerDefinition: false });
    }
  });
});

// ───────────────────────── T8: data-split register must not grow ─────────────────────────

describe('T8 guard: data-split cross-access register does not grow and U4 adds zero cross-product DB reads', () => {
  it('the recorded crossAccessModels baseline is 94 or lower (shrink-only ratchet)', () => {
    const baseline = JSON.parse(read(join(ROOT, 'scripts/ratchet/pma-data-split-register-baseline.json'))) as { crossAccessModels: number; register: string };
    expect(baseline.register).toBe('kiorly-marketplace/apps/api/boundaries/data-split-access.json');
    expect(baseline.crossAccessModels).toBeLessThanOrEqual(94);
    // When the read-only Marketplace checkout is present locally, verify the live register against the baseline.
    const candidates = [
      process.env.KIORLY_MARKETPLACE_DATA_SPLIT_REGISTER,
      join(ROOT, '../kiorly-marketplace/apps/api/boundaries/data-split-access.json'),
      '/Users/shall/Documents/Peraonal/Work/kiorly-marketplace/apps/api/boundaries/data-split-access.json',
    ].filter((p): p is string => !!p);
    for (const p of candidates) {
      if (!existsSync(p)) continue;
      const live = JSON.parse(read(p)) as { summary?: { crossAccessModels?: number } };
      if (typeof live.summary?.crossAccessModels === 'number') {
        expect({ p, live: live.summary.crossAccessModels, baseline: baseline.crossAccessModels }).toMatchObject({ live: expect.any(Number) });
        expect(live.summary.crossAccessModels).toBeLessThanOrEqual(baseline.crossAccessModels);
      }
      break;
    }
  });

  it('the provider repo does not contain or edit a data-split cross-access register and the marketplace manifest still pins the register file', () => {
    expect(existsSync(join(ROOT, 'apps/api/boundaries/data-split-access.json'))).toBe(false);
    const manifest = JSON.parse(read(join(ROOT, 'scripts/ratchet/marketplace-manifest.json'))) as { main?: { files?: [string, string][] } };
    const entry = (manifest.main?.files ?? []).find(([, p]) => p === 'apps/api/boundaries/data-split-access.json');
    expect(entry).toBeDefined();
  });

  it('U4 files read only provider-owned Prisma models, with no raw SQL and no Marketplace-owned port imports', () => {
    const files = [
      'provider-availability/availability-snapshot.reader.ts',
      'provider-availability/provider-market.gate.core.ts',
      'provider-availability/provider-market.gate.ts',
      'provider-availability/provider-market.shadow.ts',
      'marketplace-bridge/provider-availability.ts',
    ];
    const delegates = new Set<string>();
    for (const rel of files) {
      const text = stripComments(read(join(SRC, rel)));
      for (const forbidden of [/\$queryRaw/, /\$executeRaw/, /MARKETPLACE_OWNED_READS/, /MARKETPLACE_OWNED_ACCESS/, /from ['"]@kiorly\/prisma-client['"]/]) {
        expect({ rel, forbidden: String(forbidden), hit: forbidden.test(text) }).toMatchObject({ hit: false });
      }
      for (const m of text.matchAll(/\bprisma\.(\w+)\./g)) delegates.add(m[1]!);
    }
    expect([...delegates].sort()).toEqual(['provider', 'providerAvailabilityPolicy', 'providerAvailabilityPolicySet']);
  });
});
