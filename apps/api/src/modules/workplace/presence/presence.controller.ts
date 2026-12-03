import { Body, Controller, Get, Put } from '@nestjs/common';
import { presenceSetSchema, type PresenceSetInput } from '@lexisora/shared';
import { ZodPipe } from '../../../core/http/zod.pipe';
import { PresenceService } from './presence.service';

/** Availability (Teams-style). Every signed-in user can read everyone's status and set their own. */
@Controller('presence')
export class PresenceController {
  constructor(private readonly presence: PresenceService) {}

  @Get()
  list() {
    return this.presence.list();
  }

  @Get('me')
  me() {
    return this.presence.me();
  }

  @Put('me')
  set(@Body(new ZodPipe(presenceSetSchema)) dto: PresenceSetInput) {
    return this.presence.set(dto);
  }
}
