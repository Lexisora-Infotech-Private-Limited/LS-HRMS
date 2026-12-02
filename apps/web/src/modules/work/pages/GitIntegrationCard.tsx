import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatDate } from '@lexisora/shared';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { FormModal } from '@/components/form';
import { Icon } from '@/components/icons';
import { ErrorBlock, Loading, Tag } from '@/components/ui';
import { workApi, workKeys } from '../api';
import { DialogTitle, Facts, HealthPill, SectionHead } from '../components';

/** Tenant GitLab integration (REST v4 when a token is saved; recording stub otherwise). */
export function GitIntegrationCard() {
  const can = useCan();
  const manage = can('git.manage');
  const [editing, setEditing] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const q = useQuery({ queryKey: workKeys.git, queryFn: workApi.git });
  const test = useAction(() => workApi.testGit(), { success: (r) => (r.ok ? `Connected${r.user ? ` as ${r.user}` : ''}${r.message ? ` · ${r.message}` : ''}` : `Connection failed · ${r.message ?? ''}`), invalidate: [workKeys.git] });
  const rotate = useAction(() => workApi.rotateGit(), { success: 'Webhook secret rotated · update it in GitLab', invalidate: [workKeys.git], onSuccess: (r) => setSecret(r.webhookSecret ?? null) });
  const save = useAction((b: unknown) => workApi.saveGit(b), { success: 'GitLab settings saved', invalidate: [workKeys.git], onSuccess: (r) => r.webhookSecret && setSecret(r.webhookSecret) });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} />;
  const g = q.data;
  return (
    <div className="pcard">
      <SectionHead icon="code" title="GitLab integration" />
      <Facts
        rows={[
          { icon: 'layers', label: 'Mode', value: g.mode === 'gitlab' ? <Tag tone="accent">GitLab REST v4</Tag> : <Tag tone="outline">Stub · branches and MRs recorded only</Tag> },
          { icon: 'server', label: 'Server', value: g.baseUrl },
          { icon: 'key', label: 'Token', value: g.tokenLast4 ? `•••• ${g.tokenLast4}` : 'Not set' },
          { icon: 'gitBranch', label: 'Branch pattern', value: <><code className="wk-code">{g.branchPattern}</code> from <code className="wk-code">{g.defaultTargetBranch}</code></> },
          { icon: 'gitMerge', label: 'MR title', value: <code className="wk-code">{g.mrTitlePattern}</code> },
          {
            icon: 'activity',
            label: 'Status',
            value: (
              <>
                <HealthPill kind={g.status === 'ACTIVE' ? 'good' : 'bad'}>{g.status === 'ACTIVE' ? 'Active' : 'Auth error'}</HealthPill>
                {g.lastCheckedAt && <span className="faint" style={{ fontSize: 12 }}> · checked {formatDate(g.lastCheckedAt)}</span>}
              </>
            ),
          },
          { icon: 'link', label: 'Webhook URL', value: <code className="wk-code" style={{ wordBreak: 'break-all' }}>{g.webhookUrl}</code> },
        ]}
      />
      {secret && (
        <div className="wk-banner is-warn">
          <Icon name="key" size={16} />
          <span>Webhook secret (shown once — paste into GitLab → Settings → Webhooks → Secret token): <code style={{ wordBreak: 'break-all' }}>{secret}</code></span>
        </div>
      )}
      <div className="row">
        <button className="btn btn-secondary" disabled={test.isPending} onClick={() => test.mutate(undefined)}><Icon name="activity" size={15} />Test connection</button>
        {manage && <button className="btn btn-secondary" disabled={rotate.isPending} onClick={() => rotate.mutate(undefined)}><Icon name="refresh" size={15} />Rotate webhook secret</button>}
        {manage && <button className="btn btn-primary" onClick={() => setEditing(true)}><Icon name="settings" size={15} />Configure</button>}
      </div>
      {editing && (
        <FormModal
          title={<DialogTitle icon="code">GitLab integration</DialogTitle>}
          fields={[
            { name: 'baseUrl', label: 'GitLab URL', type: 'text', span: 2, required: true },
            { name: 'token', label: 'Access token', type: 'password', span: 2, hint: g.tokenLast4 ? `Leave blank to keep •••• ${g.tokenLast4}. Needs the api scope.` : 'Personal or project access token with the api scope.' },
            { name: 'defaultTargetBranch', label: 'Default target branch', type: 'text', required: true },
            { name: 'branchPattern', label: 'Branch pattern', type: 'text', required: true, hint: 'Must contain {key}' },
            { name: 'mrTitlePattern', label: 'MR title pattern', type: 'text', span: 2, required: true },
          ]}
          initial={{ baseUrl: g.baseUrl, defaultTargetBranch: g.defaultTargetBranch, branchPattern: g.branchPattern, mrTitlePattern: g.mrTitlePattern }}
          onSubmit={(v) => save.mutateAsync({ ...v, token: v.token || undefined })}
          onClose={() => setEditing(false)}
        />
      )}
    </div>
  );
}
