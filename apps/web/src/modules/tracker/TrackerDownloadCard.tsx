import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { HttpError } from '@/lib/api';
import { Icon, type IconName } from '@/components/icons';
import { trackerApi, trackerDownloadPath, trackerKeys, trackerZipPath, type TrackerPlatform } from './api';
import './tracker.css';

const PLATFORM_LABEL: Record<TrackerPlatform, { name: string; os: string; button: string; icon: IconName }> = {
  win: { name: 'Windows', os: 'Windows 10 / 11', button: 'Download for Windows', icon: 'monitor' },
  linux: { name: 'Linux', os: 'Ubuntu / most distros', button: 'Download for Linux', icon: 'monitor' },
  mac: { name: 'macOS', os: 'macOS 12+', button: 'Download for Mac', icon: 'laptop' },
};

const PLATFORM_STEPS: Record<TrackerPlatform, ReactNode> = {
  win: (
    <>
      <li>
        Open the downloaded <strong>.zip</strong>, right-click it → <strong>Extract All…</strong> → <strong>Extract</strong>.
      </li>
      <li>
        In the extracted folder, open <strong>Lexisora-Tracker-Setup….exe</strong>. If Windows warns, click <strong>More info</strong> →{' '}
        <strong>Run anyway</strong>.
      </li>
      <li>Sign in with your portal email and password.</li>
      <li>
        Enter the 6-digit code under <strong>Pair device</strong> below.
      </li>
    </>
  ),
  linux: (
    <>
      <li>
        Extract the downloaded <strong>.zip</strong> (right-click → <strong>Extract Here</strong>, or <code>unzip</code>).
      </li>
      <li>
        Make the file executable: right-click → <strong>Properties → Permissions → Allow executing</strong>, or in a terminal:{' '}
        <code>chmod +x Lexisora-Tracker-*.AppImage</code>.
      </li>
      <li>Double-click it to run (no install step — it's a self-contained AppImage).</li>
      <li>Sign in with your portal email and password.</li>
      <li>
        Enter the 6-digit code under <strong>Pair device</strong> below.
      </li>
    </>
  ),
  mac: (
    <>
      <li>
        Double-click the downloaded <strong>.zip</strong> to extract it.
      </li>
      <li>
        Open the <strong>.dmg</strong> and drag <strong>Lexisora Tracker</strong> into <strong>Applications</strong>.
      </li>
      <li>
        First launch: Gatekeeper will block it (unsigned app) — right-click the app → <strong>Open</strong> →{' '}
        <strong>Open</strong> again in the dialog.
      </li>
      <li>Sign in with your portal email and password.</li>
      <li>
        Enter the 6-digit code under <strong>Pair device</strong> below.
      </li>
    </>
  ),
};

/**
 * Profile → Devices: one download tile per platform, each fetching the installer published for it
 * (deploy\publish-tracker.ps1 -Platform win|linux|mac). Installers are not code-signed yet, so the
 * browser and OS ask once after download (the folded steps cover each OS). Laid out by `.dv-platforms`.
 */
export function TrackerDownloadCard({ platform }: { platform: TrackerPlatform }) {
  const q = useQuery({ queryKey: trackerKeys.release(platform), queryFn: () => trackerApi.latestRelease(platform), retry: false, staleTime: 5 * 60_000 });
  const notPublished = q.error instanceof HttpError && q.error.status === 404;
  const r = q.data;
  const label = PLATFORM_LABEL[platform];

  return (
    <article className={`dv-plat${r ? ' is-ready' : ''}`}>
      <div className="dv-plat-head">
        <span className="dv-plat-ic" aria-hidden="true"><Icon name={label.icon} size={20} /></span>
        <div className="dv-plat-name">
          <b>{label.name}</b>
          <small>{label.os}</small>
        </div>
        {r && <span className="dv-plat-ver tnum">v{r.version}</span>}
      </div>

      <p className="dv-plat-meta">
        {r
          ? `Lexisora Tracker · ${(r.sizeBytes / 1024 / 1024).toFixed(0)} MB`
          : notPublished
            ? 'The installer has not been published on this server yet. A platform admin publishes it with deploy.bat → [8] (builds it and uploads it here).'
            : q.isLoading
              ? 'Checking for the latest installer…'
              : "Couldn't check for the installer right now."}
      </p>

      {r ? (
        <a className="btn btn-primary dv-plat-btn" href={r.zipFileName ? trackerZipPath(platform) : trackerDownloadPath(platform)} download={r.zipFileName ?? r.fileName}>
          <Icon name="download" size={15} />
          {label.button}
        </a>
      ) : (
        <button className="btn btn-secondary dv-plat-btn" disabled title="Not published on this server yet">
          <Icon name="download" size={15} />
          {label.button}
        </button>
      )}

      {r && (
        <details className="dv-plat-steps">
          <summary>After you download</summary>
          <ol>{PLATFORM_STEPS[platform]}</ol>
          {platform === 'win' && <p>Blocked by Smart App Control? Ask your IT admin to turn it off on that PC.</p>}
        </details>
      )}
      {r?.notes && <div className="dv-plat-note">{r.notes}</div>}
    </article>
  );
}
