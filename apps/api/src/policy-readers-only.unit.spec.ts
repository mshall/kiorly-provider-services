/**
 * P12-04: the policy admin routes (`GET /admin/policy`, `PUT` and `DELETE /admin/policy/{key}`) belong to the policy owner (kernel, P12-08), not to this
 * service. This service keeps the in-process policy readers (`CatalogService`, `PharmacyService`) through `PolicyReadersModule` (no controller).
 * No database: module metadata, DI metadata and the committed OpenAPI document.
 */
import { MODULE_METADATA } from '@nestjs/common/constants';
import { PolicyModule, PolicyReadersModule, PolicyService } from '@kiorly/platform/policy/policy-public';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppModule } from './app.module';
import { CatalogService } from './catalog/catalog.service';
import { PharmacyService } from './pharmacy/pharmacy.service';

describe('policy readers only (P12-04)', () => {
  it('the composition root mounts PolicyReadersModule and not PolicyModule', () => {
    const imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule) as unknown[];
    expect(imports).toContain(PolicyReadersModule);
    expect(imports).not.toContain(PolicyModule);
  });

  it('the readers module declares no controller and exports the PolicyService the two readers inject', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, PolicyReadersModule)).toBeUndefined();
    expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, PolicyReadersModule)).toContain(PolicyService);
    for (const reader of [CatalogService, PharmacyService]) {
      const params = Reflect.getMetadata('design:paramtypes', reader) as unknown[];
      expect(params).toContain(PolicyService);
    }
  });

  it('the committed OpenAPI document declares no admin/policy path', () => {
    const doc = JSON.parse(readFileSync(join(__dirname, '..', 'openapi', 'kiorly-provider.v1.openapi.json'), 'utf8')) as { paths: Record<string, unknown> };
    expect(Object.keys(doc.paths).filter((p) => p.includes('/admin/policy'))).toEqual([]);
  });
});
