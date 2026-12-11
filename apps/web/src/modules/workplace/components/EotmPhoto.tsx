import { useState } from 'react';
import { initialsOf } from '@lexisora/shared';
import { fileUrl } from '@/lib/api';

/**
 * Employee of the Month winner's photo (profile / ID-card picture) in a gold ring with a medal
 * badge. Falls back to initials when there is no photo or it fails to load.
 */
export function EotmPhoto({ name, photoFileId, size = 96, medal = true }: { name: string; photoFileId?: string | null; size?: number; medal?: boolean }) {
  const [broken, setBroken] = useState(false);
  const src = !broken ? fileUrl(photoFileId) : undefined;
  return (
    <span className="eotm-photo" style={{ width: size, height: size }}>
      <span className="eotm-photo-ring">
        {src ? (
          <img src={src} alt={name} onError={() => setBroken(true)} />
        ) : (
          <span className="eotm-photo-ini" style={{ fontSize: Math.round(size * 0.34) }} aria-hidden="true">
            {initialsOf(name)}
          </span>
        )}
      </span>
      {medal && (
        <span className="eotm-photo-medal" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="60%" height="60%">
            <path d="m12 3.5 2.47 5.01 5.53.8-4 3.9.94 5.5L12 16.1l-4.94 2.6.94-5.5-4-3.9 5.53-.8z" fill="#fff8e1" />
          </svg>
        </span>
      )}
    </span>
  );
}
