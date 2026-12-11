import { useEffect, useRef, useState, type ReactNode } from 'react';
import { currencySymbol, regionText } from '@lexisora/shared';
import { HttpError, fileUrl, uploadFile } from '@/lib/api';

/** Field labels are written with ₹; UK tenants see £. */
export const moneyText = (s: string): string => regionText(s.includes('₹') ? s.replace(/₹/g, currencySymbol()) : s);
import { Icon } from './icons';
import { PhotoCropper } from './photo-crop';
import { Modal } from './ui';

export type Option = { value: string; label: string };

export type FieldDef = {
  name: string;
  label: string;
  type: 'text' | 'phone' | 'email' | 'number' | 'money' | 'date' | 'time' | 'datetime' | 'select' | 'searchselect' | 'multiselect' | 'area' | 'file' | 'checkbox' | 'toggle' | 'password' | 'color';
  /** 2 = full row (wireframe "span 2"). */
  span?: 1 | 2;
  options?: Option[];
  /** Options that depend on other fields' current values (overrides `options`). */
  optionsFor?: (values: Record<string, any>) => Option[];
  required?: boolean;
  placeholder?: string;
  hint?: string;
  /** File upload category (FileObject.category). Value becomes the FileObject id. */
  category?: string;
  accept?: string;
  /** Image field: a saved file can be replaced but not removed here (e.g. documents kept in the vault). */
  keepSaved?: boolean;
  /** Image field: open the photo cropper (ID card frame + profile circle) when a photo is picked. */
  crop?: boolean;
  /** Text inputs: rewrite the value while typing (e.g. digits only, grouping, upper case). */
  format?: (raw: string) => string;
  maxLength?: number;
  inputMode?: 'text' | 'numeric' | 'decimal' | 'tel' | 'email';
  /** Extra check run on blur and on submit; return the error message, or null when valid. */
  validate?: (value: any, ctx: { values: FormValues; files: Record<string, File | null> }) => string | null | undefined;
  /** Earliest / latest value the native picker allows (date: 'yyyy-mm-dd', number: a number). */
  min?: string | number;
  max?: string | number;
  /** Hide/show based on current values. */
  showIf?: (values: Record<string, any>) => boolean;
  disabled?: boolean;
};

export type FormValues = Record<string, any>;

/**
 * Phone input filter: optional leading +, digits and single spaces only.
 * Indian numbers are capped at 10 digits (12 with a +91 prefix); other country codes at 15 (E.164).
 */
export function cleanPhone(v: string) {
  const plus = v.trimStart().startsWith('+');
  const body = v.replace(/[^\d ]/g, '').replace(/ {2,}/g, ' ').trimStart();
  const limit = !plus ? 10 : body.replace(/ /g, '').startsWith('91') ? 12 : 15;
  let digits = 0;
  return (plus ? '+' : '') + body.split('').filter((c) => c === ' ' || ++digits <= limit).join('').trimEnd().concat(body.endsWith(' ') && digits < limit ? ' ' : '');
}

/** The error to show for one field, or null. Same rules on blur and on submit. */
function fieldError(f: FieldDef, values: FormValues, files: Record<string, File | null>): string | null {
  const v = values[f.name];
  const empty = f.type === 'file' ? !files[f.name] && !v : v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length);
  if (f.required && empty) return `${moneyText(f.label)} is required`;
  if (f.type === 'email' && v && !/^\S+@\S+\.\S+$/.test(v)) return 'Enter a valid email';
  return f.validate?.(v, { values, files }) ?? null;
}

function initialValue(f: FieldDef, init?: FormValues) {
  if (init && init[f.name] !== undefined && init[f.name] !== null) return init[f.name];
  if (f.type === 'checkbox' || f.type === 'toggle') return false;
  if (f.type === 'multiselect') return [];
  if (f.type === 'select' && f.required && f.options?.length) return f.options[0]!.value;
  return '';
}

/**
 * Generic create/edit dialog — the wireframe's modal form. `onSubmit` receives values with
 * files already uploaded (their FileObject ids), numbers parsed, money in paise.
 */
