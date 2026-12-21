import { Test } from '@nestjs/testing';
import { AppModule } from '../app.module';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
it('the whole application graph resolves with the Dental module wired (guards against missing imports)', async () => {
  const m = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PrismaService).useValue({ $connect: async () => {}, $disconnect: async () => {}, onModuleInit: async () => {} }).compile();
  expect(m).toBeDefined();
}, 120000);
