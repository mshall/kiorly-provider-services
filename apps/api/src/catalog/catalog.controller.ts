import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@kiorly/platform/common/auth';
import { badRequest, conflict } from '@kiorly/platform/common/errors';
import { FlagsService, RequiresFlag } from '@kiorly/platform/control-plane/control-plane-public';
import { ProviderMarketGate } from '../provider-availability/provider-market.gate';
import { productForProvider } from '../provider-availability/provider-market.gate.core';
import { CatalogService, SearchParams } from './catalog.service';
import { CareTypeDto, HomeDistrictDto, ProviderProfileDto, ProviderSlotsDto, SearchResultDto, SponsoredResultDto, ViewResultDto } from './catalog.dto';
import { normalizeDistrict, ServiceLocation } from './provider-mapper';
import { SpecialtyDto } from '@kiorly/platform/common/shared.dto';

const num = (v?: string) => (v === undefined || v === '' ? undefined : Number(v));

@ApiTags('catalog')
@Controller()
export class CatalogController {
  constructor(private readonly svc: CatalogService, private readonly marketGate: ProviderMarketGate, private readonly flags: FlagsService) {}

  @ApiOkResponse({ type: SearchResultDto })

  @Public() @Get('search/providers')
  @ApiOperation({ summary: 'KXM-DS-01..04/06 search; emergency keywords return 123 guidance and no results' })
  search(
    @Query('q') q?: string, @Query('specialty') specialty?: string, @Query('governorate') governorate?: string, @Query('area') area?: string,
    @Query('minFee') minFee?: string, @Query('maxFee') maxFee?: string, @Query('gender') gender?: string, @Query('language') language?: string,
    @Query('minRating') minRating?: string, @Query('acceptsDeposit') acceptsDeposit?: string, @Query('nextAvailable') nextAvailable?: string,
    @Query('sort') sort?: string, @Query('lat') lat?: string, @Query('lng') lng?: string, @Query('maxDistanceKm') maxDistanceKm?: string,
    @Query('page') page?: string, @Query('pageSize') pageSize?: string, @Query('subSpecialty') subSpecialty?: string,
    @Query('careType') careType?: string, @Query('serviceLocation') serviceLocation?: string, @Query('district') district?: string, @Query('profession') profession?: string, @Query('market') market?: string,
  ) {
    if (sort && !['earliest', 'distance', 'rating', 'fee'].includes(sort)) throw badRequest('INVALID_SORT', 'sort must be earliest|distance|rating|fee');
    if (nextAvailable && !['today', 'tomorrow', 'week'].includes(nextAvailable)) throw badRequest('INVALID_NEXT_AVAILABLE', 'nextAvailable must be today|tomorrow|week');
    const p: SearchParams = {
      q, specialty, subSpecialty, governorate, area, gender, language, nextAvailable: nextAvailable as SearchParams['nextAvailable'], sort: sort as SearchParams['sort'],
      minFee: num(minFee), maxFee: num(maxFee), minRating: num(minRating), lat: num(lat), lng: num(lng), maxDistanceKm: num(maxDistanceKm), page: num(page), pageSize: num(pageSize),
      acceptsDeposit: acceptsDeposit === undefined ? undefined : acceptsDeposit === 'true',
      careType, serviceLocation, district, profession, market,
    };
    return this.svc.search(p);
  }

  /** The same search with the filters in a POST body, so what a patient typed never appears in a URL, a proxy or an access log. Read-only: no state changes. */
  @ApiOkResponse({ type: SearchResultDto })
  @Public() @Post('search/providers/query') @HttpCode(200)
  @ApiOperation({ summary: 'Same as GET search/providers with the filters in the body (private search terms stay out of URLs and access logs)' })
  searchPrivate(@Body() b: Record<string, unknown> = {}) {
    const g = (k: string) => (b[k] === undefined || b[k] === null || b[k] === '' ? undefined : String(b[k]).slice(0, 200));
    return this.search(g('q'), g('specialty'), g('governorate'), g('area'), g('minFee'), g('maxFee'), g('gender'), g('language'), g('minRating'), g('acceptsDeposit'), g('nextAvailable'), g('sort'), g('lat'), g('lng'), g('maxDistanceKm'), g('page'), g('pageSize'), g('subSpecialty'), g('careType'), g('serviceLocation'), g('district'), g('profession'), g('market'));
  }

  @ApiOkResponse({ type: SpecialtyDto, isArray: true })

  @Public() @Get('specialties') @ApiOperation({ summary: 'Specialty codes with AR/EN labels; with ?market=<cc> the subset that market chose in its onboarding wizard (the whole catalogue when it chose none)' })
  specialties(@Query('market') market?: string) { return this.svc.specialties(market); }