export function FormModal({
  title,
  fields,
  submitLabel = 'Save',
  initial,
  onSubmit,
  onClose,
  intro,
  wide,
  onFieldChange,
  className,
  footer,
}: {
  title: ReactNode;
  fields: FieldDef[];
  submitLabel?: string;
  initial?: FormValues;
  onSubmit: (values: FormValues) => Promise<unknown> | unknown;
  onClose: () => void;
  intro?: ReactNode;
  wide?: boolean;
  /** Called after a field changes; return values to patch other fields (e.g. reset a dependent dropdown). */
  onFieldChange?: (name: string, value: any, values: FormValues) => FormValues | void;
  /** Extra class on the dialog (page-specific dialog styling). */
  className?: string;
  /** Live content under the fields, drawn from the current values (e.g. a price summary). */
  footer?: (values: FormValues) => ReactNode;
}) {
  const [values, setValues] = useState<FormValues>(() => Object.fromEntries(fields.map((f) => [f.name, initialValue(f, initial)])));
  const [files, setFiles] = useState<Record<string, File | null>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (name: string, v: any) =>
    setValues((s) => {
      const next = { ...s, [name]: v };
      const patch = onFieldChange?.(name, v, next);
      return patch ? { ...next, ...patch } : next;
    });
  const visible = fields.filter((f) => !f.showIf || f.showIf(values));

  async function submit() {
    const errs: Record<string, string> = {};
    for (const f of visible) {
      const e = fieldError(f, values, files);
      if (e) errs[f.name] = e;
    }
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    setFormError(null);
    try {
      const out: FormValues = {};
      for (const f of visible) {
        let v = values[f.name];
        if (f.type === 'file') {
          const file = files[f.name];
          v = file ? (await uploadFile(file, f.category ?? 'misc')).id : v || null;
        } else if (f.type === 'number') v = v === '' ? null : Number(v);
        else if (f.type === 'money') v = v === '' ? null : Math.round(Number(String(v).replace(/[,₹£\s]/g, '')) * 100);
        else if (v === '') v = null;
        out[f.name] = v;
      }
      await onSubmit(out);
      onClose();
    } catch (e) {
      if (e instanceof HttpError && e.details && typeof e.details === 'object' && 'fieldErrors' in (e.details as any)) {
        const fe = (e.details as any).fieldErrors as Record<string, string[]>;
        setErrors(Object.fromEntries(Object.entries(fe).map(([k, v]) => [k, v[0] ?? 'Invalid'])));
      }
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={title}
      onClose={onClose}
      wide={wide}
      className={className}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? 'Saving…' : regionText(submitLabel)}
          </button>
        </>
      }
    >
      {intro && <div className="dialog-body">{typeof intro === 'string' ? regionText(intro) : intro}</div>}
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {visible.map((f) => (
          <div key={f.name} className={`field${f.span === 2 || (f.span !== 1 && (f.type === 'area' || f.type === 'file')) ? ' span-2' : ''}`}>
            {f.type !== 'checkbox' && f.type !== 'toggle' && <label htmlFor={`f-${f.name}`}>{moneyText(f.label)}{f.required ? <span className="field-required"> *</span> : null}</label>}
            <FieldInput
              f={f.optionsFor ? { ...f, options: f.optionsFor(values) } : f}
              value={values[f.name]}
              onChange={(v) => {
                set(f.name, v);
                // A field already showing an error is re-checked as it is corrected.
                if (errors[f.name]) setErrors((s) => ({ ...s, [f.name]: fieldError(f, { ...values, [f.name]: v }, files) ?? '' }));
              }}
              onBlur={() => {
                // Check a filled-in field when leaving it; an untouched empty field waits for Save.
                const v = values[f.name];
                if (v !== '' && v !== null && v !== undefined) setErrors((s) => ({ ...s, [f.name]: fieldError(f, values, files) ?? '' }));
              }}
              file={files[f.name] ?? null}
              onFile={(file) => setFiles((s) => ({ ...s, [f.name]: file }))}
              invalid={!!errors[f.name]}
            />
            {errors[f.name] ? <div className="field-error">{errors[f.name]}</div> : f.hint ? <div className="field-hint">{f.hint}</div> : null}
          </div>
        ))}
        <button type="submit" hidden />
      </form>
      {footer?.(values)}
      {formError && <div className="field-error" role="alert">{formError}</div>}
    </Modal>
  );
}

