import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ASSISTANT_MAX_CHARS, ASSISTANT_MAX_TURNS, type AssistantAnswer, type AssistantSettings, type AssistantStatusDto } from '@lexisora/shared';
import { get, post, put, HttpError } from '@/lib/api';
import { useAction } from '@/lib/query';
import { Card, ErrorBlock, Loading, PageHeader, Tag } from '@/components/ui';

type Turn = { role: 'user' | 'assistant'; text: string; sources?: string[]; notice?: string | null };

const statusKey = ['assistant', 'status'] as const;

/**
 * AI HR assistant. Answers from published policies and the asker's own records only; decision
 * support, never decisions. The conversation lives in this tab only and is not saved anywhere.
 */
export default function AssistantPage() {
  const q = useQuery({ queryKey: statusKey, queryFn: () => get<AssistantStatusDto>('/assistant/status') });
  const toggle = useAction((b: AssistantSettings) => put<AssistantSettings>('/assistant/settings', b), { success: (r) => (r.enabled ? 'HR assistant turned on' : 'HR assistant turned off'), invalidate: [statusKey, ['integrations']] });

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const s = q.data;

  return (
    <div data-screen-label="HR assistant" className="stack" style={{ gap: 18 }}>
      <PageHeader
        title="HR assistant"
        sub="Ask about your leave, attendance, payslips, expenses, holidays and company policies. It only sees your own records and published policies."
        actions={
          s.canManage && s.configured ? (
            <button className="btn btn-secondary" disabled={toggle.isPending} onClick={() => toggle.mutate({ enabled: !s.enabled })}>
              {s.enabled ? 'Turn off for the company' : 'Turn on for the company'}
            </button>
          ) : undefined
        }
      />
      {!s.configured ? (
        <Card>
          <div style={{ fontWeight: 600 }}>Not set up on this server</div>
          <div className="faint" style={{ fontSize: 13 }}>
            {s.canManage ? 'Set ANTHROPIC_API_KEY in the API server environment and restart it. Until then nothing is sent to an AI service.' : 'Your administrator has not set up the HR assistant yet.'}
          </div>
        </Card>
      ) : !s.enabled ? (
        <Card>
          <div style={{ fontWeight: 600 }}>Turned off for your company</div>
          <div className="faint" style={{ fontSize: 13 }}>
            {s.canManage
              ? 'Before turning it on: questions, and the records needed to answer them (the asker’s own leave, attendance, payslip figures, expense claims and published policies), are sent to Anthropic’s Claude service to produce an answer. Mention this in your employee privacy notice.'
              : 'Ask your administrator if you would like to use it.'}
          </div>
        </Card>
      ) : (
        <Chat status={s} />
      )}
    </div>
  );
}

function Chat({ status }: { status: AssistantStatusDto }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), [turns.length, busy]);

  const send = async (question: string) => {
    const text = question.trim();
    if (!text || busy) return;
    setError(null);
    const next: Turn[] = [...turns, { role: 'user', text }];
    setTurns(next);
    setDraft('');
    setBusy(true);
    try {
      // Only the last few text turns go back; earlier look-ups are re-done when needed.
      const res = await post<AssistantAnswer>('/assistant/ask', { turns: next.slice(-ASSISTANT_MAX_TURNS).map((t) => ({ role: t.role, text: t.text || '(no answer)' })) });
      setTurns([...next, { role: 'assistant', text: res.text, sources: res.sources, notice: res.notice }]);
    } catch (e) {
      setError(e instanceof HttpError ? e.message : 'The assistant could not answer. Please try again.');
      setTurns(next.slice(0, -1));
      setDraft(text);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid-2-1" style={{ gap: 14, alignItems: 'start' }}>
      <Card style={{ display: 'flex', flexDirection: 'column', minHeight: 420 }}>
        <div className="stack" style={{ gap: 12, flex: 1 }} aria-live="polite">
          {turns.length === 0 && (
            <div className="stack" style={{ gap: 8 }}>
              <div className="faint" style={{ fontSize: 13 }}>Try one of these:</div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {status.suggestions.map((sug) => (
                  <button key={sug} className="btn btn-secondary btn-sm" onClick={() => void send(sug)}>
                    {sug}
                  </button>
                ))}
              </div>
            </div>
          )}
          {turns.map((t, i) => (
            <div key={i} style={{ alignSelf: t.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: '85%' }}>
              <div
                style={{
                  padding: '8px 12px',
                  borderRadius: 10,
                  whiteSpace: 'pre-wrap',
                  fontSize: 14,
                  background: t.role === 'user' ? 'var(--color-accent-100)' : 'var(--color-neutral-100)',
                  border: '1px solid var(--color-divider)',
                }}
              >
                {t.text || (t.notice ? '' : '…')}
                {t.notice && <div className="faint" style={{ fontSize: 12, marginTop: t.text ? 6 : 0 }}>{t.notice}</div>}
              </div>
              {!!t.sources?.length && (
                <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                  <span className="faint" style={{ fontSize: 11 }}>Used:</span>
                  {t.sources.map((s) => (
                    <Tag key={s} tone="outline">
                      {s}
                    </Tag>
                  ))}
                </div>
              )}
            </div>
          ))}
          {busy && <div className="faint" style={{ fontSize: 13 }}>Looking that up…</div>}
          <div ref={end} />
        </div>
        {error && <div style={{ color: 'var(--color-danger)', fontSize: 13, marginTop: 8 }}>{error}</div>}
        <form
          className="row"
          style={{ gap: 8, marginTop: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            void send(draft);
          }}
        >
          <textarea
            className="input"
            rows={2}
            value={draft}
            maxLength={ASSISTANT_MAX_CHARS}
            placeholder="Ask a question…"
            aria-label="Your question"
            style={{ flex: 1, resize: 'vertical' }}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send(draft);
              }
            }}
          />
          <div className="stack" style={{ gap: 6 }}>
            <button className="btn btn-primary" type="submit" disabled={busy || !draft.trim()}>
              Ask
            </button>
            {turns.length > 0 && (
              <button className="btn btn-secondary btn-sm" type="button" disabled={busy} onClick={() => (setTurns([]), setError(null))}>
                New chat
              </button>
            )}
          </div>
        </form>
      </Card>

      <Card kicker="Good to know" title="What it can see">
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
          {status.canSee.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <div className="faint" style={{ fontSize: 12, marginTop: 10 }}>
          It cannot see anyone else’s records. It gives information only: it does not approve requests or make pay, performance or disciplinary decisions. Check anything important with HR. Answers are produced by an AI service (Anthropic Claude) and can be wrong. This chat is not saved; it disappears when you leave the page.
        </div>
      </Card>
    </div>
  );
}
