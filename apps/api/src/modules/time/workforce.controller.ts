import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import {
  createOptOutSchema,
  createShiftSwapSchema,
  decideOvertimeSchema,
  decideShiftSwapSchema,
  overtimeNoteSchema,
  overtimePolicySchema,
  respondShiftSwapSchema,
  withdrawOptOutSchema,
  workingTimeSettingsSchema,
  type CreateOptOutInput,
  type CreateShiftSwapInput,
  type DecideOvertimeInput,
  type DecideShiftSwapInput,
  type OvertimePolicy,
  type WorkingTimeSettings,
} from '@lexisora/shared';
import { RequirePerm } from '../../core/auth/decorators';
import { ZodPipe } from '../../core/http/zod.pipe';
import { WorkforceService } from './services/workforce.service';

/** Overtime, shift swaps and working-time monitoring. Fine-grained checks live in the service. */
@Controller('workforce')
export class WorkforceController {
  constructor(private readonly svc: WorkforceService) {}

  @Get('overtime/policy')
  @RequirePerm('attendance.self', 'attendance.manage')
  otPolicy() {
    return this.svc.overtimePolicy();
  }

  @Put('overtime/policy')
  @RequirePerm('attendance.manage')
  saveOtPolicy(@Body(new ZodPipe(overtimePolicySchema)) dto: OvertimePolicy) {
    return this.svc.saveOvertimePolicy(dto);
  }

  @Get('overtime/mine')
  @RequirePerm('attendance.self')
  myOvertime(@Query('month') month?: string) {
    return this.svc.myOvertime(month);
  }

  @Get('overtime/team')
  @RequirePerm('attendance.regularize.approve', 'attendance.manage')
  teamOvertime(@Query('status') status = 'PENDING', @Query('month') month?: string) {
    return this.svc.teamOvertime(['PENDING', 'APPROVED', 'REJECTED', 'ALL'].includes(status) ? status : 'PENDING', month);
  }

  @Put('overtime/:id/note')
  @RequirePerm('attendance.self')
  note(@Param('id') id: string, @Body(new ZodPipe(overtimeNoteSchema)) dto: { note: string }) {
    return this.svc.noteOvertime(id, dto.note);
  }

  @Post('overtime/:id/decide')
  @RequirePerm('attendance.regularize.approve', 'attendance.manage')
  decideOt(@Param('id') id: string, @Body(new ZodPipe(decideOvertimeSchema)) dto: DecideOvertimeInput) {
    return this.svc.decideOvertime(id, dto);
  }

  @Get('swaps')
  @RequirePerm('attendance.self', 'attendance.manage')
  swaps() {
    return this.svc.swaps();
  }

  @Post('swaps')
  @RequirePerm('attendance.self')
  createSwap(@Body(new ZodPipe(createShiftSwapSchema)) dto: CreateShiftSwapInput) {
    return this.svc.createSwap(dto);
  }

  @Post('swaps/:id/respond')
  @RequirePerm('attendance.self')
  respond(@Param('id') id: string, @Body(new ZodPipe(respondShiftSwapSchema)) dto: { accept: boolean }) {
    return this.svc.respondSwap(id, dto.accept);
  }

  @Post('swaps/:id/decide')
  @RequirePerm('attendance.regularize.approve', 'attendance.manage')
  decideSwap(@Param('id') id: string, @Body(new ZodPipe(decideShiftSwapSchema)) dto: DecideShiftSwapInput) {
    return this.svc.decideSwap(id, dto);
  }

  @Post('swaps/:id/cancel')
  @RequirePerm('attendance.self')
  cancelSwap(@Param('id') id: string) {
    return this.svc.cancelSwap(id);
  }

  @Get('working-time')
  @RequirePerm('attendance.manage')
  workingTime() {
    return this.svc.workingTime();
  }

  @Put('working-time/settings')
  @RequirePerm('attendance.manage')
  saveWt(@Body(new ZodPipe(workingTimeSettingsSchema)) dto: WorkingTimeSettings) {
    return this.svc.saveWorkingTimeSettings(dto);
  }

  @Post('working-time/opt-outs')
  @RequirePerm('attendance.manage')
  addOptOut(@Body(new ZodPipe(createOptOutSchema)) dto: CreateOptOutInput) {
    return this.svc.addOptOut(dto);
  }

  @Post('working-time/opt-outs/:id/withdraw')
  @RequirePerm('attendance.manage')
  withdraw(@Param('id') id: string, @Body(new ZodPipe(withdrawOptOutSchema)) dto: { withdrawnOn: string }) {
    return this.svc.withdrawOptOut(id, dto.withdrawnOn);
  }
}