export function FieldInput({ f, value, onChange, onBlur, file, onFile, invalid }: { f: FieldDef; value: any; onChange: (v: any) => void; onBlur?: () => void; file?: File | null; onFile?: (f: File | null) => void; invalid?: boolean }) {
  const id = `f-${f.name}`;
  const common = { id, 'aria-invalid': invalid || undefined, disabled: f.disabled } as const;
  switch (f.type) {
    case 'select':
      return (
        <select className="input" {...common} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
          {!f.required && <option value="">{f.placeholder ?? 'Select…'}</option>}
          {(f.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>{regionText(o.label)}</option>
          ))}
        </select>
      );
    case 'searchselect':
      return <SearchSelect options={f.options ?? []} value={value ?? ''} onChange={onChange} required={f.required} placeholder={f.placeholder} />;
    case 'multiselect':
      return <MultiSelect options={f.options ?? []} value={value ?? []} onChange={onChange} />;
    case 'area':
      return <textarea className="input" {...common} placeholder={f.placeholder} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'checkbox':
      return (
        <label className="radio">
          <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />
          <span className="dot" style={{ borderRadius: 3 }} />
          {moneyText(f.label)}
        </label>
      );
    case 'toggle':
      return (
        <label className="switch">
          <input type="checkbox" role="switch" checked={!!value} disabled={f.disabled} onChange={(e) => onChange(e.target.checked)} />
          <span className="switch-track"><span className="switch-thumb" /></span>
          {moneyText(f.label)}
        </label>
      );
    case 'file':
      if (f.accept?.startsWith('image/')) return <ImageField file={file ?? null} onFile={onFile ?? (() => {})} fileId={value || null} onClear={f.keepSaved ? undefined : () => onChange(null)} accept={f.accept} disabled={f.disabled} crop={f.crop} />;
      return <FileDrop file={file ?? null} onFile={onFile ?? (() => {})} accept={f.accept} existing={value ? 'File attached' : undefined} />;
    case 'password':
      return <PasswordInput id={id} value={value ?? ''} onChange={onChange} placeholder={f.placeholder} disabled={f.disabled} invalid={invalid} autoComplete="new-password" />;
    case 'phone':
      return <input className="input" {...common} type="tel" inputMode="tel" autoComplete="off" maxLength={18} placeholder={f.placeholder} value={value ?? ''} onChange={(e) => onChange(cleanPhone(e.target.value))} />;
    case 'money':
      return <input className="input" {...common} inputMode="decimal" placeholder={f.placeholder ? moneyText(f.placeholder) : currencySymbol()} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'datetime':
      return <input className="input" {...common} type="datetime-local" min={f.min} max={f.max} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    default:
      return (
        <input
          className="input"
          {...common}
          type={f.type}
          min={f.min}
          max={f.max}
          maxLength={f.maxLength}
          inputMode={f.inputMode}
          autoComplete={f.format ? 'off' : undefined}
          spellCheck={f.format ? false : undefined}
          placeholder={f.placeholder}
          value={value ?? ''}
          onChange={(e) => onChange(f.format ? f.format(e.target.value) : e.target.value)}
          onBlur={onBlur}
        />
      );
  }
}

