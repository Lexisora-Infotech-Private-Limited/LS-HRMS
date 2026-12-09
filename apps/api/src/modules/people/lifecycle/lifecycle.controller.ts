import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import {
  careerMoveSchema,
  confirmProbationSchema,
  decideResignationSchema,
  extendContractSchema,
  extendProbationSchema,
  lifecycleSettingsSchema,
  submitResignationSchema,
  type CareerMoveInput,
  type ConfirmProbationInput,
  type DecideResignationInput,
  type ExtendContractInput,
  type ExtendProbationInput,
  type LifecycleSettings,
  type SubmitResignationInput,
} from '@lexisora/shared';
import { RequirePerm } from '../../../core/auth/decorators';
import { ZodPipe } from '../../../core/http/zod.pipe';
import { LifecycleService } from './lifecycle.service';

/**
 * Probation, promotions / transfers, contracts and resignations. Who may act is checked in the
 * service (HR for decisions; the employee for their own resignation; profile relationship for
 * the Career tab).
 */
@Controller()
export class LifecycleController {
  constructor(private readonly svc: LifecycleService) {}

  @Get('lifecycle/settings')
  @RequirePerm('employees.manage', 'compliance.view')
  settings() {
    return this.svc.settings();
  }

  @Put('lifecycle/settings')
  @RequirePerm('employees.manage')
  saveSettings(@Body(new ZodPipe(lifecycleSettingsSchema)) dto: LifecycleSettings) {
    return this.svc.saveSettings(dto);
  }

  @Get('employees/:id/career')
  @RequirePerm('dashboard.view')
  career(@Param('id') id: string) {
    return this.svc.career(id);
  }

  @Post('employees/:id/probation/confirm')
  @RequirePerm('employees.manage')
  confirm(@Param('id') id: string, @Body(new ZodPipe(confirmProbationSchema)) dto: ConfirmProbationInput) {
    return this.svc.confirmProbation(id, dto);
  }

  @Post('employees/:id/probation/extend')
  @RequirePerm('employees.manage')
  extend(@Param('id') id: string, @Body(new ZodPipe(extendProbationSchema)) dto: ExtendProbationInput) {
    return this.svc.extendProbation(id, dto);
  }

  @Post('employees/:id/contract/extend')
  @RequirePerm('employees.manage')
  extendContract(@Param('id') id: string, @Body(new ZodPipe(extendContractSchema)) dto: ExtendContractInput) {
    return this.svc.extendContract(id, dto);
  }

  @Post('employees/:id/career-move')
  @RequirePerm('employees.manage')
  move(@Param('id') id: string, @Body(new ZodPipe(careerMoveSchema)) dto: CareerMoveInput) {
    return this.svc.move(id, dto);
  }

  @Get('resignations')
  @RequirePerm('employees.manage', 'employees.view')
  list(@Query('status') status?: string) {
    return this.svc.resignations(status);
  }

  @Post('resignations')
  @RequirePerm('dashboard.view')
  submit(@Body(new ZodPipe(submitResignationSchema)) dto: SubmitResignationInput) {
    return this.svc.submitResignation(dto);
  }

  @Post('resignations/:id/withdraw')
  @RequirePerm('dashboard.view')
  withdraw(@Param('id') id: string) {
    return this.svc.withdrawResignation(id);
  }

  @Post('resignations/:id/decide')
  @RequirePerm('employees.manage')
  decide(@Param('id') id: string, @Body(new ZodPipe(decideResignationSchema)) dto: DecideResignationInput) {
    return this.svc.decideResignation(id, dto);
  }
}
