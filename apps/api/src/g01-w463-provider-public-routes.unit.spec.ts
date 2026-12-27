/**
 * G01 S12-R021 (lane W463), provider-services part of the per-view sweep: every route that opts out of the global session guard (`@Public()`) states how it is protected instead.
 * Synthetic scanner over the production controllers, no database. The Clinic part is `apps/api/src/marketplace/g01-s12b-view-boundaries.node.test.ts` in the Clinic repository; the marketplace part has the same scanner in its own repository.
 *
 * Stance of a public handler (first match, closed set):
 *  - GUARDED: a `@UseGuards(...)` on the class or the handler;
 *  - AUTHENTICATING: the handler (or a method of the same class it calls, one or two hops) verifies a signed partner request, a token or a signature;
 *  - OPEN: neither. An OPEN route must be listed in OPEN_REGISTER (reviewed: content, discovery, token or id bearer, entry form, telemetry) with the reason.
 * Hard rules, mutation-checked: a route under `partner/` or `ops/` or `admin/` is never OPEN; a new OPEN route fails until a reviewer registers it; a removed one fails until the register is trimmed.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = __dirname;
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');
const files = (): Array<{ file: string; text: string }> => {
  const out: Array<{ file: string; text: string }> = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith('.ts') && !/\.(spec|test)\.ts$/.test(n) && !n.endsWith('.d.ts')) out.push({ file: relative(SRC, p), text: strip(readFileSync(p, 'utf8')) }); } };
  walk(SRC);
  return out;
};

export type PublicHandler = { file: string; cls: string; route: string; handler: string; stance: 'GUARDED' | 'AUTHENTICATING' | 'TOKEN_BEARER' | 'OPEN' };
/** The caller proves possession of a one-time or manage token (header or path); the service compares it with the stored digest. */
const TOKEN = /headers\[\s*['"]x-[a-z-]*(?:token|session|secret)['"]\s*\]|@Param\(\s*['"]token['"]\s*\)|@Headers\(\s*['"](?:x-[a-z-]*(?:token|signature|session|secret)|authorization)['"]\s*\)|=\s*req\.widget\b/i;
const VERBS = /@(Get|Post|Put|Patch|Delete)\(\s*(?:'([^']*)'|"([^"]*)")?\s*\)/;
const AUTH = /\.authenticate\(|authenticatePartnerOrg\(|safeEqual\(|devRoutesEnabled|verifyKiorlyRequest|verifyAccess\(|verifyPartner|assertRevokeSignature|assertSigned|timingSafeEqual|createHmac|\.verifySignature\(|\.verifyBearer\(|requirePartner|this\.partner\(|this\.org\(|this\.signed\(/;

export function publicHandlers(files: Array<{ file: string; text: string }>): PublicHandler[] {
  const out: PublicHandler[] = [];
  for (const f of files) {
    const lines = f.text.split('\n');
    lines.forEach((line, ci) => {
      const cm = /^@Controller\(\s*(?:'([^']*)'|"([^"]*)")?/.exec(line);
      if (!cm) return;
      const prefix = cm[1] ?? cm[2] ?? '';
      let a = ci; while (a > 0 && lines[a - 1].startsWith('@')) a--;
      let j = ci; while (j < lines.length && !/^export (?:abstract )?class/.test(lines[j])) j++;
      const cname = /class (\w+)/.exec(lines[j])?.[1] ?? '?';
      const cdeco = lines.slice(a, j + 1).join('\n');
      let end = j + 1; while (end < lines.length && !/^}/.test(lines[end])) end++;
      const body = lines.slice(j + 1, end);
      // methods: a signature line (decorators may share it), preceded by its contiguous decorator-only lines; the body runs to the next method's decorators
      const DECO = /^\s*@\w+(?:\((?:[^()]|\([^()]*\))*\))?\s*/;
      const afterDecorators = (l: string) => { let s = l; for (;;) { const m = DECO.exec(s); if (!m) return s; s = s.slice(m[0].length); } };
      const SIG = /^(?:(?:public|private|protected|static|async)\s+)*([A-Za-z_]\w*)\s*(?:<[^>]*>)?\(/;
      const sigAt = (l: string) => { if (!/^ {2}\S/.test(l)) return null; const m = SIG.exec(afterDecorators(l).trimStart()); return m && !/^(?:if|for|while|switch|return|catch|constructor)$/.test(m[1]) ? m[1] : null; };
      const sigs: number[] = [];
      body.forEach((l, i) => { if (sigAt(l)) sigs.push(i); });
      const methods = sigs.map((s, k) => {
        let d = s; while (d > 0 && /^ {2}@/.test(body[d - 1]) && !sigAt(body[d - 1])) d--;
        const next = k + 1 < sigs.length ? sigs[k + 1] : body.length;
        let nd = next; while (nd > s + 1 && /^ {2}@/.test(body[nd - 1]) && !sigAt(body[nd - 1])) nd--;
        const own = body[s];
        return { name: sigAt(own)!, deco: [...body.slice(d, s), own.slice(0, own.length - afterDecorators(own).length)].join('\n'), text: body.slice(s, nd).join('\n') };
      });
      const byName = new Map(methods.map((m) => [m.name, m]));
      const authenticates = (m: { text: string }, depth: number, seen: Set<string>): boolean => {
        if (AUTH.test(m.text)) return true;
        if (depth === 0) return false;
        for (const c of m.text.matchAll(/this\.(\w+)\(/g)) {
          const callee = byName.get(c[1]);
          if (callee && !seen.has(c[1])) { seen.add(c[1]); if (authenticates(callee, depth - 1, seen)) return true; }
        }
        return false;
      };
      const clsPublic = /@Public\(\)/.test(cdeco);
      const clsGuard = /@UseGuards\(/.test(cdeco);
      for (const m of methods) {
        const rv = VERBS.exec(m.deco);
        if (!rv) continue;
        if (!clsPublic && !/@Public\(\)/.test(m.deco)) continue;
        const route = [prefix, rv[2] ?? rv[3] ?? ''].filter(Boolean).join('/');
        const stance = clsGuard || /@UseGuards\(/.test(m.deco) ? 'GUARDED' : authenticates(m, 2, new Set([m.name])) ? 'AUTHENTICATING' : TOKEN.test(m.text) ? 'TOKEN_BEARER' : 'OPEN';
        out.push({ file: f.file, cls: cname, route: `${rv[1].toUpperCase()} ${route}`, handler: m.name, stance });
      }
    });
  }
  return out.sort((x, y) => `${x.file}|${x.route}`.localeCompare(`${y.file}|${y.route}`));
}

/** A route in these namespaces is for signed partners or operators: never open. */
export const NEVER_OPEN = /^(?:GET|POST|PUT|PATCH|DELETE) (?:partner|ops|admin)\//;
/** Reviewed OPEN public routes by file: how many, and why they are open. A new open route fails until a reviewer registers it. Reviewed from route shape, decorators and handler bodies (CODE-READ), not from behaviour. */
export const OPEN_REGISTER: ReadonlyArray<{ file: string; count: number; why: string }> = [
  { file: 'booking/booking.controller.ts', count: 1, why: 'CONTENT: hold duration policy, no organisation data' },
  { file: 'catalog/catalog.controller.ts', count: 9, why: 'DISCOVERY: search, counts, districts, profile, slots, view counter, specialties, sponsored placeholder; the listing gate and market are enforced by the service and guarded by g01-w463-provider-read-paths' },
  { file: 'professional/professional.controller.ts', count: 2, why: 'DISCOVERY: public practitioner directory and profile (published, verified, in-date only; offers follow the listing gate)' },
  { file: 'provider-runtime/provider-health.ts', count: 1, why: 'HEALTH: service liveness, no data' },
  { file: 'site-plans/site-plans.controller.ts', count: 1, why: 'CONTENT: public plan catalogue of a market' },
  { file: 'widget/widget.controller.ts', count: 1, why: 'ENTRY: widget session issue, bound to the registered embedding origin and the organisation allow-list' },
];

export function violations(hs: PublicHandler[], register: typeof OPEN_REGISTER): string[] {
  const bad: string[] = [];
  for (const h of hs) if (h.stance === 'OPEN' && NEVER_OPEN.test(h.route)) bad.push(`${h.file} ${h.handler} is OPEN under a signed or operator namespace: ${h.route}`);
  const open = new Map<string, number>();
  for (const h of hs) if (h.stance === 'OPEN') open.set(h.file, (open.get(h.file) ?? 0) + 1);
  for (const [file, n] of open) { const r = register.find((x) => x.file === file); if (!r) bad.push(`${file}: ${n} OPEN public route(s) not registered`); else if (r.count !== n) bad.push(`${file}: ${n} OPEN, register says ${r.count}`); }
  for (const r of register) if (!open.has(r.file)) bad.push(`${r.file}: registered but no OPEN public route left (trim the register)`);
  return bad;
}

describe('S12-R021 provider-services public routes: every @Public() handler is guarded, authenticates, bears a token, or is a reviewed open route', () => {
  const hs = publicHandlers(files());
  it('every public handler is classified; the open ones equal the reviewed register and none sits under partner/, ops/ or admin/', () => {
        expect(violations(hs, OPEN_REGISTER)).toEqual([]);
  });
  it('red-first: the scanner flags a synthetic open partner route, an unregistered open route and a stale register row; it accepts guarded, authenticating and token routes', () => {
    const src = (t: string) => [{ file: 'x/x.controller.ts', text: t }];
    const ctl = (route: string, method: string) => `@Controller('${route}')\nexport class XController {\n  @Public() @Get('a') ${method}\n}\n`;
    const open = publicHandlers(src(ctl('partner/x', 'view(@Req() req: never) { return this.svc.read(); }')));
    expect(open.map((h) => h.stance)).toEqual(['OPEN']);
    expect(violations(open, [{ file: 'x/x.controller.ts', count: 1, why: 't' }])).toEqual(['x/x.controller.ts view is OPEN under a signed or operator namespace: GET partner/x/a']);
    expect(violations(publicHandlers(src(ctl('public/x', 'view() { return 1; }'))), [])).toEqual(['x/x.controller.ts: 1 OPEN public route(s) not registered']);
    expect(violations([], [{ file: 'gone.ts', count: 1, why: 't' }])).toEqual(['gone.ts: registered but no OPEN public route left (trim the register)']);
    expect(publicHandlers(src(ctl('partner/x', 'view(@Req() req: never) { return this.auth.authenticate(req); }'))).map((h) => h.stance)).toEqual(['AUTHENTICATING']);
    expect(publicHandlers(src(ctl('partner/x', 'view(@Req() req: never) { return this.who(req); }\n  private who(req: never) { return authenticatePartnerOrg(req); }'))).map((h) => h.stance)).toEqual(['AUTHENTICATING']);
    expect(publicHandlers(src(`@UseGuards(SomeGuard)\n${ctl('partner/x', 'view() { return 1; }')}`)).map((h) => h.stance)).toEqual(['GUARDED']);
    expect(publicHandlers(src(ctl('public/x', "view(@Headers('x-waitlist-token') t: string) { return t; }"))).map((h) => h.stance)).toEqual(['TOKEN_BEARER']);
  });
});
