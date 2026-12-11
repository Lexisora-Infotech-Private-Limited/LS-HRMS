import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import {
  createExpenseSchema,
  decideExpenseSchema,
  expenseListQuery,
  expensePolicySchema,
  markExpensePaidSchema,
  type CreateExpenseInput,
  type DecideExpenseInput,
  type ExpenseListQuery,
  type ExpensePolicy,
  type MarkExpensePaidInput,
} from '@lexisora/shared';
import { RequirePerm } from '../../../core/auth/decorators';
import { ZodPipe } from '../../../core/http/zod.pipe';
import { ExpensesService } from './expenses.service';

/** Expense claims: employees claim, approvers decide, HR / finance pays (payroll or outside). */
@Controller('expenses')
export class ExpensesController {
  constructor(private readonly svc: ExpensesService) {}

  @Get('policy')
  @RequirePerm('expenses.self', 'expenses.approve', 'expenses.manage')
  policy() {
    return this.svc.policy();
  }

  @Put('policy')
  @RequirePerm('expenses.manage')
  savePolicy(@Body(new ZodPipe(expensePolicySchema)) dto: ExpensePolicy) {
    return this.svc.savePolicy(dto);
  }

  @Get('mine')
  @RequirePerm('expenses.self')
  mine() {
    return this.svc.mine();
  }

  @Post()
  @RequirePerm('expenses.self')
  create(@Body(new ZodPipe(createExpenseSchema)) dto: CreateExpenseInput) {
    return this.svc.create(dto);
  }

  @Post(':id/cancel')
  @RequirePerm('expenses.self')
  cancel(@Param('id') id: string) {
    return this.svc.cancel(id);
  }

  @Get()
  @RequirePerm('expenses.approve', 'expenses.manage')
  list(@Query(new ZodPipe(expenseListQuery)) q: ExpenseListQuery) {
    return this.svc.list(q);
  }

  @Post(':id/decide')
  @RequirePerm('expenses.approve', 'expenses.manage')
  decide(@Param('id') id: string, @Body(new ZodPipe(decideExpenseSchema)) dto: DecideExpenseInput) {
    return this.svc.decide(id, dto);
  }

  @Post(':id/mark-paid')
  @RequirePerm('expenses.manage')
  markPaid(@Param('id') id: string, @Body(new ZodPipe(markExpensePaidSchema)) dto: MarkExpensePaidInput) {
    return this.svc.markPaid(id, dto);
  }
}
