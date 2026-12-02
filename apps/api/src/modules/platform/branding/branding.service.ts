import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import {
  BRAND_PRESETS,
  STARTER_PALETTES,
  brandPalettePatchSchema,
  brandPaletteSchema,
  type BrandPalette,
  type BrandPaletteInput,
  type BrandPalettePatch,
  PLAN_RANK,
  ROOT_DOMAIN,
  formatDate,
  normalizeLoginDomain,
  publishBrandingSchema,
  slugOfDomain,
  type BrandingDto,
  type DomainCheckDto,
  type PlanCode,
  type PublishBrandingInput,
} from '@lexisora/shared';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { requireContext } from '../../../core/context/request-context';
import { AuditService } from '../../../core/audit/audit.service';
import { NotificationsService } from '../../../core/notifications/notifications.service';
import { RealtimeGateway } from '../../../core/realtime/realtime.gateway';
import { StorageService } from '../../../core/storage/storage.service';
import { SettingsService } from '../../../core/settings/settings.service';
import { RequirePerm } from '../../../core/auth/decorators';
import { ZodPipe } from '../../../core/http/zod.pipe';
import { AppError, badRequest, notFound } from '../../../core/http/errors';
import { effectivePlan } from '../rbac/rbac.logic';
import { slugProblem } from '../tenants/tenants.logic';
import { checkLogo, presetFor } from './branding.logic';

/** Saved palettes of a workspace (Setting). */
const PALETTES_KEY = 'branding.palettes';
type StoredPalette = { id: string; name: string; primary: string; secondary: string };
type PaletteStore = { items: StoredPalette[]; defaultId: string };

const publicLogoUrl = (id: string | null) => (id ? `/api/v1/files/${id}/public` : null);

/**
 * White-label theme (`branding.manage`, Growth+): palette, logo, product name and login domain.
 * "Publish theme" writes the tenant's brand fields (served by /auth/me, applied live by the web)
 * and keeps a version history for "Restore".
 */
