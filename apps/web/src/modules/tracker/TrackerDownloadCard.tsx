import { useQuery } from '@tanstack/react-query';
import { HttpError } from '@/lib/api';
import { Card } from '@/components/ui';
import { TRACKER_DOWNLOAD_PATH, trackerApi, trackerKeys } from './api';

/**
 * Profile → Devices: "Get the desktop tracker" — download button for the installer published by
 * deploy\publish-tracker.ps1 and what to do after downloading (the installer is not code-signed yet, so the browser and Windows ask once).
 */
export function TrackerDownloadCard() {
  const q = useQuery({ queryKey: trackerKeys.release, queryFn: trackerApi.latestRelease, retry: false, staleTime: 5 * 60_000 });
  const notPublished = q.error instanceof HttpError && q.error.status === 404;
  const r = q.data;

  return (
    <Card kicker="Windows app" title="Get the desktop tracker" style={{ gap: 12 }}>
      <div className="row-between">
        <p className="faint" style={{ margin: 0, fontSize: 13, maxWidth: 620 }}>
          {r
            ? `Lexisora Tracker v${r.version} for Windows 10 / 11 · ${(r.sizeBytes / 1024 / 1024).toFixed(0)} MB`
            : notPublished
              ? 'The installer has not been published on this server yet. A platform admin publishes it with deploy.bat → [8] (builds it and uploads it here).'
              : q.isLoading
                ? 'Checking for the latest installer…'
                : "Couldn't check for the installer right now."}
        </p>
        {r && (
          <a className="btn btn-primary" href={TRACKER_DOWNLOAD_PATH} download={r.fileName}>
            Download for Windows
          </a>
        )}
      </div>

      {r && (
        <>
          <p style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>After you download</p>
          <ol className="faint" style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.7 }}>
            <li>
              Browser warns? Click <strong>Keep</strong> (Edge: <strong>⋯</strong> → <strong>Keep</strong> →{' '}
              <strong>Show more</strong> → <strong>Keep anyway</strong>).
            </li>
            <li>
              Open the file. If Windows warns, click <strong>More info</strong> → <strong>Run anyway</strong>.
            </li>
            <li>Sign in with your portal email and password.</li>
            <li>
              Enter the 6-digit code under <strong>Pair device</strong> below.
            </li>
          </ol>
          <p className="faint" style={{ margin: 0, fontSize: 12 }}>
            Blocked by Smart App Control? Ask your IT admin to turn it off on that PC.
          </p>
        </>
      )}
      {r?.notes && <div className="note">{r.notes}</div>}
    </Card>
  );
}
