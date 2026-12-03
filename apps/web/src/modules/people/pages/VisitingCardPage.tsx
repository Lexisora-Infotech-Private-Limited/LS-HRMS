import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formatDate, type IdCardRow } from '@lexisora/shared';
import { authUrl, download } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { FormModal, type FieldDef } from '@/components/form';
import { Icon, type IconName } from '@/components/icons';
import { DialogTitle, Facts, HealthPill, SectionHead, WorkHero, type Health } from '@/components/premium';
import { ErrorBlock, Loading, Modal } from '@/components/ui';
import { peopleApi, peopleKeys, type VCardFull } from '../api';
import '../people.css';

/** ID card status → pill colour, and the steps a card goes through. */
const ID_KIND: Record<string, Health> = { QUEUED: 'warn', READY: 'done', SENT_TO_PRINT: 'done', PRINTED: 'good', ISSUED: 'good', REVOKED: 'bad', VOID: 'bad', REPLACED: 'idle', SURRENDERED: 'idle' };
const ID_STEPS = [
  { key: 'QUEUED', label: 'Queued', icon: 'hourglass' },
  { key: 'READY', label: 'Ready', icon: 'checkCircle' },
  { key: 'SENT_TO_PRINT', label: 'Sent to print', icon: 'send' },
  { key: 'PRINTED', label: 'Printed', icon: 'fileText' },
  { key: 'ISSUED', label: 'Issued', icon: 'idCard' },
] as const satisfies readonly { key: string; label: string; icon: IconName }[];

/**
 * Digital visiting card (M11): auto-filled from the profile with the corporate template.
 * PNG (1050 × 600 px, 300 DPI) and print PDF (3 mm bleed) are rendered by the server;
 * email share attaches the PNG + .vcf through Mailpit; WhatsApp opens a wa.me deep link.
 */