@Injectable()
export class BrandingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeGateway,
    private readonly settings: SettingsService,
  ) {}

  // ── saved palettes (per workspace) ─────────────────────────────────────

  private async paletteStore(): Promise<PaletteStore> {
    const v = await this.settings.get<PaletteStore | null>(PALETTES_KEY, null);
    if (v?.items?.length) return { items: v.items, defaultId: v.items.some((x) => x.id === v.defaultId) ? v.defaultId : v.items[0]!.id };
    return { items: STARTER_PALETTES.map((x) => ({ ...x })), defaultId: STARTER_PALETTES[0]!.id };
  }

  /** Palettes for the page: default first, then in the order they were added. */
  private paletteList(st: PaletteStore): BrandPalette[] {
    const list = st.items.map((x) => ({ ...x, isDefault: x.id === st.defaultId }));
    return [...list.filter((x) => x.isDefault), ...list.filter((x) => !x.isDefault)];
  }

  private matchPalette(st: PaletteStore, primary: string, secondary: string): StoredPalette | null {
    return st.items.find((x) => x.primary.toLowerCase() === primary.toLowerCase() && x.secondary.toLowerCase() === secondary.toLowerCase()) ?? null;
  }

  async addPalette(input: BrandPaletteInput): Promise<BrandingDto> {
    const st = await this.paletteStore();
    if (st.items.length >= 12) throw new AppError(409, 'PALETTE_LIMIT', 'Up to 12 palettes can be saved; delete one first.');
    if (st.items.some((x) => x.name.toLowerCase() === input.name.toLowerCase())) throw new AppError(409, 'PALETTE_NAME', `A palette called "${input.name}" already exists.`);
    const id = `pal-${Date.now().toString(36)}`;
    st.items.push({ id, name: input.name, primary: input.primary.toLowerCase(), secondary: input.secondary.toLowerCase() });
    await this.settings.set(PALETTES_KEY, st);
    await this.audit.record({ action: 'branding.palette.added', entity: 'Tenant', entityId: requireContext().tenantId, meta: { name: input.name } });
    return this.get();
  }

  async updatePalette(id: string, input: BrandPalettePatch): Promise<BrandingDto> {
    const st = await this.paletteStore();
    const p = st.items.find((x) => x.id === id);
    if (!p) throw new AppError(404, 'NOT_FOUND', 'Palette not found');
    if (input.name && st.items.some((x) => x.id !== id && x.name.toLowerCase() === input.name!.toLowerCase())) throw new AppError(409, 'PALETTE_NAME', `A palette called "${input.name}" already exists.`);
    if (input.name) p.name = input.name;
    if (input.primary) p.primary = input.primary.toLowerCase();
    if (input.secondary) p.secondary = input.secondary.toLowerCase();
    await this.settings.set(PALETTES_KEY, st);
    await this.audit.record({ action: 'branding.palette.updated', entity: 'Tenant', entityId: requireContext().tenantId, meta: { id, name: p.name } });
    return this.get();
  }

  async deletePalette(id: string): Promise<BrandingDto> {
    const st = await this.paletteStore();
    if (!st.items.some((x) => x.id === id)) throw new AppError(404, 'NOT_FOUND', 'Palette not found');
    if (st.defaultId === id) throw new AppError(409, 'PALETTE_DEFAULT', 'The default palette cannot be deleted. Set another palette as default first.');
    st.items = st.items.filter((x) => x.id !== id);
    await this.settings.set(PALETTES_KEY, st);
    await this.audit.record({ action: 'branding.palette.deleted', entity: 'Tenant', entityId: requireContext().tenantId, meta: { id } });
    return this.get();
  }

  async setDefaultPalette(id: string): Promise<BrandingDto> {
    const st = await this.paletteStore();
    const p = st.items.find((x) => x.id === id);
    if (!p) throw new AppError(404, 'NOT_FOUND', 'Palette not found');
    st.defaultId = id;
    await this.settings.set(PALETTES_KEY, st);
    await this.audit.record({ action: 'branding.palette.default', entity: 'Tenant', entityId: requireContext().tenantId, meta: { id, name: p.name } });
    // The default palette is also the live theme: publish it straight away (logo, product name and
    // login domain stay as they are). Skipped when it is already live, or the plan has no branding.
    const t = await this.tenant();
    const live = t.brandAccent.toLowerCase() === p.primary.toLowerCase() && t.brandAccent2.toLowerCase() === p.secondary.toLowerCase();
    // Only a theme a person published counts (the automatic sign-up v1 has no publisher).
    const published = (await this.prisma.brandingVersion.count({ where: { status: 'PUBLISHED', OR: [{ publishedById: { not: null } }, { version: { gt: 1 } }] } })) > 0;
    if ((!live || !published) && PLAN_RANK[await this.plan()] >= PLAN_RANK.GROWTH) {
      return this.publish({ presetKey: p.id, primaryHex: p.primary, secondaryHex: p.secondary, logoFileId: t.logoFileId, productName: t.brandName, domain: t.domain });
    }
    return this.get();
  }

  private tenant() {
    return this.prisma.raw.tenant.findUniqueOrThrow({ where: { id: requireContext().tenantId } });
  }

  private async plan(): Promise<PlanCode> {
    return effectivePlan(await this.prisma.subscription.findFirst({ select: { planCode: true, status: true } }));
  }

  async get(): Promise<BrandingDto> {
    const [t, plan, versions, st] = await Promise.all([this.tenant(), this.plan(), this.prisma.brandingVersion.findMany({ orderBy: { version: 'desc' }, take: 8 }), this.paletteStore()]);
    const nameOf = (key: string | null, primary: string, secondary: string) =>
      st.items.find((x) => x.id === key)?.name ?? this.matchPalette(st, primary, secondary)?.name ?? null;
    const current = versions.find((v) => v.status === 'PUBLISHED') ?? null;
    return {
      presetKey: this.matchPalette(st, t.brandAccent, t.brandAccent2)?.id ?? null,
      primaryHex: t.brandAccent,
      secondaryHex: t.brandAccent2,
      logoFileId: t.logoFileId,
      logoUrl: publicLogoUrl(t.logoFileId),
      productName: t.brandName,
      tenantName: t.name,
      domain: t.domain,
      version: current?.version ?? null,
      publishedAt: current?.publishedAt.toISOString() ?? null,
      publishedByName: current?.publishedByName ?? null,
      locked: PLAN_RANK[plan] < PLAN_RANK.GROWTH,
      planCode: plan,
      versions: versions.map((v) => ({
        id: v.id,
        version: v.version,
        status: v.status,
        presetKey: v.presetKey,
        primaryHex: v.primaryHex,
        secondaryHex: v.secondaryHex,
        productName: v.productName,
        domain: v.domain,
        publishedAt: v.publishedAt.toISOString(),
        publishedByName: v.publishedByName,
        paletteName: nameOf(v.presetKey, v.primaryHex, v.secondaryHex),
      })),
      palettes: this.paletteList(st),
    };
  }

  /** Why `domain` can't be this workspace's login address, or null + its slug. */
  private async domainProblem(domain: string, tenantId: string): Promise<{ slug: string | null; problem: string | null; status: number; code: string }> {
    const slug = slugOfDomain(domain);
    if (!slug) return { slug: null, problem: `Custom domains are available on Enterprise. Use an address like yourcompany.${ROOT_DOMAIN}`, status: 400, code: 'CUSTOM_DOMAIN_NOT_AVAILABLE' };
    const p = slugProblem(slug);
    if (p) return { slug, problem: p, status: 400, code: 'DOMAIN_INVALID' };
    const taken = await this.prisma.raw.tenant.findFirst({ where: { id: { not: tenantId }, OR: [{ domain }, { slug }] }, select: { id: true } });
    if (taken) return { slug, problem: `${domain} is already taken`, status: 409, code: 'DOMAIN_TAKEN' };
    return { slug, problem: null, status: 200, code: 'OK' };
  }

  async domainCheck(raw: string): Promise<DomainCheckDto> {
    const domain = normalizeLoginDomain(raw || '');
    const r = await this.domainProblem(domain, requireContext().tenantId);
    return { domain, available: !r.problem, message: r.problem ?? `${domain} is available` };
  }

  /** Copy an uploaded (private) logo into a public, validated brand asset. */
  private async publicLogo(fileId: string): Promise<string> {
    const { row, data } = await this.storage.read(fileId);
    if (!row.isPrivate && row.category === 'brand-logo') return row.id;
    const check = checkLogo(row.mime, data);
    if (!check.ok) throw badRequest(check.message, 'LOGO_INVALID');
    const saved = await this.storage.save({ data: check.data, filename: row.filename, mime: row.mime, category: 'brand-logo', isPrivate: false });
    return saved.id;
  }

  async publish(input: PublishBrandingInput, reason?: string): Promise<BrandingDto> {
    const ctx = requireContext();
    const t = await this.tenant();
    if (PLAN_RANK[await this.plan()] < PLAN_RANK.GROWTH) {
      throw new AppError(402, 'FEATURE_NOT_IN_PLAN', 'Branding is available on Growth. Upgrade to publish your own theme.');
    }
    const d = await this.domainProblem(input.domain, t.id);
    if (d.problem) throw new AppError(d.status, d.code, d.problem);
    const primary = input.primaryHex.toLowerCase();
    const secondary = input.secondaryHex.toLowerCase();
    const logoFileId = input.logoFileId ? (input.logoFileId === t.logoFileId ? t.logoFileId : await this.publicLogo(input.logoFileId)) : null;
    const productName = input.productName?.trim() || null;
    // A preset is recorded only when the colours really are that preset ("Custom" otherwise).
    const st = await this.paletteStore();
    const presetKey = this.matchPalette(st, primary, secondary)?.id ?? null;
    const last = await this.prisma.brandingVersion.findFirst({ orderBy: { version: 'desc' }, select: { version: true } });
    const version = (last?.version ?? 0) + 1;
    await this.prisma.raw.$transaction([
      this.prisma.raw.brandingVersion.updateMany({ where: { tenantId: t.id, status: 'PUBLISHED' }, data: { status: 'ARCHIVED' } }),
      this.prisma.raw.brandingVersion.create({
        data: { tenantId: t.id, version, status: 'PUBLISHED', presetKey, primaryHex: primary, secondaryHex: secondary, logoFileId, productName, domain: input.domain, publishedById: ctx.userId ?? null, publishedByName: ctx.userName ?? null },
      }),
      this.prisma.raw.tenant.update({ where: { id: t.id }, data: { brandAccent: primary, brandAccent2: secondary, logoFileId, brandName: productName, domain: input.domain, slug: d.slug! } }),
    ]);

    const presetName = st.items.find((p) => p.id === presetKey)?.name ?? `Custom ${primary} / ${secondary}`;
    await this.audit.record({
      action: reason ? 'branding.restored' : 'branding.published',
      entity: 'Tenant',
      entityId: t.id,
      meta: {
        summary: `${reason ?? 'Published theme'} v${version} · ${presetName}`,
        changes: {
          primary: [t.brandAccent, primary],
          secondary: [t.brandAccent2, secondary],
          logo: [t.logoFileId ? 'set' : 'none', logoFileId ? (logoFileId === t.logoFileId ? 'unchanged' : 'new') : 'none'],
          productName: [t.brandName, productName],
          domain: [t.domain, input.domain],
        },
      },
    });
    const others = (await this.notifications.usersWithPermission('branding.manage')).filter((u) => u !== ctx.userId);
    await this.notifications.notify({ userIds: others, type: 'branding.published', title: `${ctx.userName ?? 'An admin'} published a new theme (v${version})`, body: presetName, link: '/branding', from: 'Branding' });
    if (input.domain !== t.domain) {
      await this.audit.record({ action: 'domain.slug_changed', entity: 'Tenant', entityId: t.id, meta: { summary: `Login domain changed from ${t.domain} to ${input.domain}`, from: t.domain, to: input.domain } });
      const everyone = await this.prisma.user.findMany({ where: { status: 'ACTIVE' }, select: { id: true } });
      await this.notifications.notify({
        userIds: everyone.map((u) => u.id).filter((u) => u !== ctx.userId),
        type: 'tenant.domain_changed',
        title: `Sign in at ${input.domain} from now on`,
        body: `${t.name} moved its workspace address from ${t.domain} on ${formatDate(new Date())}. Update the workspace field in the desktop tracker and your bookmarks.`,
        link: '/branding',
        from: 'Admin',
        email: true,
      });
    }
    this.realtime.toTenant(t.id, 'branding.updated', { version });
    return this.get();
  }

  async restore(versionId: string): Promise<BrandingDto> {
    const v = await this.prisma.brandingVersion.findUnique({ where: { id: versionId } });
    if (!v) throw notFound('Theme version');
    const t = await this.tenant();
    return this.publish(
      { presetKey: v.presetKey, primaryHex: v.primaryHex, secondaryHex: v.secondaryHex, logoFileId: v.logoFileId, productName: v.productName, domain: t.domain },
      `Restored v${v.version} as`,
    );
  }
}

