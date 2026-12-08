import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  DEFAULT_ID_CARD_BG_FIT,
  DEFAULT_ID_CARD_PHOTO_FRAME,
  ID_CARD_FONTS,
  idCardFontAvg,
  idCardFontCss,
  TEXT_CASES,
  TEXT_CASE_LABELS,
  applyTextCase,
  IDCARD_BINDING_LABELS,
  IDCARD_BINDINGS,
  idCardBgPlacement,
  idCardDrawOrder,
  idCardShrinks,
  idCardShapePath,
  idCardPhotoPlacement,
  formatDate,
  formatTime,
  idCardFieldLabel,
  idCardLabelsToText,
  idCardTextToLabels,
  layoutIdCardText,
  type IdCardBgFit,
  type IdCardPhotoFrame,
  type IdCardBinding,
  type IdCardElement,
  type IdCardPreviewData,
  type IdCardRow,
  type IdCardSettings,
  type IdCardTemplateDto,
  type IdCardTemplateInput,
} from '@lexisora/shared';
import '@fontsource/montserrat/400.css';
import '@fontsource/montserrat/700.css';
import '@fontsource/poppins/400.css';
import '@fontsource/poppins/700.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/700.css';
import '@fontsource/open-sans/400.css';
import '@fontsource/open-sans/700.css';
import '@fontsource/roboto/400.css';
import '@fontsource/roboto/700.css';
import '@fontsource/lato/400.css';
import '@fontsource/lato/700.css';
import '@fontsource/nunito/400.css';
import '@fontsource/nunito/700.css';
import '@fontsource/raleway/400.css';
import '@fontsource/raleway/700.css';
import '@fontsource/playfair-display/400.css';
import '@fontsource/playfair-display/700.css';
import '@fontsource/merriweather/400.css';
import '@fontsource/merriweather/700.css';
import '@fontsource/lora/400.css';
import '@fontsource/lora/700.css';
import '@fontsource/oswald/400.css';
import '@fontsource/oswald/700.css';
import '@fontsource/dancing-script/400.css';
import '@fontsource/dancing-script/700.css';
import { authUrl, download, fileUrl, uploadFile } from '@/lib/api';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { FormModal, type FieldDef } from '@/components/form';
import { DataTable, type Column } from '@/components/table';
import { ConfirmDialog, ErrorBlock, Loading, Modal, Seg, Tag } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { SearchBox } from '@/components/premium';
import { lookupsFor, peopleApi, peopleKeys, type PrintBatchRow } from '../api';
import { RC_DLG, RcAvatar, RcDlgTitle, RcHero, RcSeg } from '../recruit-ui';
import { QrScanPageDrawer, VisitingCardAccessPanel } from './VcardSettingsPanels';
import '../people.css';
import '../designer-premium.css';

/**
 * ID card designer (M10): elements palette, CR80 front/back canvas with draggable, resizable
 * fields bound to employee data (1 mm snap), templates, properties panel; card generation,
 * print-vendor batches and the cards register. Server renders the same template JSON to
 * 300-DPI PNG/PDF (pdfkit) with a QR that opens the public verify page.
 */

type Tab = 'designer' | 'cards' | 'batches';
type Side = 'front' | 'back';
type Draft = { name: string; orientation: 'PORTRAIT' | 'LANDSCAPE'; front: IdCardElement[]; back: IdCardElement[]; frontBgFileId: string | null; backBgFileId: string | null; frontBgFit: IdCardBgFit; backBgFit: IdCardBgFit };

const K = {
  templates: [...peopleKeys.idcards, 'templates'] as const,
  settings: [...peopleKeys.idcards, 'settings'] as const,
  generatable: [...peopleKeys.idcards, 'generatable'] as const,
  vcardTemplate: [...peopleKeys.vcard, 'template'] as const,
  batches: [...peopleKeys.idcards, 'batches'] as const,
  preview: (id: string) => [...peopleKeys.idcards, 'preview', id] as const,
  list: (status: string, q: string) => [...peopleKeys.idcards, 'list', status, q] as const,
};
const INVALIDATE = [[...peopleKeys.idcards]];
const DIMS = { PORTRAIT: { w: 53.98, h: 85.6 }, LANDSCAPE: { w: 85.6, h: 53.98 } } as const;
/** The visiting card is 3.5 × 2 in. */
const VCARD_DIMS = { w: 88.9, h: 50.8 } as const;
const FAMILY = { serif: "'Times New Roman', 'Liberation Serif', Times, serif", sans: "Arial, 'Liberation Sans', Helvetica, sans-serif" };
const PT_TO_MM = 25.4 / 72;

/** Status pill colour family (premium kit: .em-status s-*). */
const STATUS_PILL: Record<string, string> = { QUEUED: 's-notice', READY: 's-other', SENT_TO_PRINT: 's-intern', PRINTED: 's-other', ISSUED: 's-active', REVOKED: 's-deleted', SURRENDERED: 's-exited', REPLACED: 's-exited', VOID: 's-exited' };
const BATCH_LABEL: Record<string, string> = { QUEUED: 'Queued', SENT: 'Sent', ACKNOWLEDGED: 'Acknowledged', DELIVERED: 'Delivered', FAILED: 'Failed' };
const BATCH_PILL: Record<string, string> = { QUEUED: 's-notice', SENT: 's-intern', ACKNOWLEDGED: 's-other', DELIVERED: 's-active', FAILED: 's-deleted' };
function StatusPill({ cls, title, children }: { cls: string | undefined; title?: string; children: ReactNode }) {
  return (
    <span className={`em-status ${cls ?? 's-exited'}`} title={title}>
      <i />
      {children}
    </span>
  );
}
/** Palette tile glyph per element key. */
const PALETTE_ICON: Record<string, IconName> = {
  photo: 'camera',
  name: 'user',
  designation: 'briefcase',
  code: 'hash',
  blood: 'heart',
  qr: 'grid',
  logo: 'building',
  dob: 'cake',
  mobile: 'phone',
  address: 'mapPin',
  email: 'send',
  emergency: 'lifebuoy',
  department: 'users',
  company: 'tag',
  companyAddress: 'mapPin',
  static: 'pen',
  signature: 'scroll',
  image: 'upload',
  shape: 'layers',
};

// ── Element palette (wireframe idEls + spec extras) ───────────────────────

type Font = NonNullable<IdCardElement['font']>;
const font = (size: number, family: Font['family'] = 'sans', color = '#201f1d', align: Font['align'] = 'center', weight: Font['weight'] = 'normal'): Font => ({ size, family, color, align, weight });
type PaletteItem = { key: string; label: string; make: (W: number) => Omit<IdCardElement, 'id'> };
const textEl = (label: string, binding: IdCardBinding | null, w: number, h: number, f: Font, text?: string, type: IdCardElement['type'] = 'TEXT'): Omit<IdCardElement, 'id'> => ({
  type,
  label,
  binding,
  text: text ?? null,
  xMm: 0,
  yMm: 0,
  wMm: w,
  hMm: h,
  z: 1,
  font: f,
});
const PALETTE: PaletteItem[] = [
  { key: 'photo', label: 'Photo', make: () => ({ type: 'PHOTO', label: 'Photo', binding: 'employee.photo', xMm: 0, yMm: 0, wMm: 22, hMm: 25.6, z: 1 }) },
  { key: 'name', label: 'Full name', make: (W) => textEl('Full name', 'employee.full_name', W - 4, 8, font(22, 'serif')) },
  { key: 'designation', label: 'Designation', make: (W) => textEl('Designation', 'employee.designation', W - 4, 5, font(9, 'sans', '#605d5d')) },
  { key: 'code', label: 'Employee ID', make: (W) => textEl('Employee ID', 'employee.emp_code', W - 4, 5, font(9)) },
  { key: 'blood', label: 'Blood group', make: () => textEl('Blood group', 'employee.blood_group', 30, 5, font(9)) },
  { key: 'qr', label: 'QR code', make: () => ({ type: 'QR', label: 'QR code', binding: 'qr.verify_url', xMm: 0, yMm: 0, wMm: 21, hMm: 21, z: 1 }) },
  { key: 'logo', label: 'Company logo', make: (W) => ({ type: 'LOGO', label: 'Company logo', binding: 'tenant.logo', xMm: 0, yMm: 0, wMm: Math.min(40, W - 4), hMm: 8, z: 1, font: font(13, 'serif') }) },
  { key: 'dob', label: 'Date of birth', make: () => textEl('Date of birth', 'employee.dob', 30, 5, font(9, 'sans', '#201f1d', 'left')) },
  { key: 'mobile', label: 'Mobile number', make: () => textEl('Mobile number', 'employee.mobile', 30, 5, font(9, 'sans', '#201f1d', 'left')) },
  { key: 'address', label: 'Address', make: (W) => textEl('Address', 'employee.address', W - 8, 14, font(8, 'sans', '#201f1d', 'left')) },
  { key: 'email', label: 'Email', make: (W) => textEl('Email', 'employee.email', W - 8, 5, font(8, 'sans', '#201f1d', 'left')) },
  { key: 'emergency', label: 'Emergency contact', make: (W) => textEl('Emergency contact', 'settings.emergency_line', W - 6, 4, font(7.5)) },
];
const PALETTE_MORE: PaletteItem[] = [
  { key: 'static', label: 'Static text', make: (W) => textEl('Static text', null, Math.min(40, W - 4), 5, font(8), 'Your text', 'STATIC') },
  { key: 'signature', label: 'Signature', make: (W) => textEl('Signature', null, W - 10, 5, font(7.5), 'Authorised signatory', 'SIGNATURE') },
  { key: 'image', label: 'Image (upload)', make: () => ({ type: 'IMAGE', label: 'Image', fileId: null, xMm: 0, yMm: 0, wMm: 14, hMm: 14, z: 1 }) },
  { key: 'shape', label: 'Shape', make: () => ({ type: 'SHAPE', label: 'Shape', xMm: 0, yMm: 0, wMm: 20, hMm: 2, fill: '#b68235', z: 0 }) },
];
const ALL_PALETTE = [...PALETTE, ...PALETTE_MORE];

/** A visiting card carries only these details (no photo, employee ID, blood group, birth date or signature). */
const VCARD_BINDINGS: IdCardBinding[] = ['employee.full_name', 'employee.designation', 'employee.department', 'employee.email', 'employee.mobile', 'tenant.name', 'tenant.address'];
const VCARD_PALETTE: PaletteItem[] = [
  { key: 'name', label: 'Full name', make: (W) => textEl('Full name', 'employee.full_name', W - 12, 8, font(20, 'serif', '#201f1d', 'left')) },
  { key: 'designation', label: 'Designation', make: (W) => textEl('Designation', 'employee.designation', W - 12, 5, font(9, 'sans', '#8a6326', 'left')) },
  { key: 'department', label: 'Department', make: () => textEl('Department', 'employee.department', 40, 5, font(9, 'sans', '#605d5d', 'left')) },
  { key: 'email', label: 'Email', make: () => textEl('Email', 'employee.email', 45, 5, font(8, 'sans', '#201f1d', 'left')) },
  { key: 'mobile', label: 'Mobile number', make: () => textEl('Mobile number', 'employee.mobile', 36, 5, font(8, 'sans', '#201f1d', 'left')) },
  { key: 'company', label: 'Company name', make: (W) => textEl('Company name', 'tenant.name', W - 40, 7, font(12, 'serif', '#201f1d', 'left')) },
  { key: 'companyAddress', label: 'Company address', make: (W) => textEl('Company address', 'tenant.address', W - 12, 8, font(7.5, 'sans', '#605d5d', 'left')) },
  { key: 'logo', label: 'Company logo', make: () => ({ type: 'LOGO', label: 'Company logo', binding: 'tenant.logo', xMm: 0, yMm: 0, wMm: 30, hMm: 9, z: 1, font: font(13, 'serif') }) },
  { key: 'qr', label: 'QR code', make: () => ({ type: 'QR', label: 'QR code', binding: 'qr.verify_url', xMm: 0, yMm: 0, wMm: 16, hMm: 16, z: 1 }) },
];
const VCARD_MORE: PaletteItem[] = PALETTE_MORE.filter((p) => p.key !== 'signature');