/** Single-value `select` with a type-to-filter dropdown — for option lists too long to scan (e.g. all employees). */
export function SearchSelect({ options, value, onChange, placeholder, required }: { options: Option[]; value: string; onChange: (v: string) => void; placeholder?: string; required?: boolean }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.value === value);
  const shown = options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase()));

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) { setOpen(false); setQ(''); }
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  return (
    <div ref={boxRef} style={{ position: 'relative' }}>
      <input
        className="input"
        value={open ? q : selected?.label ?? ''}
        placeholder={placeholder ?? 'Select…'}
        onFocus={() => setOpen(true)}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
      />
      {open && (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 20, marginTop: 2, background: 'var(--color-surface, #fff)', border: '1px solid var(--color-divider)', borderRadius: 8, maxHeight: 220, overflow: 'auto', boxShadow: '0 4px 16px rgba(0,0,0,.12)' }}>
          {!required && (
            <div
              style={{ padding: '6px 10px', cursor: 'pointer', fontSize: 13 }}
              onClick={() => { onChange(''); setOpen(false); setQ(''); }}
            >
              {placeholder ?? 'Select…'}
            </div>
          )}
          {shown.slice(0, 50).map((o) => (
            <div
              key={o.value}
              style={{ padding: '6px 10px', cursor: 'pointer', fontSize: 13, background: o.value === value ? 'var(--color-hover, rgba(0,0,0,.04))' : undefined }}
              onClick={() => { onChange(o.value); setOpen(false); setQ(''); }}
            >
              {o.label}
            </div>
          ))}
          {!shown.length && <div className="faint" style={{ padding: '6px 10px', fontSize: 12 }}>No matches</div>}
        </div>
      )}
    </div>
  );
}

/** `locked`: always-included entries shown first as tags without a remove × (e.g. the leave approver). */
export function MultiSelect({ options, value, onChange, locked = [] }: { options: Option[]; value: string[]; onChange: (v: string[]) => void; locked?: Option[] }) {
  const [q, setQ] = useState('');
  const shown = options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="input" style={{ padding: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="row" style={{ gap: 4 }}>
        {locked.map((o) => (
          <span key={o.value} className="tag tag-accent" title="Always notified">
            {o.label}
          </span>
        ))}
        {value.map((v) => (
          <span key={v} className="tag tag-accent" style={{ cursor: 'pointer' }} onClick={() => onChange(value.filter((x) => x !== v))}>
            {options.find((o) => o.value === v)?.label ?? v} ×
          </span>
        ))}
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={value.length ? '' : locked.length ? 'Add people…' : 'Search and pick…'} style={{ border: 0, outline: 0, background: 'transparent', font: 'inherit', fontSize: 13, flex: 1, minWidth: 80 }} />
      </div>
      {q && (
        <div style={{ maxHeight: 150, overflow: 'auto', borderTop: '1px solid var(--color-divider)' }}>
          {shown.slice(0, 30).map((o) => (
            <div
              key={o.value}
              style={{ padding: '4px 6px', cursor: 'pointer', fontSize: 13 }}
              onClick={() => {
                if (!value.includes(o.value)) onChange([...value, o.value]);
                setQ('');
              }}
            >
              {o.label}
            </div>
          ))}
          {!shown.length && <div className="faint" style={{ padding: 6, fontSize: 12 }}>No matches</div>}
        </div>
      )}
    </div>
  );
}

/** Password input with an always-visible show / hide (eye) button. */
export function PasswordInput({ id, value, onChange, autoComplete, required, disabled, placeholder, invalid }: { id?: string; value: string; onChange: (v: string) => void; autoComplete?: string; required?: boolean; disabled?: boolean; placeholder?: string; invalid?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <div className="password-input">
      <input id={id} className="input" type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} required={required} disabled={disabled} placeholder={placeholder} aria-invalid={invalid || undefined} spellCheck={false} autoCapitalize="off" />
      <button type="button" className="password-toggle" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show} title={show ? 'Hide password' : 'Show password'}>
        <Icon name={show ? 'eyeOff' : 'eye'} size={18} />
      </button>
    </div>
  );
}

/**
 * Image upload with a preview of the saved image (or the newly picked one) and Change / Remove.
 * Remove on a saved image clears the field's value, so saving the form sends null; without onClear
 * a saved image can only be replaced (Remove then only drops a newly picked file).
 */
