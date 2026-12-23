import { SVC } from '@kiorly/platform/common/ports/service-handles';
import { Global, Module } from '@nestjs/common';
import { KiorlyModule } from '@kiorly/platform/kiorly-link/kiorly-public';
import { WaitlistController } from './waitlist.controller';
import { WaitlistService } from './waitlist.service';
import { WaitlistWebhookRoutes } from './waitlist-webhook.routes';

@Global()
@Module({ imports: [KiorlyModule], controllers: [WaitlistController], providers: [{ provide: SVC.waitlist, useExisting: WaitlistService }, WaitlistService, WaitlistWebhookRoutes], exports: [SVC.waitlist, WaitlistService] })
export class WaitlistModule {}

declare module '@kiorly/platform/common/ports/service-handles' {
  interface ServiceHandles {
    waitlist: WaitlistService;
  }
}
