/**
 * Plan / subscription rules that core and the People domain must respect, filled in by the
 * Platform module at start-up (core and People can't import Platform — ARCHITECTURE §5).
 * Before Platform registers them, every hook is a no-op so nothing is blocked.
 */
export const entitlementHooks: {
  /** Permissions the tenant's plan includes (paid-plan keys are dropped on Free or after a downgrade). */
  planPermissions?: (tenantId: string, permissions: readonly string[]) => Promise<string[]>;
  /** Throws 402 SEAT_LIMIT when adding one more user would exceed the tenant's seats. */
  assertSeatFree?: (tenantId: string) => Promise<void>;
  /** True when the workspace is suspended (by Lexisora or for non-payment): no sign-in, no requests. */
  isSuspended?: (tenantId: string) => Promise<boolean>;
} = {};

export async function planPermissions(tenantId: string, permissions: readonly string[]): Promise<string[]> {
  return entitlementHooks.planPermissions ? entitlementHooks.planPermissions(tenantId, permissions) : [...permissions];
}

export async function assertSeatFree(tenantId: string): Promise<void> {
  await entitlementHooks.assertSeatFree?.(tenantId);
}

export async function isWorkspaceSuspended(tenantId: string): Promise<boolean> {
  return entitlementHooks.isSuspended ? entitlementHooks.isSuspended(tenantId) : false;
}