export function ImageField({ file, onFile, fileId, onClear, accept, disabled, crop }: { file: File | null; onFile: (f: File | null) => void; fileId: string | null; onClear?: () => void; accept?: string; disabled?: boolean; crop?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  /** Crop: the photo open in the cropper, and the uncropped original (so Adjust can start again from it). */
  const [cropping, setCropping] = useState<File | null>(null);
  const [original, setOriginal] = useState<File | null>(null);
  const [loadingSaved, setLoadingSaved] = useState(false);
  const [cropError, setCropError] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return setLocalUrl(null);
    const u = URL.createObjectURL(file);
    setLocalUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  useEffect(() => setBroken(false), [fileId]);
  const pick = (f: File | null) => {
    setCropError(null);
    if (f && crop) {
      if (!f.type.startsWith('image/')) return setCropError('Choose a photo (JPG, PNG or WebP)');
      setCropping(f);
    } else onFile(f);
  };
  /** Adjust: re-open the cropper on the original pick, or on the saved photo. */
  async function adjust() {
    setCropError(null);
    if (original) return setCropping(original);
    if (!fileId) return;
    setLoadingSaved(true);
    try {
      const res = await fetch(fileUrl(fileId)!, { credentials: 'include' });
      if (!res.ok) throw new Error();
      const blob = await res.blob();
      setCropping(new File([blob], 'photo.jpg', { type: blob.type || 'image/jpeg' }));
    } catch {
      setCropError('The saved photo could not be loaded; choose the photo again with Change');
    } finally {
      setLoadingSaved(false);
    }
  }
  const cropper = cropping && (
    <PhotoCropper
      file={cropping}
      onCancel={() => setCropping(null)}
      onApply={(cropped) => {
        setOriginal(cropping);
        setCropping(null);
        onFile(cropped);
      }}
    />
  );
  const src = localUrl ?? (fileId ? fileUrl(fileId) : undefined);
  if (!src)
    return (
      <>
        <FileDrop file={null} onFile={pick} accept={accept} label="Drop a photo or browse" />
        {cropError && <div className="field-error">{cropError}</div>}
        {cropper}
      </>
    );
  return (
    <div className="image-field">
      <input ref={ref} type="file" hidden accept={accept} onChange={(e) => { pick(e.target.files?.[0] ?? null); e.target.value = ''; }} />
      <div className={`image-field-thumb${crop ? ' portrait' : ''}`}>{broken && !localUrl ? <span className="faint">No preview</span> : <img src={src} alt="" onError={() => setBroken(true)} />}</div>
      <div className="image-field-info">
        <div className="image-field-name">{file ? (crop ? 'New photo' : file.name) : 'On file'}</div>
        <div className="faint">{file ? `${(file.size / 1024).toFixed(0)} KB · saved when you click Save` : 'JPG, PNG or WebP'}</div>
        {cropError && <div className="field-error">{cropError}</div>}
      </div>
      {cropper}
      <div className="row" style={{ gap: 6, flexShrink: 0 }}>
        {crop && (
          <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || loadingSaved || (!file && broken)} onClick={() => void adjust()}>
            {loadingSaved ? 'Loading…' : 'Adjust'}
          </button>
        )}
        <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => ref.current?.click()}>Change</button>
        {(file || onClear) && (
          <button
            type="button"
            className="btn btn-ghost btn-sm image-field-remove"
            disabled={disabled}
            onClick={() => {
              setOriginal(null);
              if (file) onFile(null);
              else onClear?.();
            }}
          >
            Remove
          </button>
        )}
      </div>
    </div>
  );
}

export function FileDrop({ file, onFile, accept, label = 'Drop file or browse', existing }: { file: File | null; onFile: (f: File | null) => void; accept?: string; label?: string; existing?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  return (
    <div
      className={`dropzone${drag ? ' drag' : ''}`}
      onClick={() => ref.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        const f = e.dataTransfer.files?.[0];
        if (f) onFile(f);
      }}
    >
      <input ref={ref} type="file" hidden accept={accept} onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
      {file ? (
        <span className="row" style={{ textAlign: 'left', gap: 8, width: '100%' }}>
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file.name}</span>
          <span className="faint" style={{ flexShrink: 0 }}>{(file.size / 1024).toFixed(0)} KB</span>
          <button type="button" className="btn btn-ghost btn-sm" style={{ flexShrink: 0 }} onClick={(e) => { e.stopPropagation(); onFile(null); }}>Remove</button>
        </span>
      ) : (
        existing ?? label
      )}
    </div>
  );
}
