import { promises as dns } from 'node:dns';
import type { DnsObservation } from './registry-core';
import type { DnsProbe } from './provider-domains.service';

const safe = async <T>(f: () => Promise<T>, empty: T): Promise<T> => { try { return await f(); } catch (e) { const c = (e as { code?: string }).code; if (c === 'ENODATA' || c === 'ENOTFOUND' || c === 'ESERVFAIL' || c === 'ETIMEOUT') return empty; throw e; } };
/** Real resolver. Used only for hosts the provider connected themselves; tests never point it at example or customer names. */
export class NodeDnsProbe implements DnsProbe {
  async txt(name: string): Promise<string[]> { return (await safe(() => dns.resolveTxt(name), [] as string[][])).map((c) => c.join('')); }
  async routing(host: string): Promise<DnsObservation> {
    const [cname, a, aaaa, caa] = await Promise.all([
      safe(() => dns.resolveCname(host), [] as string[]), safe(() => dns.resolve4(host), [] as string[]), safe(() => dns.resolve6(host), [] as string[]),
      safe(() => dns.resolveCaa(host), [] as Array<{ issue?: string; issuewild?: string }>),
    ]);
    return { cname, a, aaaa, caa: caa.flatMap((r) => [r.issue ? `issue ${r.issue}` : '', r.issuewild ? `issuewild ${r.issuewild}` : ''].filter(Boolean)) };
  }
}
