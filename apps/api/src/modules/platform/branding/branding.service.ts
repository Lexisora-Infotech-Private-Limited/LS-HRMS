import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  DEFAULT_LOGIN_BRANDING,
  LOGIN_LAYOUTS,
  loginBrandingOf,
  type LoginBranding,
  DEFAULT_FONT_KEY,
  FIXED_PALETTES,
  LEGACY_PALETTES,
  fontPairOf,
  ORIGINAL_PALETTE_ID,
  isOriginalBrand,
  type BrandPalette,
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

type Palette = { id: string; name: string; primary: string; secondary: string };

const publicLogoUrl = (id: string | null) => (id ? `/api/v1/files/${id}/public` : null);
/** "Split · brand left" (default) for the audit trail. */
const layoutName = (l: LoginBranding | null) => `${LOGIN_LAYOUTS.find((x) => x.key === (l ?? DEFAULT_LOGIN_BRANDING).layout)?.name ?? 'Split'}${l ? '' : ' (default)'}`;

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

  // ── built-in palettes (fixed; "Lexisora original" is always the default) ──

  private paletteList(): BrandPalette[] {
    return FIXED_PALETTES.map((x) => ({ ...x, isDefault: x.id === ORIGINAL_PALETTE_ID }));
  }

  /** The built-in palette with exactly these colours; stock colours count as the original. */
  private matchPalette(primary: string, secondary: string): Palette | null {
    if (isOriginalBrand(primary, secondary)) return FIXED_PALETTES[0]!;
    return FIXED_PALETTES.find((x) => x.primary === primary.toLowerCase() && x.secondary === secondary.toLowerCase()) ?? null;
  }

  /** Name of a published theme for the history list. */
  private paletteName(key: string | null, primary: string, secondary: string): string | null {
    const m = this.matchPalette(primary, secondary);
    if (m) return m.name;
    const p = primary.toLowerCase();
    const s = secondary.toLowerCase();
    return LEGACY_PALETTES.find((x) => x.id === key || (x.primary === p && x.secondary === s))?.name ?? null;
  }

  private tenant() {
    return this.prisma.raw.tenant.findUniqueOrThrow({ where: { id: requireContext().tenantId } });
  }

  private async plan(): Promise<PlanCode> {
    return effectivePlan(await this.prisma.subscription.findFirst({ select: { planCode: true, status: true } }));
  }

  async get(): Promise<BrandingDto> {
    const [t, plan, versions] = await Promise.all([this.tenant(), this.plan(), this.prisma.brandingVersion.findMany({ orderBy: { version: 'desc' }, take: 8 })]);
    const current = versions.find((v) => v.status === 'PUBLISHED') ?? null;
    const live = this.matchPalette(t.brandAccent, t.brandAccent2);
    // Stock colours are shown as the original palette they render as.
    const original = live?.id === ORIGINAL_PALETTE_ID;
    return {
      presetKey: live?.id ?? null,
      primaryHex: original ? FIXED_PALETTES[0]!.primary : t.brandAccent,
      secondaryHex: original ? FIXED_PALETTES[0]!.secondary : t.brandAccent2,
      fontKey: fontPairOf(t.brandFont).key,
      logoFileId: t.logoFileId,
      logoUrl: publicLogoUrl(t.logoFileId),
      productName: t.brandName,
      tenantName: t.name,
      domain: t.domain,
      login: loginBrandingOf(t.brandLogin),
      loginIsDefault: t.brandLogin === null,
      loginLogoUrl: publicLogoUrl(loginBrandingOf(t.brandLogin).logoFileId ?? null),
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
        fontKey: fontPairOf(v.fontKey).key,
        productName: v.productName,
        domain: v.domain,
        publishedAt: v.publishedAt.toISOString(),
        publishedByName: v.publishedByName,
        paletteName: this.paletteName(v.presetKey, v.primaryHex, v.secondaryHex),
        login: v.login === null ? null : loginBrandingOf(v.login),
        hasLogo: !!v.logoFileId,
      })),
      palettes: this.paletteList(),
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
    const preset = this.matchPalette(primary, secondary);
    const presetKey = preset?.id ?? null;
    // Font pairing: left out keeps the current one; the built-in classic pair is stored as null.
    const fontKey = input.fontKey === undefined ? t.brandFont : input.fontKey && input.fontKey !== DEFAULT_FONT_KEY ? input.fontKey : null;
    // Login design: left out keeps the current one, null resets to the default; its logo is made public like the app logo.
    const currentLogin = t.brandLogin === null ? null : loginBrandingOf(t.brandLogin);
    let login: LoginBranding | null = input.login === undefined ? currentLogin : input.login;
    if (login?.logoFileId && login.logoFileId !== currentLogin?.logoFileId) login = { ...login, logoFileId: await this.publicLogo(login.logoFileId) };
    const loginJson = (login ?? undefined) as Prisma.InputJsonValue | undefined;
    const last =await this.prisma.brandingVersion.findFirst({ orderBy: { version: 'desc' }, select: { version: true } });
    const version = (last?.version ?? 0) + 1;
    await this.prisma.raw.$transaction([
      this.prisma.raw.brandingVersion.updateMany({ where: { tenantId: t.id, status: 'PUBLISHED' }, data: { status: 'ARCHIVED' } }),
      this.prisma.raw.brandingVersion.create({
        data: { tenantId: t.id, version, status: 'PUBLISHED', presetKey, primaryHex: primary, secondaryHex: secondary, fontKey, logoFileId, productName, domain: input.domain, login: loginJson, publishedById: ctx.userId ?? null, publishedByName: ctx.userName ?? null },
      }),
      this.prisma.raw.tenant.update({
        where: { id: t.id },
        data: { brandAccent: primary, brandAccent2: secondary, brandFont: fontKey, logoFileId, brandName: productName, domain: input.domain, slug: d.slug!, brandLogin: loginJson ?? Prisma.DbNull },
      }),
    ]);

    const presetName = preset?.name ?? `Custom ${primary} / ${secondary}`;
    await this.audit.record({
      action: reason ? 'branding.restored' : 'branding.published',
      entity: 'Tenant',
      entityId: t.id,
      meta: {
        summary: `${reason ?? 'Published theme'} v${version} · ${presetName}`,
        changes: {
          primary: [t.brandAccent, primary],
          secondary: [t.brandAccent2, secondary],
          font: [fontPairOf(t.brandFont).name, fontPairOf(fontKey).name],
          logo: [t.logoFileId ? 'set' : 'none', logoFileId ? (logoFileId === t.logoFileId ? 'unchanged' : 'new') : 'none'],
          productName: [t.brandName, productName],
          domain: [t.domain, input.domain],
          loginLayout: [layoutName(currentLogin), layoutName(login)],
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
      {
        presetKey: v.presetKey,
        primaryHex: v.primaryHex,
        secondaryHex: v.secondaryHex,
        fontKey: v.fontKey,
        logoFileId: v.logoFileId,
        productName: v.productName,
        domain: t.domain,
        login: v.login === null ? null : loginBrandingOf(v.login),
      },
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
