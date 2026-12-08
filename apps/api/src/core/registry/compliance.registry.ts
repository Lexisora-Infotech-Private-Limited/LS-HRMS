import { Controller, Get, Injectable, Logger } from '@nestjs/common';
import type { ComplianceItem, ComplianceOverview } from '@lexisora/shared';
import { RequirePerm } from '../auth/decorators';
import { requireContext, type RequestContext } from '../context/request-context';

type ComplianceProvider = (ctx: RequestContext) => Promise<ComplianceItem[]>;

const SEVERITY_ORDER = { overdue: 0, due: 1, ok: 2 } as const;

/**
 * Compliance centre: every domain registers what can lapse or fall due in its area
 * (right to work, contracts, documents, probation, policies, training, tax filings, HMRC
 * payroll uploads…). Providers check the caller's own permissions and return only what that
 * person may see; one failing provider never hides the others.
 */
@Injectable()
export class ComplianceRegistry {
  private readonly log = new Logger('Compliance');
  private readonly providers: { name: string; fn: ComplianceProvider }[] = [];

  register(name: string, fn: ComplianceProvider) {
    this.providers.push({ name, fn });
  }

  async overview(): Promise<ComplianceOverview> {
    const ctx = requireContext();
    const lists = await Promise.all(
      this.providers.map((p) =>
        p.fn(ctx).catch((e) => {
          this.log.error(`Compliance provider ${p.name} failed: ${(e as Error).message}`);
          return [] as ComplianceItem[];
        }),
      ),
    );
    const items = sortCompliance(lists.flat());
    return {
      items,
      overdue: items.filter((i) => i.severity === 'overdue').reduce((s, i) => s + i.count, 0),
      due: items.filter((i) => i.severity === 'due').reduce((s, i) => s + i.count, 0),
      generatedAt: new Date().toISOString(),
    };
  }
}

/** Overdue first, then due soon (earliest date first), then the all-clear rows. */
export function sortCompliance(items: ComplianceItem[]): ComplianceItem[] {
  return [...items].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.area.localeCompare(b.area));
}

@Controller('compliance')
export class ComplianceController {
  constructor(private readonly registry: ComplianceRegistry) {}

  @Get('overview')
  @RequirePerm('compliance.view')
  overview() {
    return this.registry.overview();
  }
}
