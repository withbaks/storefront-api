import { Module } from '@nestjs/common';
import { AuditService } from '../admin/audit.service';
import { AuthModule } from '../auth/auth.module';
import { JobsModule } from '../jobs/jobs.module';
import { TeamAdminController, TeamAuthController } from './team.controller';
import { TeamService } from './team.service';

@Module({
  imports: [JobsModule, AuthModule],
  controllers: [TeamAdminController, TeamAuthController],
  providers: [TeamService, AuditService],
  exports: [TeamService],
})
export class TeamModule {}