const TEXT_BINDINGS = IDCARD_BINDINGS.filter((b) => !['employee.photo', 'tenant.logo', 'qr.verify_url'].includes(b));
function bindingOptions(type: IdCardElement['type']): IdCardBinding[] {
  if (type === 'PHOTO') return ['employee.photo'];
  if (type === 'QR') return ['qr.verify_url'];
  if (type === 'LOGO') return ['tenant.logo'];
  return TEXT_BINDINGS;
}

// ── Rendering helpers (mirror the server renderer: card-render.ts) ────────

function fitFontSize(text: string, sizePt: number, widthMm: number): number {
  const w = text.length * sizePt * 0.52 * PT_TO_MM;
  if (w <= widthMm || !text) return sizePt;
  return Math.max(5, Math.floor(((sizePt * widthMm) / w) * 10) / 10);
}
/** Typed text with {{employee values}} filled from the preview employee; a missing value shows as {Label}. */
function fillPreview(text: string, data: IdCardPreviewData | undefined): { text: string; placeholder: boolean } {
  let placeholder = false;
  const out = text.replace(/\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g, (_, k: string) => {
    const v = (data as Record<string, string | null> | undefined)?.[k];
    if (v) return v;
    placeholder = true;
    return `{${(IDCARD_BINDING_LABELS as Record<string, string>)[k] ?? k}}`;
  });
  return { text: out, placeholder };
}
/** What the text box shows for a text element: its typed text, with any bound field as [Label]. */
const editText = (el: IdCardElement) => idCardTextToLabels(`${el.text ?? ''}${el.binding ? `{{${el.binding}}}` : ''}`);
function elementText(el: IdCardElement, data: IdCardPreviewData | undefined): { text: string; placeholder: boolean } {
  const r = rawElementText(el, data);
  return r.placeholder || (el.type !== 'TEXT' && el.type !== 'STATIC') ? r : { ...r, text: applyTextCase(r.text, el.textCase) };
}
function rawElementText(el: IdCardElement, data: IdCardPreviewData | undefined): { text: string; placeholder: boolean } {
  if (el.type === 'STATIC') return fillPreview(el.text ?? '', data);
  if (el.type === 'SIGNATURE') return { text: el.text || 'Authorised signatory', placeholder: false };
  if (el.type === 'LOGO') return { text: data?.['tenant.name'] ?? 'Company', placeholder: false };
  if (el.binding) {
    const v = data?.[el.binding];
    const pre = fillPreview(el.text ?? '', data);
    return v ? { text: `${pre.text}${v}`, placeholder: pre.placeholder } : { text: `${pre.text}{${IDCARD_BINDING_LABELS[el.binding] ?? el.binding}}`, placeholder: true };
  }
  return fillPreview(el.text ?? '', data);
}
const round1 = (n: number) => Math.round(n * 10) / 10;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const newId = (k: string) => `${k}-${Math.random().toString(36).slice(2, 7)}`;
const toDraft = (t: IdCardTemplateDto): Draft => ({ name: t.name, orientation: t.orientation, front: t.front, back: t.back, frontBgFileId: t.frontBgFileId ?? null, backBgFileId: t.backBgFileId ?? null, frontBgFit: t.frontBgFit ?? DEFAULT_ID_CARD_BG_FIT, backBgFit: t.backBgFit ?? DEFAULT_ID_CARD_BG_FIT });
const toInput = (d: Draft, isDefault?: boolean): IdCardTemplateInput => ({ ...d, isDefault });

export default function IdCardPage() {
  const [sp, setSp] = useSearchParams();
  const tabParam = sp.get('tab');
  const [tab, setTab] = useState<Tab>(tabParam === 'cards' || tabParam === 'batches' ? tabParam : 'designer');
  const gen = useQuery({ queryKey: K.generatable, queryFn: () => peopleApi.generatable() });
  const settings = useQuery({ queryKey: K.settings, queryFn: () => peopleApi.idSettings() });
  const batches = useQuery({ queryKey: K.batches, queryFn: () => peopleApi.printBatches() });
  const [confirmPrint, setConfirmPrint] = useState(false);
  const [roleTpls, setRoleTpls] = useState(false);
  const [qrPanel, setQrPanel] = useState(false);
  const nav = useNavigate();

  const generate = useAction(() => peopleApi.generateCards({ allGeneratable: true }), {
    success: (r) => (r.generated ? `${r.generated} ID card${r.generated === 1 ? '' : 's'} generated (front & back)` : `No cards generated${r.skipped.length ? ` · ${r.skipped.join('; ')}` : ''}`),
    invalidate: INVALIDATE,
  });
  const print = useAction(() => peopleApi.sendToPrint({ allReady: true }), {
    success: (r) => `High-res PDF emailed to ${r.vendorEmail}`,
    invalidate: INVALIDATE,
    onSuccess: () => setConfirmPrint(false),
  });

  const n = gen.data?.count ?? 0;
  const ready = gen.data?.ready ?? 0;
  const waiting = gen.data?.waiting ?? [];
  const vendor = settings.data?.printVendorEmail ?? '';
  const pickTab = (t: Tab) => {
    setTab(t);
    const next = new URLSearchParams(sp);
    if (t === 'designer') next.delete('tab');
    else next.set('tab', t);
    setSp(next, { replace: true });
  };

  return (
    <div data-screen-label="ID card designer" className="stack rc-page em-page hrd-page">
      <RcHero
        icon="idCard"
        title="ID card designer"
        sub="Drag fields onto the card. Cards generate automatically when a photo and details are uploaded."
        actions={
          <>
            <button className="btn rc-btn-ghost" onClick={() => setQrPanel(true)} title="Company details and preview of the page a scan opens"><Icon name="grid" size={15} />QR scan page</button>
            <button className="btn rc-btn-ghost" onClick={() => setRoleTpls(true)}><Icon name="users" size={15} />Templates by role</button>
            <button className="btn rc-btn-ghost" disabled={!n || generate.isPending} title={n ? undefined : 'No new joiner has a complete profile yet'} onClick={() => generate.mutate(undefined)}>
              <Icon name="sparkle" size={15} />
              {generate.isPending ? 'Generating…' : `Generate for ${n} new joiner${n === 1 ? '' : 's'}`}
            </button>
            <button className="btn rc-btn-glow" disabled={!ready} title={ready ? undefined : 'Generate cards first'} onClick={() => setConfirmPrint(true)}>
              <Icon name="send" size={15} />
              Send to print vendor
            </button>
          </>
        }
      />
      {roleTpls && <RoleTemplatesModal onClose={() => setRoleTpls(false)} />}
      {waiting.length > 0 && (
        <div className="hrd-notice" role="status">
          <span className="hrd-notice-ic" aria-hidden="true"><Icon name="hourglass" size={17} /></span>
          <div className="hrd-notice-body">
            <b>{waiting.length} waiting for photo or blood group:</b>{' '}
            {waiting.map((w, i) => (
              <span key={w.cardId}>
                {i > 0 && ' · '}
                <a href={`/employees/${w.employeeId}`} onClick={(e) => { e.preventDefault(); nav(`/employees/${w.employeeId}`); }}>{w.name}</a>
                <span className="faint"> ({w.missing.join(', ')})</span>
              </span>
            ))}
          </div>
        </div>
      )}
      <RcSeg<Tab>
        label="ID card sections"
        value={tab}
        onChange={pickTab}
        options={[
          { value: 'designer', label: 'Designer', icon: 'pen' },
          { value: 'cards', label: `Cards${ready ? ` · ${ready} ready` : ''}`, icon: 'idCard' },
          { value: 'batches', label: 'Print batches', icon: 'layers', count: batches.data?.length ? batches.data.length : undefined },
        ]}
      />
      {qrPanel && <QrScanPageDrawer onClose={() => setQrPanel(false)} />}
      {tab === 'designer' && <Designer settings={settings.data} initialEmployee={sp.get('employee')} />}
      {tab === 'cards' && <CardsTab />}
      {tab === 'batches' && <BatchesTab rows={batches.data} loading={batches.isLoading} error={batches.error} retry={() => void batches.refetch()} />}
      {confirmPrint && (
        <ConfirmDialog
          title="Send to print vendor"
          body={
            <>
              Email {ready} ready card{ready === 1 ? '' : 's'} to <b>{vendor || 'the print vendor'}</b>? A high-res PDF (CR80, front &amp; back, 300 DPI, {ready * 2} pages) is attached and
              the cards move to “Sent to print”.
            </>
          }
          confirmLabel={print.isPending ? 'Sending…' : 'Send PDF'}
          busy={print.isPending}
          onConfirm={() => print.mutate(undefined)}
          onClose={() => setConfirmPrint(false)}
        />
      )}
    </div>
  );
}

// ── Designer ──────────────────────────────────────────────────────────────

