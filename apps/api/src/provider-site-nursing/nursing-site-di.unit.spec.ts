import { Test } from '@nestjs/testing';
import { PrismaService } from '@kiorly/platform/prisma/prisma.service';
import { AppModule } from '../app.module';
it('resolves the Nursing module dependency graph inside AppModule', async () => {
  const m = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PrismaService).useValue({ $connect: async () => undefined }).compile();
  expect(m).toBeDefined();
});