  @ApiOkResponse({ type: ProviderProfileDto })

  @Public() @Get('providers/:id') @ApiOperation({ summary: 'KXM-PR-01/02/04 provider profile' })
  profile(@Param('id') id: string, @Query('channel') channel?: string) { return this.svc.profile(id, channel); }

  @ApiOkResponse({ type: ProviderSlotsDto })

  @Public() @Get('providers/:id/slots') @ApiOperation({ summary: 'KXM-BK-01 slots from Kiorly (60 s cache)' })
  async slots(@Param('id') id: string, @Query('typeId') typeId: string, @Query('from') from?: string, @Query('to') to?: string, @Query('serviceLocation') serviceLocation?: string, @Query('district') district?: string, @Query('lat') lat?: string, @Query('lng') lng?: string, @Query('channel') channel?: string) {
    if (!typeId) throw badRequest('TYPE_REQUIRED', 'typeId required');
    const p = await this.svc.getPublicRow(id);
    // AH-C3 slice 2 (D-AR PMA): detail route C4. Channel unknown = Marketplace mode; a recognised direct channel is provider-owned.
    await this.marketGate.assertChannelAccess({ market: p.market, product: productForProvider(p), channel, operationClass: 'C4', providerOrgId: p.tenantId ?? undefined, branchId: p.clinicId ?? undefined });
    const f = from ? new Date(from) : new Date();
    const t = to ? new Date(to) : new Date(f.getTime() + 7 * 86400_000);
    if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) throw badRequest('INVALID_RANGE', 'invalid from/to');
    if (t.getTime() <= f.getTime()) throw badRequest('INVALID_RANGE', 'to must be after from'); // a reversed window used to reach Kiorly and come back as a 500
    if (t.getTime() - f.getTime() > 92 * 86400_000) throw badRequest('RANGE_TOO_LARGE', 'ask for at most 92 days of slots at a time');
    const loc = (serviceLocation ? String(serviceLocation).toUpperCase() : 'IN_CLINIC') as ServiceLocation;
    if (!['IN_CLINIC', 'HOME'].includes(loc)) throw badRequest('INVALID_SERVICE_LOCATION', 'serviceLocation must be IN_CLINIC|HOME');
    let d: string | undefined;
    if (loc === 'HOME') {
      // KXMHV02: home slots need kiorly.home_visits + a home-enabled provider + a district; out-of-zone is 422 OUT_OF_COVERAGE (never an empty list)
      await this.flags.assertEnabled('kiorly.home_visits', { market: p.market });
      d = normalizeDistrict(district) ?? undefined;
      if (!d) throw badRequest('DISTRICT_REQUIRED', 'Home slots need the patient district code (e.g. nasr-city)');
      if (!this.svc.isHomeEnabled(p)) throw conflict('HOME_NOT_OFFERED', 'This provider does not offer home visits');
      if (!this.svc.coversDistrict(p, d)) throw await this.svc.outOfCoverage(p, d);
    }
    await this.svc.track('slot_viewed', { providerId: id, serviceLocation: loc, district: d, careType: p.careType });
    return { providerId: id, typeId, serviceLocation: loc, district: d ?? null, slots: await this.svc.slots(p, typeId, f, t, { serviceLocation: loc, district: d, lat: num(lat), lng: num(lng) }) };
  }

  @ApiOkResponse({ type: CareTypeDto, isArray: true })

  @Public() @Get('care-types') @ApiOperation({ summary: 'KXMDS01 care-type categories (Doctors · Physiotherapy · Home nursing) with enabled state (flags kiorly.category.*)' })
  careTypes(@Query('market') market?: string) { return this.svc.careTypes(market ?? 'EG'); }

  @ApiOkResponse({ type: HomeDistrictDto, isArray: true })

  @Public() @Get('home/districts') @ApiOperation({ summary: 'KXMHV02 districts with at least one home-enabled provider (district level only)' })
  homeDistricts() { return this.svc.homeDistricts(); }

  @ApiOkResponse({ type: ViewResultDto })

  @Public() @Post('providers/:id/view') @HttpCode(200) @ApiOperation({ summary: 'KXM-DS-08 count a profile view (pushed daily to Kiorly)' })
  view(@Param('id') id: string) { return this.svc.recordProfileView(id); }

  @ApiOkResponse({ type: SponsoredResultDto })

  @Public() @Get('search/sponsored') @RequiresFlag('kiorly.sponsored_listings') @ApiOperation({ summary: 'Sponsored listings (P3, flag kiorly.sponsored_listings). No sponsorship commercial terms exist yet (NEEDS_HUMAN): always empty, always labelled' })
  sponsored() { return { items: [], sponsored: true, label: 'SPONSORED' }; }
}