function Designer({ settings, initialEmployee, visiting = false }: { settings: IdCardSettings | undefined; initialEmployee: string | null; visiting?: boolean }) {
  const { toast, toastError } = useToast();
  // Visiting card mode edits the one company-wide visiting card template instead of the ID card templates.
  const tpls = useQuery({ queryKey: visiting ? K.vcardTemplate : K.templates, queryFn: () => (visiting ? peopleApi.vcardTemplates() : peopleApi.idTemplates()) });
  const emps = useQuery({ queryKey: ['lookups', 'people', 'idcard-employees'], queryFn: () => lookupsFor(['employees']) });
  const [tplId, setTplId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [side, setSide] = useState<Side>('front');
  const [sel, setSel] = useState<string | null>('name');
  const [employeeId, setEmployeeId] = useState<string>(initialEmployee ?? '');
  const [switchTo, setSwitchTo] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [editingSettings, setEditingSettings] = useState(false);
  const [vendor, setVendor] = useState('');
  const [bgBusy, setBgBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [bgAdjust, setBgAdjust] = useState(false);
  const [photoMove, setPhotoMove] = useState(false);

  const preview = useQuery({ queryKey: K.preview(employeeId || 'auto'), queryFn: () => peopleApi.idPreviewData(employeeId || null) });
  useEffect(() => {
    if (!employeeId && preview.data?.employeeId) setEmployeeId(preview.data.employeeId);
  }, [preview.data?.employeeId, employeeId]);
  useEffect(() => setVendor(settings?.printVendorEmail ?? ''), [settings?.printVendorEmail]);

  const tpl = useMemo(() => tpls.data?.find((t) => t.id === tplId) ?? tpls.data?.find((t) => t.isDefault) ?? tpls.data?.[0] ?? null, [tpls.data, tplId]);
  useEffect(() => {
    if (tpl && (!draft || tplId !== tpl.id)) {
      setTplId(tpl.id);
      setDraft(toDraft(tpl));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tpl?.id, tpl?.version]);
  const dirty = !!tpl && !!draft && JSON.stringify(toDraft(tpl)) !== JSON.stringify(draft);

  const publish = useAction((d: Draft) => (visiting ? peopleApi.updateVcardTemplate(tpl!.id, toInput(d)) : peopleApi.updateIdTemplate(tpl!.id, toInput(d))), {
    success: (r) => `${r.name} published · v${r.version}`,
    invalidate: visiting ? [[...peopleKeys.vcard]] : INVALIDATE,
    // Adopt the server's normalised copy so the editor is clean again.
    onSuccess: (r) => setDraft(toDraft(r)),
  });
  const removeTemplate = useAction(() => (visiting ? peopleApi.deleteVcardTemplate(tpl!.id) : peopleApi.deleteIdTemplate(tpl!.id)), {
    success: 'Template deleted',
    invalidate: visiting ? [[...peopleKeys.vcard]] : INVALIDATE,
    // the editor falls back to the default template once the deleted one is gone
    onSuccess: () => { setDeleting(false); setTplId(null); setSel(null); },
  });
  const makeDefault = useAction(() => (visiting ? peopleApi.setDefaultVcardTemplate(tpl!.id) : peopleApi.setDefaultIdTemplate(tpl!.id)), {
    success: visiting ? `${tpl?.name ?? 'Template'} is now the default · every visiting card uses it` : `${tpl?.name ?? 'Template'} is now the default template · cards not yet sent to print were moved to it`,
    invalidate: visiting ? [[...peopleKeys.vcard]] : INVALIDATE,
  });
  const saveVendor = useAction(() => peopleApi.saveIdSettings({ ...(settings as IdCardSettings), printVendorEmail: vendor.trim() }), { success: 'Print vendor saved', invalidate: INVALIDATE });

  if (tpls.error) return <ErrorBlock error={tpls.error} retry={() => void tpls.refetch()} />;
  if (tpls.isLoading || !tpl || !draft) return <Loading />;

  const dims = visiting ? VCARD_DIMS : DIMS[draft.orientation];
  const palette = visiting ? VCARD_PALETTE : PALETTE;
  const paletteMore = visiting ? VCARD_MORE : PALETTE_MORE;
  const els = draft[side];
  const selected = els.find((e) => e.id === sel) ?? null;
  const setEls = (fn: (els: IdCardElement[]) => IdCardElement[]) => setDraft((d) => (d ? { ...d, [side]: fn(d[side]) } : d));
  const patchEl = (id: string, p: Partial<IdCardElement>) => setEls((list) => list.map((e) => (e.id === id ? { ...e, ...p } : e)));
  const patchFont = (id: string, p: Partial<Font>) => setEls((list) => list.map((e) => (e.id === id ? { ...e, font: { ...font(10), ...(e.font ?? {}), ...p } } : e)));
  const dupEl = (id: string) => {
    const src = els.find((e) => e.id === id);
    if (!src) return;
    if (els.length >= 40) return toastError('A side can hold up to 40 elements');
    const copy = { ...JSON.parse(JSON.stringify(src)), id: newId(src.type.toLowerCase()), xMm: round1(clamp(src.xMm + 2, -5, 100)), yMm: round1(clamp(src.yMm + 2, -5, 100)) } as IdCardElement;
    setEls((list) => [...list, copy]);
    setSel(copy.id);
  };
  const removeEl = (id: string) => {
    setEls((list) => list.filter((e) => e.id !== id));
    setSel(null);
  };
  const addEl = (item: PaletteItem, at?: { x: number; y: number }) => {
    const base = item.make(dims.w);
    const x = at ? at.x - base.wMm / 2 : (dims.w - base.wMm) / 2;
    const y = at ? at.y - base.hMm / 2 : (dims.h - base.hMm) / 2;
    const el = { ...base, id: newId(item.key), xMm: round1(clamp(x, 0, Math.max(0, dims.w - base.wMm))), yMm: round1(clamp(y, 0, Math.max(0, dims.h - base.hMm))) } as IdCardElement;
    if (els.length >= 40) return toastError('A side can hold up to 40 elements');
    setEls((list) => [...list, el]);
    setSel(el.id);
  };
  const layer = (id: string, dir: 1 | -1) => setEls((list) => list.map((e) => (e.id === id ? { ...e, z: clamp((e.z ?? 0) + dir, -10, 30) } : e)));
  const pickTemplate = (id: string) => {
    if (id === tpl.id) return;
    if (dirty) setSwitchTo(id);
    else {
      setTplId(id);
      const t = tpls.data!.find((x) => x.id === id)!;
      setDraft(toDraft(t));
      setSel(null);
    }
  };

  async function uploadBg(file: File | null) {
    if (!file) return;
    if (!file.type.startsWith('image/')) return toastError('Upload a PNG or JPG image');
    setBgBusy(true);
    try {
      // A picture close to the card's shape is stretched to match exactly (nothing cut off); a very different one fills the card.
      const size = await new Promise<{ w: number; h: number } | null>((resolve) => {
        const url = URL.createObjectURL(file);
        const im = new Image();
        im.onload = () => {
          URL.revokeObjectURL(url);
          resolve({ w: im.naturalWidth, h: im.naturalHeight });
        };
        im.onerror = () => resolve(null);
        im.src = url;
      });
      const close = size ? Math.abs(size.w / size.h / (dims.w / dims.h) - 1) < 0.12 : false;
      const f = await uploadFile(file, 'id-card');
      setDraft((d) => (d ? { ...d, [side === 'front' ? 'frontBgFileId' : 'backBgFileId']: f.id, [side === 'front' ? 'frontBgFit' : 'backBgFit']: { ...DEFAULT_ID_CARD_BG_FIT, fit: close ? 'STRETCH' : 'FILL' } } : d));
      toast(`${side === 'front' ? 'Front' : 'Back'} background added · publish to apply`);
    } catch (e) {
      toastError(e);
    } finally {
      setBgBusy(false);
    }
  }
  const bgId = side === 'front' ? draft.frontBgFileId : draft.backBgFileId;
  const bgFit = side === 'front' ? draft.frontBgFit : draft.backBgFit;
  const setBgFit = (p: Partial<IdCardBgFit>) => setDraft((d) => (d ? { ...d, [side === 'front' ? 'frontBgFit' : 'backBgFit']: { ...(side === 'front' ? d.frontBgFit : d.backBgFit), ...p } } : d));

  return (
    <div className="pp-idc hrd-designer">
      {/* Left: elements + templates */}
      <aside className="hrd-panel hrd-palette">
        <div className="hrd-sec-h"><span className="hrd-sec-ic" aria-hidden="true"><Icon name="grid" size={14} /></span>Elements</div>
        <div className="hrd-tiles">
          {palette.map((p) => (
            <PaletteButton key={p.key} item={p} onAdd={() => addEl(p)} />
          ))}
        </div>
        <div className="hrd-sec-h"><span className="hrd-sec-ic" aria-hidden="true"><Icon name="plus" size={14} /></span>More</div>
        <div className="hrd-tiles">
          {paletteMore.map((p) => (
            <PaletteButton key={p.key} item={p} onAdd={() => addEl(p)} />
          ))}
        </div>
        <div className="hrd-sec-h"><span className="hrd-sec-ic" aria-hidden="true"><Icon name="layers" size={14} /></span>Templates</div>
        <div className="hrd-tpls">
          {tpls.data!.map((t) => (
            <button key={t.id} type="button" className={`hrd-tpl${t.id === tpl.id ? ' on' : ''}`} aria-pressed={t.id === tpl.id} onClick={() => pickTemplate(t.id)}>
              <span className="hrd-tpl-ic" aria-hidden="true"><Icon name={visiting ? 'contact' : 'idCard'} size={15} /></span>
              <span className="hrd-tpl-name">{t.name}</span>
              <span className="hrd-tpl-meta">{t.isDefault ? 'Default · ' : ''}v{t.version}</span>
            </button>
          ))}
        </div>
        <div className="hrd-tpl-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCreating(true)}><Icon name="plus" size={14} />New template</button>
          {!tpl.isDefault && <button type="button" className="btn btn-ghost btn-sm hrd-danger" onClick={() => setDeleting(true)}><Icon name="trash" size={14} />Delete this template</button>}
        </div>
      </aside>

      {/* Centre: canvas */}
      <div className="pp-idc-stage hrd-stage">
        <RcSeg<Side>
          label="Card side"
          value={side}
          onChange={(v) => { setSide(v); setSel(null); setEditingId(null); setBgAdjust(false); setPhotoMove(false); }}
          options={[{ value: 'front', label: 'Front' }, { value: 'back', label: 'Back' }]}
        />
        <Canvas
          dims={dims}
          els={els}
          sel={sel}
          bgFileId={bgId}
          bgFit={bgFit}
          adjusting={bgAdjust}
          photoEdit={photoMove ? sel : null}
          onPhotoFrame={(id, photo) => patchEl(id, { photo })}
          onBgFit={setBgFit}
          data={preview.data?.data}
          qr={preview.data?.qrDataUrl}
          qrBranded={preview.data?.qrBrandedDataUrl}
          onSelect={(id) => { setSel(id); setPhotoMove(false); }}
          editing={editingId}
          onEdit={setEditingId}
          onPatch={patchEl}
          onDelete={removeEl}
          onDuplicate={dupEl}
          onDropItem={(key, at) => {
            const item = [...palette, ...paletteMore].find((p) => p.key === key);
            if (item) addEl(item, at);
          }}
        />
        <div className="hrd-preview-as">
          <Icon name="eye" size={15} />
          <label htmlFor="idc-emp">Preview as</label>
          <select id="idc-emp" className="input" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
            {!employeeId && <option value="">First queued joiner</option>}
            {(emps.data?.employees ?? []).map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>
        <div className="hrd-stage-hint">
          <span className="hrd-dim tnum">{visiting ? 'Visiting card' : 'CR80'} · {dims.w} × {dims.h} mm</span>
          <span>drag to move, corner to resize (1 mm snap) · arrow keys nudge, Delete removes. {visiting ? 'The QR opens the employee’s own card. To use your company QR instead, delete it and add an Image (upload) with your QR picture.' : 'The QR opens the public verification page once the card is generated.'}</span>
        </div>
        <div className="hrd-stage-actions">
          <button className="btn btn-ghost btn-sm" disabled={!dirty} onClick={() => { setDraft(toDraft(tpl)); setSel(null); }}><Icon name="rotate" size={14} />Discard changes</button>
          {!visiting && <button className="btn btn-secondary btn-sm" disabled={!employeeId} onClick={() => setPreviewing(true)} title={dirty ? 'Shows the published version' : undefined}><Icon name="eye" size={14} />Preview print</button>}
          {!tpl.isDefault && <button className="btn btn-secondary btn-sm" disabled={makeDefault.isPending} onClick={() => makeDefault.mutate(undefined)}><Icon name="star" size={14} />Set as default</button>}
          <button className="btn btn-primary btn-sm hrd-publish" disabled={!dirty || publish.isPending} onClick={() => publish.mutate(draft)}><Icon name="upload" size={14} />{publish.isPending ? 'Publishing…' : visiting ? 'Publish visiting card' : 'Publish template'}</button>
        </div>
      </div>

      {/* Right: properties */}
      <aside className="hrd-panel hrd-props">
        <div className="hrd-props-h">
          <span className="hrd-props-ic" aria-hidden="true"><Icon name={selected ? (PALETTE_ICON[selected.id.split('-')[0] ?? ''] ?? 'pen') : visiting ? 'contact' : 'idCard'} size={16} /></span>
          <span className="hrd-props-t">
            <small>Properties</small>
            <b>{selected ? (selected.label ?? selected.type.toLowerCase()) : 'Card'}</b>
          </span>
        </div>
        {selected ? (
          <ElementProps visiting={visiting} el={selected} photoMoving={photoMove} onPhotoMove={setPhotoMove} cardW={dims.w} cardH={dims.h} onPatch={(p) => patchEl(selected.id, p)} onFont={(p) => patchFont(selected.id, p)} onLayer={(d) => layer(selected.id, d)} onDuplicate={() => dupEl(selected.id)} onDelete={() => removeEl(selected.id)} />
        ) : (
          <div className="field">
            <label htmlFor="idc-name">Template name</label>
            <input id="idc-name" className="input" value={draft.name} maxLength={60} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            <span className="field-hint">{draft.orientation === 'PORTRAIT' ? 'Portrait' : 'Landscape'} · select an element on the card to edit it</span>
          </div>
        )}
        <div className="field hrd-sec">
          <label className="hrd-sec-label"><Icon name="palette" size={14} />Background · {side}</label>
          {bgId ? (
            <div className="stack" style={{ gap: 6 }}>
              <img src={fileUrl(bgId)} alt="" style={{ width: '100%', height: 60, objectFit: 'cover', border: '1px solid var(--color-divider)', borderRadius: 4 }} />
              <Seg<IdCardBgFit['fit']> value={bgFit.fit} onChange={(v) => setBgFit({ fit: v })} options={[{ value: 'STRETCH', label: 'Match card' }, { value: 'FILL', label: 'Fill' }, { value: 'FIT', label: 'Whole' }]} />
              <span className="field-hint">{bgFit.fit === 'STRETCH' ? 'Stretched to the card’s exact size, nothing cut off.' : bgFit.fit === 'FILL' ? 'Covers the card; the edges of the picture may be cut off.' : 'The whole picture is shown; blank bars may appear.'}</span>
              <label htmlFor="idc-bgzoom" style={{ fontSize: 12 }}>Size · {bgFit.zoom}%</label>
              <input id="idc-bgzoom" type="range" min={50} max={300} step={1} value={bgFit.zoom} onChange={(e) => setBgFit({ zoom: Number(e.target.value) })} />
              <button className={`btn btn-sm ${bgAdjust ? 'btn-primary' : 'btn-secondary'}`} style={{ alignSelf: 'flex-start' }} aria-pressed={bgAdjust} onClick={() => { setBgAdjust((v) => !v); setSel(null); setEditingId(null); }}>{bgAdjust ? 'Done moving' : 'Move picture on card'}</button>
              {bgAdjust && <span className="field-hint">Drag on the card to move the picture. Click Done moving to edit items again.</span>}
              <label htmlFor="idc-bgx" style={{ fontSize: 12 }}>Left / right · {bgFit.x}</label>
              <input id="idc-bgx" type="range" min={-100} max={100} step={0.5} value={bgFit.x} onChange={(e) => setBgFit({ x: Number(e.target.value) })} />
              <label htmlFor="idc-bgy" style={{ fontSize: 12 }}>Up / down · {bgFit.y}</label>
              <input id="idc-bgy" type="range" min={-100} max={100} step={0.5} value={bgFit.y} onChange={(e) => setBgFit({ y: Number(e.target.value) })} />
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <button className="btn btn-ghost btn-sm" onClick={() => setBgFit({ zoom: 100, x: 0, y: 0 })}>Reset size and position</button>
                <button className="btn btn-ghost btn-sm" onClick={() => { setBgAdjust(false); setDraft({ ...draft, [side === 'front' ? 'frontBgFileId' : 'backBgFileId']: null, [side === 'front' ? 'frontBgFit' : 'backBgFit']: DEFAULT_ID_CARD_BG_FIT }); }}>Remove background</button>
              </div>
            </div>
          ) : (
            <label className="pp-idc-upload">
              <input type="file" accept="image/png,image/jpeg" style={{ display: 'none' }} disabled={bgBusy} onChange={(e) => { void uploadBg(e.target.files?.[0] ?? null); e.target.value = ''; }} />
              <Icon name="upload" size={16} />
              {bgBusy ? 'Uploading…' : 'Upload image'}
            </label>
          )}
        </div>
        {!visiting && (
        <div className="field hrd-sec">
          <label htmlFor="idc-vendor" className="hrd-sec-label"><Icon name="send" size={14} />Print vendor</label>
          <input id="idc-vendor" className="input" type="email" value={vendor} onChange={(e) => setVendor(e.target.value)} placeholder="print@vendor.in" />
          <div className="row" style={{ gap: 6, marginTop: 4 }}>
            {settings && vendor.trim() !== settings.printVendorEmail && (
              <button className="btn btn-secondary btn-sm" disabled={saveVendor.isPending || !/^\S+@\S+\.\S+$/.test(vendor.trim())} onClick={() => saveVendor.mutate(undefined)}>Save</button>
            )}
            <button className="btn btn-ghost btn-sm" disabled={!settings} onClick={() => setEditingSettings(true)}>Card settings</button>
          </div>
        </div>
        )}
      </aside>

      {switchTo && (
        <ConfirmDialog
          title="Discard unsaved changes?"
          body={`Your changes to ${tpl.name} have not been published.`}
          confirmLabel="Discard & switch"
          danger
          onConfirm={() => {
            const t = tpls.data!.find((x) => x.id === switchTo)!;
            setTplId(t.id);
            setDraft(toDraft(t));
            setSel(null);
            setSwitchTo(null);
          }}
          onClose={() => setSwitchTo(null)}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete “${tpl.name}”?`}
          body={visiting ? 'The template is removed. Employees’ visiting cards keep using the default template.' : 'Anyone set to use it, by person or by role, goes back to the company default, and cards still waiting to print are redrawn. Cards already printed or issued are not changed.'}
          confirmLabel="Delete template"
          danger
          onConfirm={() => removeTemplate.mutate(undefined)}
          onClose={() => setDeleting(false)}
        />
      )}
      {creating && (
        <NewTemplateModal
          visiting={visiting}
          current={draft}
          onClose={() => setCreating(false)}
          onCreated={(t) => {
            setTplId(t.id);
            setDraft(toDraft(t));
            setSel(null);
            setCreating(false);
          }}
        />
      )}
      {previewing && employeeId && <PrintPreviewModal templateId={tpl.id} employeeId={employeeId} name={preview.data?.name ?? ''} onClose={() => setPreviewing(false)} />}
      {editingSettings && settings && <SettingsModal settings={settings} onClose={() => setEditingSettings(false)} />}
    </div>
  );
}

function PaletteButton({ item, onAdd }: { item: PaletteItem; onAdd: () => void }) {
  return (
    <button
      type="button"
      className="hrd-tile"
      draggable
      title="Drag onto the card, or click to add"
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', `idc:${item.key}`);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onClick={onAdd}
    >
      <span className="hrd-tile-ic" aria-hidden="true"><Icon name={PALETTE_ICON[item.key] ?? 'plus'} size={16} /></span>
      <span className="hrd-tile-l">{item.label}</span>
    </button>
  );
}

// ── Canvas ────────────────────────────────────────────────────────────────

type DragState = { id: string; mode: 'move' | 'resize'; x0: number; y0: number; orig: IdCardElement; moved: boolean };

function Canvas({
  dims,
  els,
  sel,
  bgFileId,
  bgFit,
  adjusting,
  photoEdit,
  onPhotoFrame,
  onBgFit,
  data,
  qr,
  qrBranded,
  onSelect,
  editing,
  onEdit,
  onPatch,
  onDelete,
  onDuplicate,
  onDropItem,
}: {
  dims: { w: number; h: number };
  els: IdCardElement[];
  sel: string | null;
  bgFileId: string | null;
  bgFit: IdCardBgFit;
  adjusting: boolean;
  photoEdit: string | null;
  onPhotoFrame: (id: string, f: IdCardPhotoFrame) => void;
  onBgFit: (p: Partial<IdCardBgFit>) => void;
  data: IdCardPreviewData | undefined;
  qr: string | undefined;
  qrBranded?: string;
  onSelect: (id: string | null) => void;
  editing: string | null;
  onEdit: (id: string | null) => void;
  onPatch: (id: string, p: Partial<IdCardElement>) => void;
  onDelete: (id: string) => void;
  onDuplicate: (id: string) => void;
  onDropItem: (key: string, at: { x: number; y: number }) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const drag = useRef<DragState | null>(null);
  const lastDown = useRef<{ id: string; t: number }>({ id: '', t: 0 });
  const bgDrag = useRef<{ x0: number; y0: number; fit: IdCardBgFit } | null>(null);
  const photoDrag = useRef<{ id: string; x0: number; y0: number; frame: IdCardPhotoFrame; el: IdCardElement } | null>(null);
  const photoId = data?.['employee.photo'] ?? null;
  const [photoSize, setPhotoSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    if (!photoId) {
      setPhotoSize(null);
      return;
    }
    let alive = true;
    const im = new Image();
    im.onload = () => alive && setPhotoSize({ w: im.naturalWidth, h: im.naturalHeight });
    im.src = fileUrl(photoId) ?? '';
    return () => {
      alive = false;
    };
  }, [photoId]);
  const [bgSize, setBgSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    if (!bgFileId) {
      setBgSize(null);
      return;
    }
    let alive = true;
    const im = new Image();
    im.onload = () => alive && setBgSize({ w: im.naturalWidth, h: im.naturalHeight });
    im.src = fileUrl(bgFileId) ?? '';
    return () => {
      alive = false;
    };
  }, [bgFileId]);
  const [avail, setAvail] = useState(420);
  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => setAvail(entries[0]?.contentRect.width ?? 420));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // True-to-scale px per mm (≈ the wireframe's 236 × 370 portrait card), shrinking on narrow screens.
  const scale = Math.max(2.4, Math.min(4.4, (avail - 4) / dims.w));
  const W = dims.w * scale;
  const H = dims.h * scale;

  const down = (e: RPointerEvent<HTMLElement>, el: IdCardElement, mode: 'move' | 'resize') => {
    e.stopPropagation();
    if (editing === el.id && mode === 'move') return;
    // A second press on the same text within 400 ms starts typing on it (the browser's own double-click never reaches
    // the text, because the card holds the pointer while dragging).
    const now = Date.now();
    if (mode === 'move' && (el.type === 'TEXT' || el.type === 'STATIC') && lastDown.current.id === el.id && now - lastDown.current.t < 400) {
      lastDown.current = { id: '', t: 0 };
      drag.current = null;
      e.preventDefault();
      onSelect(el.id);
      onEdit(el.id);
      return;
    }
    lastDown.current = { id: el.id, t: now };
    e.preventDefault();
    onSelect(el.id);
    card.current?.focus({ preventScroll: true });
    try {
      card.current?.setPointerCapture(e.pointerId);
    } catch {
      /* older browsers */
    }
    drag.current = { id: el.id, mode, x0: e.clientX, y0: e.clientY, orig: el, moved: false };
  };
  const move = (e: RPointerEvent<HTMLDivElement>) => {
    const bd = bgDrag.current;
    if (bd) {
      onBgFit({ x: round1(clamp(bd.fit.x + ((e.clientX - bd.x0) / W) * 100, -100, 100)), y: round1(clamp(bd.fit.y + ((e.clientY - bd.y0) / H) * 100, -100, 100)) });
      return;
    }
    const pd = photoDrag.current;
    if (pd && photoSize) {
      // Dragging moves the picture under the frame: the focus point moves the opposite way, by the share of the hidden part.
      const r = idCardPhotoPlacement(photoSize, { w: pd.el.wMm, h: pd.el.hMm }, pd.frame);
      const overX = r.w - pd.el.wMm;
      const overY = r.h - pd.el.hMm;
      const dx = (e.clientX - pd.x0) / scale;
      const dy = (e.clientY - pd.y0) / scale;
      onPhotoFrame(pd.id, {
        ...pd.frame,
        fx: overX > 0.01 ? round1(clamp(pd.frame.fx - (dx / overX) * 100, 0, 100)) : pd.frame.fx,
        fy: overY > 0.01 ? round1(clamp(pd.frame.fy - (dy / overY) * 100, 0, 100)) : pd.frame.fy,
      });
      return;
    }
    const d = drag.current;
    if (!d) return;
    // 1 mm snap: the delta moves in whole millimetres so fine seeded offsets are kept.
    const dx = Math.round((e.clientX - d.x0) / scale);
    const dy = Math.round((e.clientY - d.y0) / scale);
    if (!dx && !dy && !d.moved) return;
    d.moved = true;
    if (d.mode === 'move') {
      onPatch(d.id, { xMm: round1(clamp(d.orig.xMm + dx, -2, dims.w - 1)), yMm: round1(clamp(d.orig.yMm + dy, -2, dims.h - 1)) });
    } else {
      const square = d.orig.type === 'QR';
      const w = round1(clamp(d.orig.wMm + dx, 0.2, dims.w + 2));
      const h = square ? w : round1(clamp(d.orig.hMm + dy, 0.2, dims.h + 2));
      onPatch(d.id, { wMm: w, hMm: h });
    }
  };
  const up = (e: RPointerEvent<HTMLDivElement>) => {
    drag.current = null;
    bgDrag.current = null;
    photoDrag.current = null;
    try {
      card.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* not captured */
    }
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!sel || editing) return;
    const el = els.find((x) => x.id === sel);
    if (!el) return;
    const step = e.shiftKey ? 5 : 1;
    const nudge: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      onDelete(el.id);
    } else if (nudge[e.key]) {
      e.preventDefault();
      const [dx, dy] = nudge[e.key]!;
      onPatch(el.id, { xMm: round1(clamp(el.xMm + dx, -2, dims.w - 1)), yMm: round1(clamp(el.yMm + dy, -2, dims.h - 1)) });
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      onDuplicate(el.id);
    } else if (e.key === 'Enter' && (el.type === 'TEXT' || el.type === 'STATIC')) {
      e.preventDefault();
      onEdit(el.id);
    } else if (e.key === 'Escape') onSelect(null);
  };
  const drop = (e: DragEvent<HTMLDivElement>) => {
    const k = e.dataTransfer.getData('text/plain');
    if (!k.startsWith('idc:') || !card.current) return;
    e.preventDefault();
    const r = card.current.getBoundingClientRect();
    onDropItem(k.slice(4), { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale });
  };

  const sorted = idCardDrawOrder(els);
  return (
    <div ref={wrap} className="hrd-canvas-wrap" style={{ width: '100%', display: 'flex', justifyContent: 'center' }}>
      <div
        ref={card}
        className="pp-idc-card"
        tabIndex={0}
        role="application"
        aria-label="ID card canvas"
        style={{ width: W, height: H, borderRadius: 2.5 * scale, cursor: adjusting || photoEdit ? 'grab' : undefined, backgroundImage: bgFileId && !bgSize ? `url("${fileUrl(bgFileId)}")` : undefined }}
        onPointerDown={(e) => {
          if (adjusting) {
            e.preventDefault();
            bgDrag.current = { x0: e.clientX, y0: e.clientY, fit: bgFit };
            try {
              card.current?.setPointerCapture(e.pointerId);
            } catch {
              /* older browsers */
            }
            return;
          }
          if (photoEdit) {
            const target = els.find((x) => x.id === photoEdit);
            if (target && target.type === 'PHOTO') {
              e.preventDefault();
              photoDrag.current = { id: target.id, x0: e.clientX, y0: e.clientY, frame: { ...DEFAULT_ID_CARD_PHOTO_FRAME, ...(target.photo ?? {}) }, el: target };
              try {
                card.current?.setPointerCapture(e.pointerId);
              } catch {
                /* older browsers */
              }
              return;
            }
          }
          onSelect(null);
          onEdit(null);
        }}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onKeyDown={key}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDrop={drop}
      >
        {bgFileId && bgSize && (() => {
          const r = idCardBgPlacement(bgSize, dims, bgFit);
          return <img src={fileUrl(bgFileId)} alt="" draggable={false} style={{ position: 'absolute', left: r.x * scale, top: r.y * scale, width: r.w * scale, height: r.h * scale, maxWidth: 'none', pointerEvents: 'none', userSelect: 'none' }} />;
        })()}
        {sorted.map((el) => (
          <div
            key={el.id}
            className={`pp-idc-node${el.id === sel ? ' sel' : ''}`}
            style={{ left: el.xMm * scale, top: el.yMm * scale, width: el.wMm * scale, height: el.hMm * scale, zIndex: (el.z ?? 0) + 2, pointerEvents: adjusting || photoEdit ? 'none' : undefined }}
            onPointerDown={(e) => down(e, el, 'move')}
            title={el.label ?? undefined}
          >
            <NodeBody el={el} data={data} qr={qr} qrBranded={qrBranded} scale={scale} editing={editing === el.id} onText={(v) => onPatch(el.id, { text: idCardLabelsToText(v), binding: null })} onStopEdit={() => onEdit(null)} />
            {el.id === sel && <span className="pp-idc-handle" onPointerDown={(e) => down(e, el, 'resize')} aria-label="Resize" />}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The employee photo placed in its frame with the chosen zoom and focus (the same maths the printed card uses). */
function PhotoFrame({ src, wMm, hMm, scale, frame }: { src: string; wMm: number; hMm: number; scale: number; frame: IdCardPhotoFrame }) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    let alive = true;
    const im = new Image();
    im.onload = () => alive && setSize({ w: im.naturalWidth, h: im.naturalHeight });
    im.src = src;
    return () => {
      alive = false;
    };
  }, [src]);
  if (!size) return <img src={src} alt="" draggable={false} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />;
  const r = idCardPhotoPlacement(size, { w: wMm, h: hMm }, frame);
  return (
    <div style={{ width: '100%', height: '100%', overflow: 'hidden', position: 'relative' }}>
      <img src={src} alt="" draggable={false} style={{ position: 'absolute', left: r.x * scale, top: r.y * scale, width: r.w * scale, height: r.h * scale, maxWidth: 'none', display: 'block' }} />
    </div>
  );
}

/** A shape as drawn on the printed card: rectangle, rounded rectangle or polygon, flat colour or diagonal gradient. */
function ShapeBody({ el }: { el: IdCardElement }) {
  const gid = `idc-sg-${useId().replace(/:/g, '')}`;
  if (!el.points?.length && !el.radius && !el.fill2) return <div style={{ width: '100%', height: '100%', background: el.fill ?? '#b68235' }} />;
  return (
    <svg width="100%" height="100%" viewBox={`0 0 ${el.wMm} ${el.hMm}`} preserveAspectRatio="none" style={{ display: 'block', overflow: 'visible' }} aria-hidden="true">
      {el.fill2 && (
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor={el.fill ?? '#b68235'} />
            <stop offset="1" stopColor={el.fill2} />
          </linearGradient>
        </defs>
      )}
      <path d={idCardShapePath(el, el.wMm, el.hMm, el.radius ?? 0)} fill={el.fill2 ? `url(#${gid})` : (el.fill ?? '#b68235')} />
    </svg>
  );
}

function NodeBody({ el, data, qr, qrBranded, scale, editing, onText, onStopEdit }: { el: IdCardElement; data: IdCardPreviewData | undefined; qr: string | undefined; qrBranded?: string; scale: number; editing?: boolean; onText?: (v: string) => void; onStopEdit?: () => void }) {
  if (el.type === 'IMAGE') return el.fileId ? <img src={fileUrl(el.fileId)} alt="" draggable={false} style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} /> : <div className="pp-idc-ph">Image</div>;
  if (el.type === 'SHAPE') return <ShapeBody el={el} />;
  if (el.type === 'PHOTO') {
    const id = data?.['employee.photo'];
    return id ? <PhotoFrame src={fileUrl(id) ?? ''} wMm={el.wMm} hMm={el.hMm} scale={scale} frame={el.photo ?? DEFAULT_ID_CARD_PHOTO_FRAME} /> : <div className="pp-idc-ph">Photo</div>;
  }
  if (el.type === 'QR' && el.qrStyle === 'BRANDED' && qrBranded) {
    // the QR in the company colours, with the chosen logo in its white centre (about 22% of the width, as the printed card draws it)
    return (
      <div style={{ position: 'relative', width: '100%', height: '100%' }}>
        <img src={qrBranded} alt="QR" draggable={false} style={{ width: '100%', height: '100%', display: 'block' }} />
        {el.fileId && <img src={fileUrl(el.fileId)} alt="" draggable={false} style={{ position: 'absolute', left: '50%', top: '50%', width: '20%', height: '20%', transform: 'translate(-50%, -50%)', objectFit: 'contain' }} />}
      </div>
    );
  }
  if (el.type === 'QR') return qr ? <img src={qr} alt="QR" draggable={false} style={{ width: '100%', height: '100%', display: 'block' }} /> : <div className="pp-idc-ph">QR</div>;
  if (el.type === 'LOGO' && data?.['tenant.logo']) return <img src={fileUrl(data['tenant.logo'])} alt="" draggable={false} style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />;
  const f = { ...font(10), ...(el.font ?? {}) };
  const { text, placeholder } = elementText(el, data);
  const layout = layoutIdCardText(text, f.size, el.wMm, el.hMm, idCardShrinks(el), idCardFontAvg(f.family));
  const sizePt = layout.sizePt;
  if (editing && onText && (el.type === 'TEXT' || el.type === 'STATIC')) {
    return (
      <textarea
        autoFocus
        aria-label="Edit text"
        value={editText(el)}
        maxLength={400}
        onPointerDown={(ev) => ev.stopPropagation()}
        onKeyDown={(ev) => {
          ev.stopPropagation();
          if (ev.key === 'Escape') onStopEdit?.();
        }}
        onChange={(ev) => onText(ev.target.value)}
        onBlur={onStopEdit}
        style={{ width: '100%', height: '100%', resize: 'none', border: 'none', outline: '1px solid var(--color-accent)', background: 'rgba(255,255,255,.92)', padding: 0, margin: 0, overflow: 'hidden', textAlign: f.align, fontFamily: idCardFontCss(f.family), fontWeight: f.weight, fontSize: sizePt * PT_TO_MM * scale, lineHeight: 1.25, color: f.color }}
      />
    );
  }
  const style: CSSProperties = {
    width: '100%',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: el.type === 'SIGNATURE' || el.valign === 'TOP' ? 'flex-start' : el.valign === 'BOTTOM' ? 'flex-end' : 'center',
    alignItems: f.align === 'left' ? 'flex-start' : f.align === 'right' ? 'flex-end' : 'center',
    textAlign: f.align,
    fontFamily: idCardFontCss(f.family),
    fontWeight: f.weight,
    fontSize: sizePt * PT_TO_MM * scale,
    lineHeight: 1.25,
    color: placeholder ? '#9a9696' : f.color,
    fontStyle: placeholder ? 'italic' : undefined,
    whiteSpace: 'pre',
    borderTop: el.type === 'SIGNATURE' ? '1px solid #d7d3d3' : undefined,
    paddingTop: el.type === 'SIGNATURE' ? scale * 0.6 : undefined,
  };
  return <div style={style}>{layout.lines.join('\n')}</div>;
}

// ── Properties panel ──────────────────────────────────────────────────────

/** A number box you can clear and retype: it applies the value once the typed number is in range, and tidies it on leaving the box. */
function NumField({ id, value, min, max, step, onCommit }: { id: string; value: number; min: number; max: number; step: number; onCommit: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    if (Number(text) !== value) setText(String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      id={id}
      className="input"
      type="number"
      step={step}
      min={min}
      max={max}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const v = Number(e.target.value);
        if (e.target.value.trim() !== '' && Number.isFinite(v) && v >= min && v <= max) onCommit(v);
      }}
      onBlur={() => {
        const v = Number(text);
        if (text.trim() === '' || !Number.isFinite(v)) return setText(String(value));
        const c = clamp(v, min, max);
        onCommit(c);
        setText(String(c));
      }}
    />
  );
}

function ElementProps({ visiting = false, el, photoMoving, onPhotoMove, cardW, cardH, onPatch, onFont, onLayer, onDuplicate, onDelete }: { visiting?: boolean; el: IdCardElement; photoMoving: boolean; onPhotoMove: (on: boolean) => void; cardW: number; cardH: number; onPatch: (p: Partial<IdCardElement>) => void; onFont: (p: Partial<Font>) => void; onLayer: (d: 1 | -1) => void; onDuplicate: () => void; onDelete: () => void }) {
  const f = { ...font(10), ...(el.font ?? {}) };
  const isText = ['TEXT', 'STATIC', 'SIGNATURE', 'LOGO'].includes(el.type);
  const { toastError } = useToast();
  const [busy, setBusy] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  async function pickImage(file: File | null) {
    if (!file) return;
    if (!/^image\/(png|jpeg)$/.test(file.type)) return toastError('Upload a PNG or JPG image');
    setBusy(true);
    try {
      const up = await uploadFile(file, 'id-card');
      onPatch({ fileId: up.id });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }
  // Typed text is stored with {{employee values}}; the box shows and accepts them as [Date of birth].
  const setTyped = (v: string) => onPatch({ text: idCardLabelsToText(v), binding: null });
  const insertField = (key: string) => {
    const ta = textRef.current;
    const cur = editText(el);
    const start = ta?.selectionStart ?? cur.length;
    const end = ta?.selectionEnd ?? start;
    const token = idCardFieldLabel(key);
    setTyped(cur.slice(0, start) + token + cur.slice(end));
    setTimeout(() => {
      ta?.focus();
      ta?.setSelectionRange(start + token.length, start + token.length);
    }, 0);
  };
  const num = (k: 'xMm' | 'yMm' | 'wMm' | 'hMm', label: string, max: number) => (
    <div className="field" style={{ gap: 2 }}>
      <label htmlFor={`idc-${k}`} style={{ fontSize: 11 }}>{label}</label>
      <NumField id={`idc-${k}`} step={0.5} min={k === 'wMm' || k === 'hMm' ? 0.2 : -5} max={max} value={el[k]} onCommit={(v) => onPatch({ [k]: round1(v) })} />
    </div>
  );
  return (
    <>
      {el.type !== 'SHAPE' && el.type !== 'STATIC' && el.type !== 'SIGNATURE' && el.type !== 'TEXT' && el.type !== 'IMAGE' && (
        <div className="field">
          <label htmlFor="idc-binding">Data field</label>
          <select id="idc-binding" className="input" value={el.binding ?? ''} onChange={(e) => onPatch({ binding: (e.target.value || null) as IdCardBinding | null })}>
            {bindingOptions(el.type).map((b) => (
              <option key={b} value={b}>{b}</option>
            ))}
          </select>
          {el.binding && <span className="field-hint">{IDCARD_BINDING_LABELS[el.binding]}</span>}
        </div>
      )}
      {el.type === 'PHOTO' && (() => {
        const fr: IdCardPhotoFrame = { ...DEFAULT_ID_CARD_PHOTO_FRAME, ...(el.photo ?? {}) };
        const setFr = (p: Partial<IdCardPhotoFrame>) => onPatch({ photo: { ...fr, ...p } });
        return (
          <div className="field">
            <label>Photo framing</label>
            <Seg<IdCardPhotoFrame['fit']> value={fr.fit} onChange={(v) => setFr({ fit: v })} options={[{ value: 'FILL', label: 'Fill frame' }, { value: 'FIT', label: 'Whole photo' }]} />
            <span className="field-hint">{fr.fit === 'FILL' ? 'The photo covers the frame; the parts outside are cut off. Zoom and move it to choose what stays.' : 'The whole photo is shown inside the frame, nothing cut off (blank space may appear at the sides).'}</span>
            <label htmlFor="idc-pzoom" style={{ fontSize: 12 }}>Zoom · {fr.zoom}%</label>
            <div className="row" style={{ gap: 6, alignItems: 'center' }}>
              <button className="btn btn-ghost btn-sm" aria-label="Zoom out" onClick={() => setFr({ zoom: clamp(fr.zoom - 10, 100, 400) })}>−</button>
              <input id="idc-pzoom" style={{ flex: 1 }} type="range" min={100} max={400} step={1} value={fr.zoom} onChange={(e) => setFr({ zoom: Number(e.target.value) })} />
              <button className="btn btn-ghost btn-sm" aria-label="Zoom in" onClick={() => setFr({ zoom: clamp(fr.zoom + 10, 100, 400) })}>+</button>
            </div>
            <button className={`btn btn-sm ${photoMoving ? 'btn-primary' : 'btn-secondary'}`} style={{ alignSelf: 'flex-start' }} aria-pressed={photoMoving} onClick={() => onPhotoMove(!photoMoving)}>{photoMoving ? 'Done moving' : 'Move photo inside frame'}</button>
            {photoMoving && <span className="field-hint">Drag on the card to slide the photo inside its frame. Click Done moving to edit items again.</span>}
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <button className="btn btn-secondary btn-sm" onClick={() => setFr({ fy: 0 })}>Face (top)</button>
              <button className="btn btn-secondary btn-sm" onClick={() => setFr({ fy: 50 })}>Centre</button>
              <button className="btn btn-secondary btn-sm" onClick={() => setFr({ fy: 100 })}>Bottom</button>
              <button className="btn btn-ghost btn-sm" onClick={() => onPatch({ photo: { ...DEFAULT_ID_CARD_PHOTO_FRAME } })}>Reset</button>
            </div>
            <label htmlFor="idc-pfy" style={{ fontSize: 12 }}>Up / down · {fr.fy}</label>
            <input id="idc-pfy" type="range" min={0} max={100} step={1} value={fr.fy} onChange={(e) => setFr({ fy: Number(e.target.value) })} />
            <label htmlFor="idc-pfx" style={{ fontSize: 12 }}>Left / right · {fr.fx}</label>
            <input id="idc-pfx" type="range" min={0} max={100} step={1} value={fr.fx} onChange={(e) => setFr({ fx: Number(e.target.value) })} />
            <span className="field-hint">The size of the frame itself is changed with its corner square, or with Width and Height below.</span>
          </div>
        );
      })()}
      {(el.type === 'TEXT' || el.type === 'STATIC') && (
        <div className="field">
          <label htmlFor="idc-text">Text</label>
          <textarea id="idc-text" ref={textRef} className="input" rows={3} maxLength={400} value={editText(el)} onChange={(e) => setTyped(e.target.value)} />
          <select className="input" aria-label="Insert employee value" value="" onChange={(e) => e.target.value && insertField(e.target.value)}>
            <option value="">Insert employee value…</option>
            {(visiting ? VCARD_BINDINGS : TEXT_BINDINGS).map((b) => (
              <option key={b} value={b}>{IDCARD_BINDING_LABELS[b]}</option>
            ))}
          </select>
          <span className="field-hint">Type anything you like. A value such as {visiting ? '[Email]' : '[Blood group]'} is filled in from each employee's record. You can also double-click the text on the card to type on it. A tall box wraps long text onto several lines.</span>
        </div>
      )}
      {(el.type === 'TEXT' || el.type === 'STATIC') && (
        <div className="field">
          <label htmlFor="idc-case">Text case</label>
          <select id="idc-case" className="input" value={el.textCase ?? 'NONE'} onChange={(e) => onPatch({ textCase: e.target.value as (typeof TEXT_CASES)[number] })}>
            {TEXT_CASES.map((c) => (
              <option key={c} value={c}>{TEXT_CASE_LABELS[c]}</option>
            ))}
          </select>
          <span className="field-hint">Applies to the final text for every employee, e.g. UPPERCASE turns “Meera Iyer” into “MEERA IYER”.</span>
        </div>
      )}
      {(el.type === 'TEXT' || el.type === 'STATIC') && (
        <div className="field">
          <label>Vertical position in the box</label>
          <Seg<'TOP' | 'MIDDLE' | 'BOTTOM'> value={el.valign ?? 'MIDDLE'} onChange={(v) => onPatch({ valign: v })} options={[{ value: 'TOP', label: 'Top' }, { value: 'MIDDLE', label: 'Middle' }, { value: 'BOTTOM', label: 'Bottom' }]} />
          <span className="field-hint">Top keeps the first line level with the top of the box, which suits a multi-line address.</span>
        </div>
      )}
      {(el.type === 'TEXT' || el.type === 'STATIC') && (
        <label className="radio" style={{ marginTop: 2 }}>
          <input type="checkbox" checked={idCardShrinks(el)} onChange={(e) => onPatch({ shrink: e.target.checked })} />
          <span className="dot" style={{ borderRadius: 3 }} />
          Shrink text to fit the box
        </label>
      )}
      {(el.type === 'TEXT' || el.type === 'STATIC') && <span className="field-hint">{idCardShrinks(el) ? 'The font size is the largest size; long text is made smaller to fit the box. Untick to keep the exact size.' : 'The text keeps exactly the size you set and wraps at the box width. Make the box taller if it runs past the bottom.'}</span>}
      {el.type === 'SIGNATURE' && (
        <div className="field">
          <label htmlFor="idc-text">Text</label>
          <input id="idc-text" className="input" maxLength={200} value={el.text ?? ''} onChange={(e) => onPatch({ text: e.target.value })} />
        </div>
      )}
      {el.type === 'QR' && (
        <>
          <div className="field">
            <label htmlFor="idc-qrstyle">QR style</label>
            <select id="idc-qrstyle" className="input" value={el.qrStyle ?? 'PLAIN'} onChange={(e) => onPatch({ qrStyle: e.target.value as 'PLAIN' | 'BRANDED' })}>
              <option value="PLAIN">Plain (black and white)</option>
              <option value="BRANDED">Company colours with a logo in the centre</option>
            </select>
            <span className="field-hint">{(el.qrStyle ?? 'PLAIN') === 'BRANDED' ? 'Drawn in a gradient of your company colours (set under the QR scan page button at the top). Give it a white margin by placing it on a light area, and keep it at least 15 mm wide so phones can read it.' : 'Black and white is the easiest for phones to read.'}</span>
          </div>
          {el.qrStyle === 'BRANDED' && (
            <div className="field">
              <label>Logo in the centre</label>
              {el.fileId && <img src={fileUrl(el.fileId)} alt="" style={{ width: '100%', height: 60, objectFit: 'contain', border: '1px solid var(--color-divider)', borderRadius: 4, background: '#fff' }} />}
              <label className="pp-idc-upload">
                <input type="file" accept="image/png,image/jpeg" style={{ display: 'none' }} disabled={busy} onChange={(e) => { void pickImage(e.target.files?.[0] ?? null); e.target.value = ''; }} />
                {busy ? 'Uploading…' : el.fileId ? 'Replace logo' : 'Upload logo'}
              </label>
              {el.fileId && <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => onPatch({ fileId: null })}>Use the company logo</button>}
              <span className="field-hint">PNG or JPG. Without one, the company logo from Branding is used, and if there is none the centre stays empty.</span>
            </div>
          )}
        </>
      )}
      {el.type === 'IMAGE' && (
        <div className="field">
          <label>Picture</label>
          {el.fileId && <img src={fileUrl(el.fileId)} alt="" style={{ width: '100%', height: 70, objectFit: 'contain', border: '1px solid var(--color-divider)', borderRadius: 4, background: '#fff' }} />}
          <label className="pp-idc-upload">
            <input type="file" accept="image/png,image/jpeg" style={{ display: 'none' }} disabled={busy} onChange={(e) => { void pickImage(e.target.files?.[0] ?? null); e.target.value = ''; }} />
            {busy ? 'Uploading…' : el.fileId ? 'Replace picture' : 'Upload picture'}
          </label>
          <span className="field-hint">PNG or JPG, for an icon or a logo of your own. It keeps its shape inside the box.</span>
        </div>
      )}
      {isText && (
        <>
          <div className="row" style={{ gap: 8 }}>
            <div className="field" style={{ flex: 1 }}>
              <label htmlFor="idc-size">Font size</label>
              <NumField id="idc-size" min={4} max={40} step={0.5} value={f.size} onCommit={(v) => onFont({ size: v })} />
            </div>
            <div className="field" style={{ width: 70 }}>
              <label htmlFor="idc-color">Colour</label>
              <input id="idc-color" className="input" type="color" value={f.color} style={{ padding: 2, height: 36 }} onChange={(e) => onFont({ color: e.target.value })} />
            </div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <select className="input" aria-label="Font" value={f.family} onChange={(e) => onFont({ family: e.target.value as Font['family'] })}>
              {(Object.keys(ID_CARD_FONTS) as (keyof typeof ID_CARD_FONTS)[]).map((k) => (
                <option key={k} value={k} style={{ fontFamily: ID_CARD_FONTS[k].css }}>{ID_CARD_FONTS[k].label}</option>
              ))}
            </select>
            <select className="input" aria-label="Weight" value={f.weight} onChange={(e) => onFont({ weight: e.target.value as Font['weight'] })}>
              <option value="normal">Regular</option>
              <option value="bold">Bold</option>
            </select>
          </div>
          <Seg<Font['align']> value={f.align} onChange={(v) => onFont({ align: v })} options={[{ value: 'left', label: 'Left' }, { value: 'center', label: 'Centre' }, { value: 'right', label: 'Right' }]} />
        </>
      )}
      {el.type === 'SHAPE' && (
        <div className="field">
          <label htmlFor="idc-fill">Fill</label>
          <input id="idc-fill" className="input" type="color" value={el.fill ?? '#b68235'} style={{ padding: 2, height: 36 }} onChange={(e) => onPatch({ fill: e.target.value })} />
        </div>
      )}
      {el.type === 'SHAPE' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, alignItems: 'end' }}>
          <div className="field">
            <label htmlFor="idc-fill2">
              <input type="checkbox" checked={!!el.fill2} onChange={(e) => onPatch({ fill2: e.target.checked ? (el.fill ?? '#b68235') : null })} style={{ marginRight: 6 }} />
              Gradient to
            </label>
            <input id="idc-fill2" className="input" type="color" disabled={!el.fill2} value={el.fill2 ?? el.fill ?? '#b68235'} style={{ padding: 2, height: 36 }} onChange={(e) => onPatch({ fill2: e.target.value })} />
          </div>
          {!el.points?.length ? (
            <div className="field">
              <label htmlFor="idc-radius">Corner radius (mm)</label>
              <input id="idc-radius" className="input" type="number" min={0} max={20} step={0.5} value={el.radius ?? 0} onChange={(e) => onPatch({ radius: Math.max(0, Math.min(20, Number(e.target.value) || 0)) || null })} />
            </div>
          ) : (
            <span className="faint" style={{ fontSize: 12 }}>Diagonal shape: resize it with the box.</span>
          )}
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        {num('xMm', 'X (mm)', 100)}
        {num('yMm', 'Y (mm)', 100)}
        {num('wMm', 'Width (mm)', Math.min(100, cardW + 2))}
        {num('hMm', 'Height (mm)', Math.min(100, cardH + 2))}
      </div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <button className="btn btn-ghost btn-sm" onClick={() => onPatch({ xMm: round1((cardW - el.wMm) / 2) })}>Centre</button>
        <button className="btn btn-ghost btn-sm" onClick={() => onLayer(1)}>Forward</button>
        <button className="btn btn-ghost btn-sm" onClick={() => onLayer(-1)}>Back</button>
        <button className="btn btn-ghost btn-sm" onClick={onDuplicate} title="Copy this item (Ctrl+D)">Duplicate</button>
        <button className="btn btn-ghost btn-sm" onClick={onDelete}>Delete</button>
      </div>
    </>
  );
}

// ── Modals ────────────────────────────────────────────────────────────────

function NewTemplateModal({ visiting = false, current, onClose, onCreated }: { visiting?: boolean; current: Draft; onClose: () => void; onCreated: (t: IdCardTemplateDto) => void }) {
  const create = useAction((b: IdCardTemplateInput) => (visiting ? peopleApi.createVcardTemplate(b) : peopleApi.createIdTemplate(b)), { success: (r) => `${r.name} created`, invalidate: visiting ? [[...peopleKeys.vcard]] : INVALIDATE, onSuccess: onCreated });
  const fields: FieldDef[] = [
    { name: 'name', label: 'Template name', type: 'text', span: 2, required: true, placeholder: visiting ? 'Sales team' : 'Intern portrait' },
    ...(visiting ? [] : [{ name: 'orientation', label: 'Orientation', type: 'select', required: true, options: [{ value: 'PORTRAIT', label: 'Portrait' }, { value: 'LANDSCAPE', label: 'Landscape' }] } as FieldDef]),
    { name: 'start', label: 'Start from', type: 'select', required: true, options: [{ value: 'copy', label: `Copy of ${current.name}` }, { value: 'blank', label: 'Blank card' }] },
  ];
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon={visiting ? 'contact' : 'idCard'} sub="Start from a copy of the current design or a blank card">{visiting ? 'New visiting card template' : 'New ID card template'}</RcDlgTitle>}
      fields={fields}
      initial={{ orientation: current.orientation, start: 'copy' }}
      submitLabel="Create template"
      onClose={onClose}
      onSubmit={async (v) => {
        const orientation = (visiting ? current.orientation : v.orientation) as Draft['orientation'];
        const from = DIMS[current.orientation];
        const to = DIMS[orientation];
        const sx = to.w / from.w;
        const sy = to.h / from.h;
        const conv = (list: IdCardElement[]) =>
          v.start === 'blank'
            ? []
            : list.map((e) => {
                if (orientation === current.orientation) return { ...e };
                const w = round1(e.wMm * sx);
                const h = round1(e.hMm * sy);
                const sq = e.type === 'QR' || e.type === 'PHOTO' ? Math.min(w, h) : null;
                return { ...e, xMm: round1(e.xMm * sx), yMm: round1(e.yMm * sy), wMm: sq && e.type === 'QR' ? sq : w, hMm: sq && e.type === 'QR' ? sq : h };
              });
        await create.mutateAsync({ name: String(v.name), orientation, front: conv(current.front), back: conv(current.back), frontBgFileId: v.start === 'blank' ? null : current.frontBgFileId, backBgFileId: v.start === 'blank' ? null : current.backBgFileId, frontBgFit: v.start === 'blank' ? DEFAULT_ID_CARD_BG_FIT : current.frontBgFit, backBgFit: v.start === 'blank' ? DEFAULT_ID_CARD_BG_FIT : current.backBgFit });
      }}
    />
  );
}

function PrintPreviewModal({ templateId, employeeId, name, onClose }: { templateId: string; employeeId: string; name: string; onClose: () => void }) {
  const [stamp] = useState(() => Date.now());
  const src = (side: Side) => authUrl(`/id-cards/templates/${templateId}/preview/${side}?employeeId=${encodeURIComponent(employeeId)}&t=${stamp}`);
  return (
    <Modal className={`${RC_DLG} hrd-dlg`} title={<RcDlgTitle icon="eye" sub="300 DPI · front & back">{`Print preview${name ? ` · ${name}` : ''}`}</RcDlgTitle>} wide onClose={onClose} actions={<button className="btn btn-secondary" onClick={onClose}>Close</button>}>
      <div className="dialog-body stack" style={{ gap: 10 }}>
        <div className="faint" style={{ fontSize: 12.5 }}>Rendered by the server at 300 DPI from the published template — exactly what the print PDF contains.</div>
        <div className="row" style={{ gap: 16, flexWrap: 'wrap', justifyContent: 'center' }}>
          {(['front', 'back'] as Side[]).map((s) => (
            <figure key={s} style={{ margin: 0, textAlign: 'center' }}>
              <img src={src(s)} alt={`${s} side`} style={{ maxWidth: 300, maxHeight: 360, border: '1px solid var(--color-divider)', borderRadius: 8, background: '#fff' }} />
              <figcaption className="faint" style={{ fontSize: 12, marginTop: 4 }}>{s === 'front' ? 'Front' : 'Back'}</figcaption>
            </figure>
          ))}
        </div>
      </div>
    </Modal>
  );
}

function SettingsModal({ settings, onClose }: { settings: IdCardSettings; onClose: () => void }) {
  const save = useAction((b: IdCardSettings) => peopleApi.saveIdSettings(b), { success: 'Card settings saved', invalidate: INVALIDATE });
  const fields: FieldDef[] = [
    { name: 'printVendorName', label: 'Print vendor name', type: 'text', placeholder: 'Shree Prints' },
    { name: 'printVendorEmail', label: 'Print vendor email', type: 'email', required: true },
    { name: 'returnAddress', label: 'Return address (card back)', type: 'text', span: 2 },
    { name: 'emergencyLine', label: 'Emergency line (card back)', type: 'text', span: 2, placeholder: '+91 79 4000 1234' },
    { name: 'autoGenerate', label: 'Generate automatically when a joiner’s photo and details are complete', type: 'checkbox', span: 2 },
    { name: 'requireBloodGroup', label: 'Blood group is required on the card', type: 'checkbox', span: 2 },
  ];
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon="settings" sub="Print vendor, card back and generation rules">ID card settings</RcDlgTitle>}
      fields={fields}
      initial={settings}
      submitLabel="Save settings"
      onClose={onClose}
      onSubmit={(v) =>
        save.mutateAsync({
          printVendorEmail: String(v.printVendorEmail).trim(),
          printVendorName: v.printVendorName || null,
          returnAddress: v.returnAddress || null,
          emergencyLine: v.emergencyLine || null,
          autoGenerate: !!v.autoGenerate,
          requireBloodGroup: !!v.requireBloodGroup,
        })
      }
    />
  );
}