export default function VisitingCardPage() {
  const { toast, toastError } = useToast();
  const can = useCan();
  // Everyone sees their ID card here; the visiting card itself only for people the HR setting covers.
  const hasCard = can('vcard.self');
  const q = useQuery({ queryKey: peopleKeys.vcard, queryFn: () => peopleApi.vcard(), enabled: hasCard });
  const myId = useQuery({ queryKey: [...peopleKeys.idcards, 'mine'], queryFn: () => peopleApi.myIdCard() });
  const [busy, setBusy] = useState<string | null>(null);
  const [emailing, setEmailing] = useState(false);
  const [wa, setWa] = useState(false);
  const [settings, setSettings] = useState(false);
  const [side, setSide] = useState<'front' | 'back'>('front');
  const [zoom, setZoom] = useState<{ src: string; alt: string; portrait?: boolean } | null>(null);

  async function save(kind: 'png' | 'back' | 'pdf' | 'vcf') {
    setBusy(kind);
    try {
      await download(kind === 'back' ? '/vcard/png?side=back' : `/vcard/${kind}`);
      toast(kind === 'vcf' ? 'Contact file saved' : 'Saved');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  }
  async function saveId(key: string, path: string) {
    setBusy(key);
    try {
      await download(path);
      toast('Saved');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  }
  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast('Public link copied');
    } catch {
      toastError('Could not copy the link; select it and copy manually');
    }
  }

  if (hasCard && q.error) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  if (hasCard && (q.isLoading || !q.data)) return <Loading />;
  if (!hasCard && myId.error) return <ErrorBlock error={myId.error} retry={() => void myId.refetch()} />;
  if (!hasCard && myId.isLoading) return <Loading />;
  const c = q.data;
  const id = myId.data;
  const shownSide = c?.hasBack ? side : 'front';
  const cardSrc = (s: 'front' | 'back') => authUrl(s === 'back' ? `/vcard/png?side=back&v=${q.dataUpdatedAt}` : `/vcard/png?v=${q.dataUpdatedAt}`);

  return (
    <div data-screen-label="Visiting card" className="stack" style={{ gap: 20 }}>
      <WorkHero
        icon={c ? 'contact' : 'idCard'}
        title={c ? 'Digital visiting card' : 'My ID card'}
        sub={c ? 'Auto-filled from your profile using the corporate template.' : 'Your company ID card.'}
        kicker={c ? <><Icon name="sparkle" size={13} />Share-ready · print-ready</> : undefined}
        actions={c ? <button className="btn btn-secondary" onClick={() => setSettings(true)}><Icon name="settings" size={15} />Card settings</button> : undefined}
      />

      {c && (
        <div className="pcard vc-sec">
          <SectionHead
            icon="contact"
            title="Visiting card"
            end={
              <span className="vc-head-end">
                <HealthPill kind={c.isPublic ? 'good' : 'idle'}>{c.isPublic ? 'Public link on' : 'Public link off'}</HealthPill>
                {c.hasBack && (
                  <span className="vt-view" role="group" aria-label="Card side">
                    <button type="button" className={shownSide === 'front' ? 'on' : ''} onClick={() => setSide('front')} aria-pressed={shownSide === 'front'} style={{ width: 'auto', padding: '0 10px', fontSize: 12.5 }}>Front</button>
                    <button type="button" className={shownSide === 'back' ? 'on' : ''} onClick={() => setSide('back')} aria-pressed={shownSide === 'back'} style={{ width: 'auto', padding: '0 10px', fontSize: 12.5 }}>Back</button>
                  </span>
                )}
              </span>
            }
          />
          <div className="vc-layout">
            {/* The same server-drawn images Download PNG / PDF use, so the preview is exactly the designed card. */}
            <div className="vc-stage">
              <button type="button" className="vc-card-btn" onClick={() => setZoom({ src: cardSrc(shownSide), alt: `Visiting card ${shownSide} for ${c.name}` })} title="Click to enlarge">
                <img key={shownSide} className="vc-card-img" src={cardSrc(shownSide)} alt={`Visiting card ${shownSide} for ${c.name}`} width={460} style={{ aspectRatio: '88.9 / 50.8' }} />
                <span className="vc-zoom"><Icon name="eye" size={14} />Enlarge</span>
              </button>
              {c.hasBack && (
                <div className="vc-thumbs">
                  {(['front', 'back'] as const).map((s) => (
                    <button key={s} type="button" className={`vc-thumb${shownSide === s ? ' on' : ''}`} onClick={() => setSide(s)} aria-label={`Show ${s}`}>
                      <img src={cardSrc(s)} alt="" />
                      <span>{s === 'front' ? 'Front' : 'Back'}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="vc-panel">
              <div className="vc-group-h">Download</div>
              <div className="vc-tiles">
                <ActionTile icon="download" title={c.hasBack ? 'Download PNG (front)' : 'Download PNG'} sub="1050 × 600 px · 300 DPI" busy={busy === 'png'} onClick={() => void save('png')} />
                {c.hasBack && <ActionTile icon="download" title="Download PNG (back)" sub="1050 × 600 px · 300 DPI" busy={busy === 'back'} onClick={() => void save('back')} />}
                <ActionTile icon="fileText" title="Download PDF" sub="Print-ready · 3 mm bleed" busy={busy === 'pdf'} onClick={() => void save('pdf')} />
              </div>
              <div className="vc-group-h">Share</div>
              <div className="vc-share">
                <button className="btn btn-primary vc-share-btn" onClick={() => setEmailing(true)}><Icon name="send" size={16} />Share by email</button>
                <button className="btn vc-share-btn vc-wa" onClick={() => setWa(true)}><Icon name="chat" size={16} />Share on WhatsApp</button>
              </div>
              {c.isPublic ? (
                <div className="vc-link">
                  <Icon name="link" size={14} />
                  <span className="vc-link-url" title={c.publicUrl}>{c.publicUrl.replace(/^https?:\/\//, '')}</span>
                  <button className="btn btn-ghost btn-sm" onClick={() => void copyLink(c.publicUrl)}><Icon name="paperclip" size={13} />Copy public card link</button>
                </div>
              ) : (
                <div className="wk-hint"><Icon name="lock" size={14} /><span>Public link is off — the QR carries your contact details directly.</span></div>
              )}
              <button className="btn btn-secondary vc-vcf" disabled={busy === 'vcf'} onClick={() => void save('vcf')}><Icon name="userPlus" size={15} />{busy === 'vcf' ? 'Preparing…' : 'Save contact (.vcf)'}</button>
            </div>
          </div>

          <div className="vc-details">
            <Facts
              rows={[
                { icon: 'user', label: 'Name', value: c.name },
                { icon: 'briefcase', label: 'Designation', value: `${c.designation ?? c.title ?? '—'}${c.department ? ` · ${c.department}` : ''}` },
                { icon: 'send', label: 'Email', value: c.email },
                { icon: 'phone', label: 'Phone', value: c.showPhone ? (c.workPhone || c.phone || '—') : 'Hidden on card', hide: !c.phone && !c.workPhone },
                { icon: 'building', label: 'Company', value: c.company },
                { icon: 'link', label: 'LinkedIn', value: c.linkedinUrl ? <a href={c.linkedinUrl} target="_blank" rel="noreferrer" className="wk-extlink">{c.linkedinUrl.replace(/^https?:\/\/(www\.)?/, '')}<Icon name="external" size={12} /></a> : '—' },
              ]}
            />
          </div>
          <div className="wk-hint"><Icon name="alert" size={14} /><span>Name, designation and email come from your profile. To change them, ask HR to update your profile.</span></div>
        </div>
      )}

      {!id && !c && (
        <div className="pcard vc-empty">
          <span className="vc-empty-ic"><Icon name="idCard" size={28} /></span>
          <b>No ID card yet</b>
          <span className="faint">No ID card has been issued for you yet. HR will add it once your profile is complete.</span>
        </div>
      )}
      {id && <IdCardSection id={id} busy={busy} onSave={saveId} onZoom={(src, alt) => setZoom({ src, alt, portrait: true })} />}

      {zoom && (
        <Modal title={<DialogTitle icon="eye">{zoom.alt}</DialogTitle>} onClose={() => setZoom(null)} wide>
          <div className="dialog-body vc-zoom-body">
            <img src={zoom.src} alt={zoom.alt} className={zoom.portrait ? 'is-portrait' : undefined} />
          </div>
        </Modal>
      )}
      {c && emailing && <EmailModal card={c} onClose={() => setEmailing(false)} />}
      {c && wa && <WhatsappModal onClose={() => setWa(false)} />}
      {c && settings && <SettingsModal card={c} onClose={() => setSettings(false)} />}
    </div>
  );
}

function ActionTile({ icon, title, sub, busy, onClick }: { icon: IconName; title: ReactNode; sub: ReactNode; busy?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="vc-tile" disabled={busy} onClick={onClick}>
      <span className="vc-tile-ic"><Icon name={busy ? 'hourglass' : icon} size={17} /></span>
      <span className="vc-tile-text">
        <b>{busy ? 'Preparing…' : title}</b>
        <span>{sub}</span>
      </span>
      <Icon name="arrowDown" size={14} className="vc-tile-go" />
    </button>
  );
}

/** My ID card: both sides, status journey, downloads; a queued card says what is missing. */
function IdCardSection({ id, busy, onSave, onZoom }: { id: IdCardRow; busy: string | null; onSave: (key: string, path: string) => void; onZoom: (src: string, alt: string) => void }) {
  const nav = useNavigate();
  const stepIdx = ID_STEPS.findIndex((s) => s.key === id.status);
  const inactive = stepIdx < 0;
  return (
    <div className="pcard vc-sec">
      <SectionHead
        icon="idCard"
        title={<span className="vc-idc-title">My ID card <span className="wk-key">{id.serial}</span></span>}
        end={<HealthPill kind={ID_KIND[id.status] ?? 'idle'}>{id.statusLabel}</HealthPill>}
      />
      {!inactive && (
        <ol className="vc-steps" aria-label="Card progress">
          {ID_STEPS.map((s, i) => (
            <li key={s.key} className={i < stepIdx ? 'done' : i === stepIdx ? 'now' : ''}>
              <span className="vc-step-dot"><Icon name={i < stepIdx ? 'check' : s.icon} size={13} /></span>
              <span>{s.label}</span>
            </li>
          ))}
        </ol>
      )}
      {id.status === 'QUEUED' ? (
        <div className="wk-banner is-warn">
          <Icon name="hourglass" size={16} />
          <div className="stack" style={{ gap: 8 }}>
            <span>Your card is queued{id.missing.length ? ` — add your ${id.missing.join(' and ').toLowerCase()} on your profile so HR can print it` : ' and will be printed with the next batch'}.</span>
            {!!id.missing.length && (
              <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                {id.missing.map((m) => <span key={m} className="vc-miss"><Icon name="xCircle" size={12} />{m}</span>)}
                <button className="btn btn-soft btn-sm" onClick={() => nav('/me')}><Icon name="user" size={14} />Open my profile</button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="vc-idc">
          <div className="vc-idc-stage">
            {(['front', 'back'] as const).map((s) => {
              const src = authUrl(`/id-cards/${id.id}/png/${s}`);
              return (
                <figure key={s} className="vc-idc-side">
                  <button type="button" className="vc-idc-btn" onClick={() => onZoom(src, `ID card ${s}`)} title="Click to enlarge">
                    <img src={src} alt={`ID card ${s}`} />
                    <span className="vc-zoom"><Icon name="eye" size={14} />Enlarge</span>
                  </button>
                  <figcaption>{s === 'front' ? 'Front' : 'Back'}</figcaption>
                </figure>
              );
            })}
          </div>
          <div className="vc-panel">
            <div className="vc-group-h">Download</div>
            <div className="vc-tiles">
              <ActionTile icon="fileText" title="Download PDF" sub="Both sides · CR80 print size" busy={busy === 'id-pdf'} onClick={() => onSave('id-pdf', `/id-cards/${id.id}/pdf`)} />
              <ActionTile icon="download" title="PNG · front" sub="300 DPI image" busy={busy === 'id-front'} onClick={() => onSave('id-front', `/id-cards/${id.id}/png/front`)} />
              <ActionTile icon="download" title="PNG · back" sub="300 DPI image" busy={busy === 'id-back'} onClick={() => onSave('id-back', `/id-cards/${id.id}/png/back`)} />
            </div>
            <Facts
              rows={[
                { icon: 'hash', label: 'Card no.', value: id.serial },
                { icon: 'user', label: 'Employee', value: `${id.employee} · ${id.empCode}` },
                { icon: 'calendar', label: 'Generated', value: id.generatedAt ? formatDate(id.generatedAt) : '—' },
                { icon: 'palette', label: 'Design', value: id.template ?? '—', hide: !id.template },
                { icon: 'archive', label: 'Print batch', value: id.printBatch ?? '—', hide: !id.printBatch },
              ]}
            />
            <div className="wk-hint"><Icon name="shield" size={14} /><span>The QR on your card opens a verification page that confirms the card is valid.</span></div>
          </div>
        </div>
      )}
    </div>
  );
}

function EmailModal({ card, onClose }: { card: VCardFull; onClose: () => void }) {
  const send = useAction((b: { to: string[]; message: string | null }) => peopleApi.shareVcardEmail(b.to, b.message), { success: 'Visiting card sent by email', onSuccess: onClose });
  const fields: FieldDef[] = [
    { name: 'to', label: 'Recipients', type: 'text', span: 2, required: true, placeholder: 'client@example.com, partner@example.com', hint: 'Up to 10 email addresses, separated by commas' },
    { name: 'message', label: 'Message (optional)', type: 'area', span: 2, placeholder: `Hi, sharing my contact details. — ${card.name}` },
  ];
  return (
    <FormModal
      title={<DialogTitle icon="send">Share by email</DialogTitle>}
      fields={fields}
      submitLabel="Send card"
      intro={<div className="wk-hint"><Icon name="paperclip" size={14} /><span>The card image and a contact file (.vcf) are attached. Replies come to {card.email}.</span></div>}
      onClose={onClose}
      onSubmit={async (v) => {
        const to = String(v.to ?? '')
          .split(/[,;\s]+/)
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        await send.mutateAsync({ to, message: v.message ? String(v.message) : null });
      }}
    />
  );
}

function WhatsappModal({ onClose }: { onClose: () => void }) {
  const { toast, toastError } = useToast();
  const [phone, setPhone] = useState('+91 ');
  const [busy, setBusy] = useState(false);
  const digits = phone.replace(/\D/g, '');
  const valid = digits.length === 0 || digits.length === 2 || (digits.length >= 10 && digits.length <= 13);

  async function open() {
    // Open the tab synchronously (popup blockers), then point it at the wa.me link from the server.
    const w = window.open('about:blank', '_blank');
    setBusy(true);
    try {
      const num = digits.length > 2 ? phone.trim() : null;
      const r = await peopleApi.shareVcardWhatsapp(num);
      if (w) w.location.href = r.url;
      else window.open(r.url, '_blank', 'noopener');
      toast('Opened WhatsApp');
      onClose();
    } catch (e) {
      w?.close();
      toastError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={<DialogTitle icon="chat">Share on WhatsApp</DialogTitle>}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn vc-wa" disabled={!valid || busy} onClick={() => void open()}><Icon name="external" size={15} />{busy ? 'Opening…' : 'Open WhatsApp'}</button>
        </>
      }
    >
      <div className="dialog-body stack" style={{ gap: 12 }}>
        <div className="field">
          <label htmlFor="wa-phone">WhatsApp number (optional)</label>
          <input id="wa-phone" className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98250 12345" />
          {!valid ? <span className="field-error">Enter a valid WhatsApp number</span> : <span className="field-hint">Leave the number blank to pick a chat in WhatsApp.</span>}
        </div>
        <div className="wk-hint"><Icon name="lock" size={14} /><span>WhatsApp opens with a message containing your public card link. Nothing is sent until you press send there.</span></div>
      </div>
    </Modal>
  );
}

function SettingsModal({ card, onClose }: { card: VCardFull; onClose: () => void }) {
  const save = useAction((b: { showPhone: boolean; workPhone: string | null; linkedinUrl: string | null; isPublic: boolean }) => peopleApi.saveVcard(b), { success: 'Card settings saved', invalidate: [peopleKeys.vcard] });
  const fields: FieldDef[] = [
    { name: 'showPhone', label: 'Show a phone number on my card', type: 'checkbox', span: 2 },
    { name: 'workPhone', label: 'Work phone (instead of my personal phone)', type: 'text', span: 2, placeholder: '+91 79 4000 1234', showIf: (v) => !!v.showPhone },
    { name: 'linkedinUrl', label: 'LinkedIn URL', type: 'text', span: 2, placeholder: 'https://www.linkedin.com/in/your-name' },
    { name: 'isPublic', label: 'Public link (anyone with the QR or link can view the card)', type: 'checkbox', span: 2 },
  ];
  return (
    <FormModal
      title={<DialogTitle icon="settings">Card settings</DialogTitle>}
      fields={fields}
      initial={{ showPhone: card.showPhone, workPhone: card.workPhone ?? '', linkedinUrl: card.linkedinUrl ?? '', isPublic: card.isPublic }}
      submitLabel="Save settings"
      intro={<div className="wk-hint"><Icon name="user" size={14} /><span>Card fields come from your profile; only these options can be changed here.</span></div>}
      onClose={onClose}
      onSubmit={(v) =>
        save.mutateAsync({
          showPhone: !!v.showPhone,
          workPhone: v.showPhone && v.workPhone ? String(v.workPhone).trim() : null,
          linkedinUrl: v.linkedinUrl ? String(v.linkedinUrl).trim() : null,
          isPublic: !!v.isPublic,
        })
      }
    />
  );
}
