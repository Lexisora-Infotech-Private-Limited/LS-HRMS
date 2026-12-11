import { describe, expect, it } from 'vitest';
import { canApproveNow, isAutoApproveDesignation, requestStatusLabel, toRequestRow, type RequestWithRefs } from './leave.common';

describe('auto-approve designations (CEO, MD…)', () => {
  const settings = { autoApproveDesignationIds: ['des-ceo', 'des-md'] };
  it('approves only the listed designations', () => {
    expect(isAutoApproveDesignation(settings, 'des-ceo')).toBe(true);
    expect(isAutoApproveDesignation(settings, 'des-md')).toBe(true);
    expect(isAutoApproveDesignation(settings, 'des-engineer')).toBe(false);
  });
  it('never approves someone with no designation, or when none are set', () => {
    expect(isAutoApproveDesignation(settings, null)).toBe(false);
    expect(isAutoApproveDesignation({ autoApproveDesignationIds: [] }, 'des-ceo')).toBe(false);
  });
});

// Priya applies; Neha is her Reporting Manager (the approver); Kavya is HR; Rohit is Admin.
const req = (stage: 'MANAGER' | 'HR'): RequestWithRefs => ({
  id: 'lr1',
  requestNo: 'LV-2026-00001',
  employeeId: 'emp-priya',
  leaveTypeId: 'el',
  fromDate: new Date('2026-12-20T00:00:00Z'),
  toDate: new Date('2026-12-21T00:00:00Z'),
  halfDay: 'NONE',
  days: 2,
  lopDays: 0,
  reason: null,
  status: 'PENDING',
  approverEmployeeId: 'emp-neha',
  createdAt: new Date('2026-12-08T00:00:00Z'),
  decidedAt: null,
  decisionNote: null,
  approvalStage: stage,
  managerApprovedByName: stage === 'HR' ? 'Neha Kapoor' : null,
  employee: { fullName: 'Priya Sharma', empCode: 'LX-0142', department: null },
  leaveType: { code: 'EL', name: 'Earned leave' },
});
const neha = { employeeId: 'emp-neha', isHr: false, isAdmin: false };
const kavya = { employeeId: 'emp-kavya', isHr: true, isAdmin: false };
const rohit = { employeeId: 'emp-rohit', isHr: true, isAdmin: true };
const priya = { employeeId: 'emp-priya', isHr: false, isAdmin: false };

describe('single-level approval (default)', () => {
  it('the approver or HR approves; nobody approves their own request', () => {
    expect(canApproveNow({ ...neha, twoLevel: false }, req('MANAGER'))).toBe(true);
    expect(canApproveNow({ ...kavya, twoLevel: false }, req('MANAGER'))).toBe(true);
    expect(canApproveNow({ ...priya, twoLevel: false }, req('MANAGER'))).toBe(false);
  });
});

describe('two-level approval: Reporting Manager, then HR', () => {
  it('manager step: only the Reporting Manager (or Admin); HR waits', () => {
    expect(canApproveNow({ ...neha, twoLevel: true }, req('MANAGER'))).toBe(true);
    expect(canApproveNow({ ...kavya, twoLevel: true }, req('MANAGER'))).toBe(false);
    expect(canApproveNow({ ...rohit, twoLevel: true }, req('MANAGER'))).toBe(true);
  });

  it('HR step: HR (or Admin); the manager is done', () => {
    expect(canApproveNow({ ...neha, twoLevel: true }, req('HR'))).toBe(false);
    expect(canApproveNow({ ...kavya, twoLevel: true }, req('HR'))).toBe(true);
    expect(canApproveNow({ ...rohit, twoLevel: true }, req('HR'))).toBe(true);
  });

  it('nobody approves their own request, Admin included', () => {
    expect(canApproveNow({ ...priya, twoLevel: true }, req('MANAGER'))).toBe(false);
    expect(canApproveNow({ ...rohit, twoLevel: true }, { ...req('HR'), employeeId: 'emp-rohit' })).toBe(false);
  });

  it('labels the step and only lets the right person act', () => {
    expect(requestStatusLabel('PENDING', 'MANAGER')).toBe('Pending RM');
    expect(requestStatusLabel('PENDING', 'HR')).toBe('Pending HR');
    expect(requestStatusLabel('APPROVED', 'HR')).toBe('Approved');
    const atHr = toRequestRow(req('HR'), 'Neha Kapoor', { ...neha, twoLevel: true, today: '2026-12-08' });
    expect(atHr.statusLabel).toBe('Pending HR');
    expect(atHr.managerApprovedByName).toBe('Neha Kapoor');
    expect(atHr.can.approve).toBe(false);
    expect(atHr.can.reject).toBe(false);
    const forHr = toRequestRow(req('HR'), 'Neha Kapoor', { ...kavya, twoLevel: true, today: '2026-12-08' });
    expect(forHr.can.approve).toBe(true);
    expect(forHr.can.reject).toBe(true);
    // HR can still turn a request down while it is with the manager, but not approve it yet.
    const hrEarly = toRequestRow(req('MANAGER'), 'Neha Kapoor', { ...kavya, twoLevel: true, today: '2026-12-08' });
    expect(hrEarly.can.approve).toBe(false);
    expect(hrEarly.can.reject).toBe(true);
  });
});