// ── Cards register ────────────────────────────────────────────────────────

type CardFilter = 'all' | 'QUEUED' | 'READY' | 'SENT_TO_PRINT' | 'ISSUED' | 'REVOKED';

/** Pick the ID card template for each role. A person's own template (set in the Cards list) still comes first. */
function RoleTemplatesModal({ onClose }: { onClose: () => void }) {
  const { toast } = useToast();
  const roles = useQuery({ queryKey: [...peopleKeys.idcards, 'role-templates'], queryFn: () => peopleApi.roleTemplates() });
  const templates = useQuery({ queryKey: K.templates, queryFn: () => peopleApi.idTemplates() });
  const save = useAction((choices: Record<string, string | null>) => peopleApi.saveRoleTemplates(choices), { success: 'Templates by role saved', invalidate: INVALIDATE });
  if (!roles.data || !templates.data) return <Modal className={RC_DLG} title={<RcDlgTitle icon="users">ID card template for each role</RcDlgTitle>} onClose={onClose}><div className="dialog-body"><Loading /></div></Modal>;
  const def = templates.data.find((t) => t.isDefault);
  const options = [{ value: '', label: `Company default (${def?.name ?? '—'})` }, ...templates.data.filter((t) => !t.isDefault).map((t) => ({ value: t.id, label: t.name }))];
  const fields: FieldDef[] = roles.data.roles.map((r) => ({ name: r.key, label: r.name, type: 'select', span: 2, options }));
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon="users" sub="Everyone in a role gets that template">ID card template for each role</RcDlgTitle>}
      fields={fields}
      initial={Object.fromEntries(roles.data.roles.map((r) => [r.key, roles.data!.choices[r.key] ?? '']))}
      submitLabel="Save"
      intro={<span className="faint" style={{ fontSize: 12.5 }}>Everyone in a role gets that template. A template chosen for one person in the Cards list comes first, and anyone else uses the company default. Cards not yet sent to print are redrawn; printed and issued cards keep what was printed.</span>}
      onClose={onClose}
      onSubmit={async (v) => {
        const r = await save.mutateAsync(Object.fromEntries(roles.data!.roles.map((x) => [x.key, v[x.key] ? String(v[x.key]) : null])));
        toast(r.moved ? `${r.moved} waiting card${r.moved === 1 ? '' : 's'} moved to the new template${r.regenerated ? ` · ${r.regenerated} redrawn` : ''}` : 'Saved · no waiting cards needed to change');
      }}
    />
  );
}

