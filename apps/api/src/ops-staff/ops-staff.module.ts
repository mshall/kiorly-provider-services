import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { OpsStaffRegistrationInterceptor } from './ops-staff-registration.interceptor';

/** Reports console users served by this service to the marketplace round-robin (the `opsStaff` handle is bound by OwnerClientsModule when the marketplace handles are remote; unbound = no-op). */
@Module({ providers: [{ provide: APP_INTERCEPTOR, useClass: OpsStaffRegistrationInterceptor }] })
export class OpsStaffModule {}
