import { useSyncExternalStore } from 'react';
import { Modal } from '@/components/ui';
import { DialogTitle } from '@/components/premium';
import { Icon } from '@/components/icons';
import { confirmTrackerHandover, dismissTrackerHandover, trackerHandoverStore } from '@/lib/tracker-handover';

/**
 * Our own themed ask before the browser's plain "This site is trying to open Lexisora Tracker" box
 * (that one belongs to the browser and can't be styled). The link only opens from "Open tracker".
 */
export function TrackerHandoverDialog() {
  const pending = useSyncExternalStore(trackerHandoverStore.subscribe, trackerHandoverStore.get);
  if (!pending) return null;
  const secure = typeof location !== 'undefined' && location.protocol === 'https:';
  return (
    <Modal
      title={<DialogTitle icon="monitor">Connect Lexisora Tracker</DialogTitle>}
      onClose={dismissTrackerHandover}
      actions={
        <>
          <button type="button" className="btn btn-secondary" onClick={dismissTrackerHandover}>Not now</button>
          <button type="button" className="btn btn-primary" autoFocus onClick={() => void confirmTrackerHandover()}>
            <Icon name="play" size={15} />Open tracker
          </button>
        </>
      }
    >
      <div className="dialog-body stack" style={{ gap: 12 }}>
        <p style={{ margin: 0 }}>
          Start the desktop tracker on this PC with your account, so your work time and tasks are recorded.
          If someone else is signed in to the tracker, it asks there before switching to you.
        </p>
        <div className="wk-banner">
          <Icon name="shield" size={16} />
          <span>
            Your browser asks next. Click <strong>Open</strong>
            {secure ? <> and tick <strong>Always allow</strong> so you are not asked again.</> : '.'}
          </span>
        </div>
      </div>
    </Modal>
  );
}