function CardsTab() {
  const [filter, setFilter] = useState<CardFilter>('all');
  const [q, setQ] = useState('');
  const [previewing, setPreviewing] = useState<IdCardRow | null>(null);
  const [reasonFor, setReasonFor] = useState<{ row: IdCardRow; kind: 'revoke' | 'reissue' } | null>(null);
  const [reason, setReason] = useState('');
  const [choosing, setChoosing] = useState<IdCardRow | null>(null);
  const templates = useQuery({ queryKey: K.templates, queryFn: () => peopleApi.idTemplates() });
  const list = useQuery({ queryKey: K.list(filter, q), queryFn: () => peopleApi.idCards(filter === 'all' ? undefined : filter, q || undefined), placeholderData: (p) => p });
  const regen = useAction((id: string) => peopleApi.generateCards({ cardIds: [id] }), { success: (r) => (r.generated ? 'ID card generated (front & back)' : `Not generated · ${r.skipped.join('; ')}`), invalidate: INVALIDATE });
  const issue = useAction((id: string) => peopleApi.issueCard(id), { success: 'Marked as issued · employee notified', invalidate: INVALIDATE });
  const act = useAction(
    (x: { row: IdCardRow; kind: 'revoke' | 'reissue'; reason: string }) => (x.kind === 'revoke' ? peopleApi.revokeCard(x.row.id, x.reason) : peopleApi.reissueCard(x.row.employeeId, x.reason)),
    { success: (_r, x) => (x.kind === 'revoke' ? `${x.row.employee}’s card revoked · QR now shows Revoked` : `New card queued for ${x.row.employee}`), invalidate: INVALIDATE, onSuccess: () => setReasonFor(null) },
  );
  const { toast, toastError } = useToast();

  const columns: Column<IdCardRow>[] = [
    { key: 'e', header: 'Employee', render: (r) => <span className="hrd-person"><RcAvatar name={r.employee} size={34} /><b>{r.employee}</b></span> },
    { key: 'c', header: 'Emp ID', render: (r) => <span className="em-code tnum">{r.empCode}</span> },
    { key: 't', header: 'Template', render: (r) => <span className="hrd-tplcell">{r.template ?? <span className="faint">Default</span>} {r.customTemplate && <Tag tone="accent">Own template</Tag>}{r.byRole && <Tag tone="outline">By role</Tag>}</span> },
    { key: 's', header: 'Status', render: (r) => <StatusPill cls={STATUS_PILL[r.status]} title={r.serial}>{r.statusLabel}</StatusPill> },
    { key: 'g', header: 'Generated', render: (r) => (r.generatedAt ? <span className="hrd-date">{formatDate(r.generatedAt)}</span> : <span className="faint">—</span>) },
    { key: 'b', header: 'Print batch', render: (r) => (r.printBatch ? <span className="em-code">{r.printBatch}</span> : <span className="faint">—</span>) },
    {
      key: 'a',
      header: '',
      render: (r) => (
        <span className="row hrd-row-acts" style={{ gap: 4, justifyContent: 'flex-end', flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
          <button className="btn btn-ghost btn-sm" onClick={() => setPreviewing(r)}>Preview</button>
          <button className="btn btn-ghost btn-sm" onClick={() => download(`/id-cards/${r.id}/pdf`).catch(toastError)}>PDF</button>
          {r.status !== 'REVOKED' && <button className="btn btn-ghost btn-sm" onClick={() => setChoosing(r)}>Template</button>}
          {(r.status === 'QUEUED' || r.status === 'READY') && (
            <button className="btn btn-ghost btn-sm" disabled={regen.isPending} onClick={() => regen.mutate(r.id)}>{r.status === 'READY' ? 'Regenerate' : 'Generate'}</button>
          )}
          {['READY', 'SENT_TO_PRINT', 'PRINTED'].includes(r.status) && <button className="btn btn-secondary btn-sm" disabled={issue.isPending} onClick={() => issue.mutate(r.id)}>Mark issued</button>}
          {['READY', 'SENT_TO_PRINT', 'PRINTED', 'ISSUED'].includes(r.status) && <button className="btn btn-ghost btn-sm" onClick={() => { setReason(''); setReasonFor({ row: r, kind: 'revoke' }); }}>Revoke</button>}
          {['ISSUED', 'REVOKED', 'PRINTED'].includes(r.status) && <button className="btn btn-ghost btn-sm" onClick={() => { setReason(''); setReasonFor({ row: r, kind: 'reissue' }); }}>Reissue</button>}
        </span>
      ),
    },
  ];

  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="hrd-toolbar">
        <RcSeg<CardFilter>
          label="Card status"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'QUEUED', label: 'Queued' },
            { value: 'READY', label: 'Ready' },
            { value: 'SENT_TO_PRINT', label: 'Sent to print' },
            { value: 'ISSUED', label: 'Issued' },
            { value: 'REVOKED', label: 'Revoked' },
          ]}
        />
        <SearchBox placeholder="Search name or Emp ID" value={q} onChange={setQ} />
      </div>
      {list.error ? (
        <ErrorBlock error={list.error} retry={() => void list.refetch()} />
      ) : (
        <div className="rc-table em-table hrd-table">
          <DataTable columns={columns} rows={list.data} loading={list.isLoading} rowKey={(r) => r.id} onRowClick={setPreviewing} empty="No ID cards in this view. A card is queued for every employee you add." />
        </div>
      )}
      {previewing && (
        <Modal className={`${RC_DLG} hrd-dlg`} title={<RcDlgTitle icon="idCard" sub={previewing.serial}>{previewing.employee}</RcDlgTitle>} wide onClose={() => setPreviewing(null)} actions={<><button className="btn btn-secondary" onClick={() => download(`/id-cards/${previewing.id}/pdf`).catch(toastError)}>Download PDF</button><button className="btn btn-primary" onClick={() => setPreviewing(null)}>Close</button></>}>
          <div className="dialog-body stack" style={{ gap: 10 }}>
            <div className="row" style={{ gap: 8, alignItems: 'center' }}>
              <StatusPill cls={STATUS_PILL[previewing.status]}>{previewing.statusLabel}</StatusPill>
              {previewing.generatedAt && <span className="faint" style={{ fontSize: 12.5 }}>Generated {formatDate(previewing.generatedAt)}</span>}
            </div>
            <div className="row" style={{ gap: 16, flexWrap: 'wrap', justifyContent: 'center' }}>
              {(['front', 'back'] as Side[]).map((s) => (
                <figure key={s} style={{ margin: 0, textAlign: 'center' }}>
                  <img src={authUrl(`/id-cards/${previewing.id}/png/${s}`)} alt={`${s} side`} style={{ maxWidth: 280, maxHeight: 340, border: '1px solid var(--color-divider)', borderRadius: 8, background: '#fff' }} />
                  <figcaption className="faint" style={{ fontSize: 12, marginTop: 4 }}>{s === 'front' ? 'Front' : 'Back'}</figcaption>
                </figure>
              ))}
            </div>
          </div>
        </Modal>
      )}
      {choosing && templates.data && (
        <FormModal
          className={RC_DLG}
          title={<RcDlgTitle icon="layers">{`ID card template for ${choosing.employee}`}</RcDlgTitle>}
          fields={[{ name: 'templateId', label: 'Template', type: 'select', span: 2, options: [{ value: '', label: `Company default (${templates.data.find((t) => t.isDefault)?.name ?? '—'})` }, ...templates.data.filter((t) => !t.isDefault).map((t) => ({ value: t.id, label: t.name }))] }] as FieldDef[]}
          initial={{ templateId: choosing.customTemplate ? (choosing.templateId ?? '') : '' }}
          submitLabel="Use this template"
          intro={<span className="faint" style={{ fontSize: 12.5 }}>{choosing.status === 'QUEUED' || choosing.status === 'READY' ? `${choosing.employee}’s card is redrawn with it straight away.` : `${choosing.employee}’s card is already ${choosing.statusLabel.toLowerCase()}, so what was printed stays as it is. The template is used when the card is reissued.`}</span>}
          onClose={() => setChoosing(null)}
          onSubmit={async (v) => {
            const r = await peopleApi.setEmployeeIdTemplate(choosing.employeeId, v.templateId ? String(v.templateId) : null);
            toast(r.applied === 'NOW' ? `${choosing.employee}’s card now uses ${r.template}` : `${choosing.employee} will use ${r.template}${r.applied === 'ON_REISSUE' ? ' when the card is reissued' : ''}`);
            void list.refetch();
          }}
        />
      )}
      {reasonFor && (
        <Modal
          className={RC_DLG}
          title={<RcDlgTitle icon={reasonFor.kind === 'revoke' ? 'xCircle' : 'refresh'}>{reasonFor.kind === 'revoke' ? `Revoke ${reasonFor.row.employee}’s card` : `Reissue a card for ${reasonFor.row.employee}`}</RcDlgTitle>}
          onClose={() => setReasonFor(null)}
          actions={
            <>
              <button className="btn btn-secondary" onClick={() => setReasonFor(null)}>Cancel</button>
              <button className={`btn ${reasonFor.kind === 'revoke' ? 'btn-danger' : 'btn-primary'}`} disabled={reason.trim().length < 2 || act.isPending} onClick={() => act.mutate({ ...reasonFor, reason: reason.trim() })}>
                {reasonFor.kind === 'revoke' ? 'Revoke card' : 'Queue new card'}
              </button>
            </>
          }
        >
          <div className="dialog-body stack" style={{ gap: 8 }}>
            <div className="faint" style={{ fontSize: 13 }}>{reasonFor.kind === 'revoke' ? 'Scanning the QR will show “Revoked”.' : 'The current card is marked replaced and a new card with a new serial is queued.'}</div>
            <div className="field">
              <label htmlFor="idc-reason">Reason</label>
              <input id="idc-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={reasonFor.kind === 'revoke' ? 'Card lost' : 'Damaged card'} />
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ── Print batches ─────────────────────────────────────────────────────────

function BatchesTab({ rows, loading, error, retry }: { rows: PrintBatchRow[] | undefined; loading: boolean; error: unknown; retry: () => void }) {
  const mark = useAction((x: { id: string; status: 'acknowledged' | 'delivered' }) => peopleApi.batchStatus(x.id, x.status), {
    success: (_r, x) => (x.status === 'delivered' ? 'Batch delivered · cards marked printed' : 'Batch acknowledged by vendor'),
    invalidate: INVALIDATE,
  });
  const columns: Column<PrintBatchRow>[] = [
    { key: 'c', header: 'Batch', render: (r) => <span className="hrd-batch"><span className="hrd-batch-ic" aria-hidden="true"><Icon name="layers" size={15} /></span><span className="em-code tnum">{r.code}</span></span> },
    { key: 's', header: 'Sent', render: (r) => (r.sentAt ? <span className="hrd-date">{formatDate(r.sentAt)}<small>{formatTime(r.sentAt)}</small></span> : '—') },
    { key: 'n', header: 'Cards', num: true, render: (r) => <b className="tnum hrd-count">{r.cards}</b> },
    { key: 'v', header: 'Vendor', render: (r) => <span className="hrd-vendor"><Icon name="send" size={13} />{r.vendor}</span> },
    { key: 'st', header: 'Status', render: (r) => <StatusPill cls={BATCH_PILL[r.status]}>{BATCH_LABEL[r.status] ?? r.status}</StatusPill> },
    {
      key: 'a',
      header: '',
      render: (r) => (
        <span className="row hrd-row-acts" style={{ gap: 4, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <a className="btn btn-ghost btn-sm" href={fileUrl(r.pdfFileId)} target="_blank" rel="noopener noreferrer"><Icon name="download" size={14} />PDF</a>
          {r.status === 'SENT' && <button className="btn btn-ghost btn-sm" disabled={mark.isPending} onClick={() => mark.mutate({ id: r.id, status: 'acknowledged' })}>Mark acknowledged</button>}
          {(r.status === 'SENT' || r.status === 'ACKNOWLEDGED') && <button className="btn btn-secondary btn-sm" disabled={mark.isPending} onClick={() => mark.mutate({ id: r.id, status: 'delivered' })}>Mark delivered</button>}
        </span>
      ),
    },
  ];
  if (error) return <ErrorBlock error={error} retry={retry} />;
  return (
    <div className="rc-table em-table hrd-table">
      <DataTable columns={columns} rows={rows} loading={loading} rowKey={(r) => r.id} empty="No print batches yet. Generate cards, then send them to the print vendor." />
    </div>
  );
}

/** The visiting card designer: the same canvas, sized 3.5 × 2 in, for the one company-wide visiting card. */
export function VisitingCardDesigner() {
  const [sp, setSp] = useSearchParams();
  const tab: 'designer' | 'access' = sp.get('tab') === 'access' ? 'access' : 'designer';
  const pickTab = (t: 'designer' | 'access') => {
    const next = new URLSearchParams(sp);
    if (t === 'designer') next.delete('tab');
    else next.set('tab', t);
    setSp(next, { replace: true });
  };
  return (
    <div data-screen-label="Visiting card designer" className="stack rc-page em-page hrd-page">
      <RcHero icon="contact" title="Visiting card designer" sub="Design the visiting card every employee gets, and choose who gets one." />
      <RcSeg<'designer' | 'access'>
        label="Visiting card sections"
        value={tab}
        onChange={pickTab}
        options={[
          { value: 'designer', label: 'Designer', icon: 'pen' },
          { value: 'access', label: 'Access', icon: 'key' },
        ]}
      />
      {tab === 'access' ? <VisitingCardAccessPanel /> : <Designer settings={undefined} initialEmployee={null} visiting />}
    </div>
  );
}