@Controller('branding')
@RequirePerm('branding.manage')
export class BrandingController {
  constructor(private readonly branding: BrandingService) {}

  @Get()
  get() {
    return this.branding.get();
  }

  @Get('domain-check')
  domainCheck(@Query('domain') domain: string) {
    return this.branding.domainCheck(domain ?? '');
  }

  @Post('palettes')
  @HttpCode(200)
  addPalette(@Body(new ZodPipe(brandPaletteSchema)) dto: BrandPaletteInput) {
    return this.branding.addPalette(dto);
  }

  @Patch('palettes/:id')
  updatePalette(@Param('id') id: string, @Body(new ZodPipe(brandPalettePatchSchema)) dto: BrandPalettePatch) {
    return this.branding.updatePalette(id, dto);
  }

  @Delete('palettes/:id')
  deletePalette(@Param('id') id: string) {
    return this.branding.deletePalette(id);
  }

  @Post('palettes/:id/default')
  @HttpCode(200)
  setDefaultPalette(@Param('id') id: string) {
    return this.branding.setDefaultPalette(id);
  }

  @Post('publish')
  @HttpCode(200)
  publish(@Body(new ZodPipe(publishBrandingSchema)) dto: PublishBrandingInput) {
    return this.branding.publish(dto);
  }

  @Post('versions/:id/restore')
  @HttpCode(200)
  restore(@Param('id') id: string) {
    return this.branding.restore(id);
  }
}
