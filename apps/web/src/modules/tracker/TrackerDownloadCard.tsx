import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { HttpError } from '@/lib/api';
import { Card } from '@/components/ui';
import { trackerApi, trackerDownloadPath, trackerKeys, trackerZipPath, type TrackerPlatform } from './api';

const PLATFORM_LABEL: Record<TrackerPlatform, { kicker: string; os: string; button: string }> = {
  win: { kicker: 'Windows app', os: 'Windows 10 / 11', button: 'Download for Windows' },
  linux: { kicker: 'Linux app', os: 'Ubuntu / most distros', button: 'Download for Linux' },
  mac: { kicker: 'macOS app', os: 'macOS 12+', button: 'Download for Mac' },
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
 * Profile → Devices: "Get the desktop tracker" — one card per platform, each downloading the
 * installer published for it (deploy\publish-tracker.ps1 -Platform win|linux|mac). Installers are
 * not code-signed yet, so the browser and OS ask once after download (steps below cover each OS).
 */
export function TrackerDownloadCard({ platform }: { platform: TrackerPlatform }) {
  const q = useQuery({ queryKey: trackerKeys.release(platform), queryFn: () => trackerApi.latestRelease(platform), retry: false, staleTime: 5 * 60_000 });
  const notPublished = q.error instanceof HttpError && q.error.status === 404;
  const r = q.data;
  const label = PLATFORM_LABEL[platform];

  return (
    <Card kicker={label.kicker} title="Get the desktop tracker" style={{ gap: 12 }}>
      <div className="row-between">
        <p className="faint" style={{ margin: 0, fontSize: 13, maxWidth: 620 }}>
          {r
            ? `Lexisora Tracker v${r.version} for ${label.os} · ${(r.sizeBytes / 1024 / 1024).toFixed(0)} MB`
            : notPublished
              ? 'The installer has not been published on this server yet. A platform admin publishes it with deploy.bat → [8] (builds it and uploads it here).'
              : q.isLoading
                ? 'Checking for the latest installer…'
                : "Couldn't check for the installer right now."}
        </p>
        {r ? (
          <a
            className="btn btn-primary"
            href={r.zipFileName ? trackerZipPath(platform) : trackerDownloadPath(platform)}
            download={r.zipFileName ?? r.fileName}
          >
            {label.button}
          </a>
        ) : (
          <button className="btn btn-primary" disabled title="Not published on this server yet">
            {label.button}
          </button>
        )}
      </div>

      {r && (
        <>
          <p style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>After you download</p>
          <ol className="faint" style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.7 }}>
            {PLATFORM_STEPS[platform]}
          </ol>
          {platform === 'win' && (
            <p className="faint" style={{ margin: 0, fontSize: 12 }}>
              Blocked by Smart App Control? Ask your IT admin to turn it off on that PC.
            </p>
          )}
        </>
      )}
      {r?.notes && <div className="note">{r.notes}</div>}
    </Card>
  );
}
