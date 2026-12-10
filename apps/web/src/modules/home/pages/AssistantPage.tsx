import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ASSISTANT_MAX_CHARS, ASSISTANT_MAX_TURNS, type AssistantAnswer, type AssistantSettings, type AssistantStatusDto } from '@lexisora/shared';
import { get, post, put, HttpError } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { ErrorBlock, Loading } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { SectionHead, WorkHero } from '@/components/premium';
import '../home.css';

type Turn = { role: 'user' | 'assistant'; text: string; sources?: string[]; notice?: string | null };

const statusKey = ['assistant', 'status'] as const;

/** Icon for a starter question, from what it is about. */
function sugIcon(s: string): IconName {
  const t = s.toLowerCase();
  if (/leave|holiday|time off|carry/.test(t)) return 'calendarPlus';
  if (/pay|salary|payslip|tax/.test(t)) return 'wallet';
  if (/expense|claim|reimburs/.test(t)) return 'receipt';
  if (/attendance|late|punch|shift/.test(t)) return 'clock';
  if (/policy|rule/.test(t)) return 'book';
  return 'sparkle';
}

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
  const on = s.configured && s.enabled;

  return (
    <div data-screen-label="HR assistant" className="stack hm-page" style={{ gap: 18 }}>
      <WorkHero
        icon="sparkle"
        kicker="AI · answers from your own records"
        title="HR assistant"
        sub={
          <>
            Ask about your leave, attendance, payslips, expenses, holidays and company policies. It only sees your own records and published policies.
            <div className="hm-hero-chips">
              <span className={`hm-hero-chip ${on ? 'is-on' : 'is-off'}`}>
                <span className="hm-live" />
                {on ? 'On for your company' : !s.configured ? 'Not set up on this server' : 'Turned off for your company'}
              </span>
              <span className="hm-hero-chip"><Icon name="eyeOff" size={13} />Chats are not saved</span>
              <span className="hm-hero-chip"><Icon name="shield" size={13} />Your records only</span>
            </div>
          </>
        }
        actions={
          s.canManage && s.configured ? (
            <button className={`btn ${s.enabled ? 'btn-secondary' : 'btn-primary'}`} disabled={toggle.isPending} onClick={() => toggle.mutate({ enabled: !s.enabled })}>
              {s.enabled ? 'Turn off for the company' : 'Turn on for the company'}
            </button>
          ) : undefined
        }
      />

      {on ? (
        <Chat status={s} />
      ) : (
        <div className="hm-grid">
          <Setup status={s} />
          <AboutCards status={s} />
        </div>
      )}
    </div>
  );
}

/** Shown while the assistant is not on: how to set it up (admins) and what people will be able to ask. */
function Setup({ status: s }: { status: AssistantStatusDto }) {
  return (
    <div className="hm-col">
      <section className="pcard">
        {!s.configured ? (
          <>
            <SectionHead icon="settings" title="Not set up on this server" />
            {s.canManage ? (
              <div className="hm-steps">
                <Step icon="key" title="Add the AI key" sub="Set ANTHROPIC_API_KEY in the API server environment (.env.prod)." />
                <Step icon="refresh" title="Restart the API" sub="The key is read when the API starts." />
                <Step icon="power" title="Turn it on here" sub="Then choose to turn it on for the company. Until then nothing is sent to an AI service." />
              </div>
            ) : (
              <div className="hm-empty">
                <span className="hm-empty-ic"><Icon name="sparkle" size={24} /></span>
                <div className="hm-empty-title">Coming soon</div>
                <div className="hm-empty-sub">Your administrator has not set up the HR assistant yet.</div>
              </div>
            )}
          </>
        ) : (
          <>
            <SectionHead icon="power" title="Turned off for your company" />
            {s.canManage ? (
              <div className="wk-banner is-warn">
                <Icon name="alert" size={16} />
                <span>
                  Before turning it on: questions, and the records needed to answer them (the asker’s own leave, attendance, payslip figures, expense claims and published policies), are sent to Anthropic’s Claude service to produce an answer. Mention this in your employee privacy notice.
                </span>
              </div>
            ) : (
              <div className="hm-empty">
                <span className="hm-empty-ic"><Icon name="sparkle" size={24} /></span>
                <div className="hm-empty-title">Not available right now</div>
                <div className="hm-empty-sub">Ask your administrator if you would like to use it.</div>
              </div>
            )}
          </>
        )}
      </section>
      {s.suggestions.length > 0 && (
        <section className="pcard">
          <SectionHead icon="chat" title="What you'll be able to ask" />
          <div className="hm-sugs" style={{ marginTop: 0 }}>
            {s.suggestions.map((sug) => (
              <div key={sug} className="hm-sug is-preview">
                <Icon name={sugIcon(sug)} size={16} />
                {sug}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function Step({ icon, title, sub }: { icon: IconName; title: string; sub: string }) {
  return (
    <div className="hm-step">
      <span className="hm-step-ic"><Icon name={icon} size={16} /></span>
      <div>
        <div className="hm-step-title">{title}</div>
        <div className="hm-step-sub">{sub}</div>
      </div>
    </div>
  );
}

/** What it can see + the ground rules, beside the chat. */
function AboutCards({ status }: { status: AssistantStatusDto }) {
  return (
    <div className="hm-col">
      {status.canSee.length > 0 && (
        <section className="pcard">
          <SectionHead icon="eye" title="What it can see" />
          <ul className="hm-checks">
            {status.canSee.map((c) => (
              <li key={c}>
                <span aria-hidden="true"><Icon name="check" size={13} /></span>
                {c}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="pcard">
        <SectionHead icon="shield" title="Good to know" />
        <div className="hm-steps">
          <Step icon="lock" title="Only your own records" sub="It cannot see anyone else’s leave, pay or attendance." />
          <Step icon="alert" title="Information, not decisions" sub="It does not approve requests or make pay, performance or disciplinary decisions. Check anything important with HR." />
          <Step icon="eyeOff" title="Not saved" sub="This chat disappears when you leave the page." />
          <Step icon="sparkle" title="AI can be wrong" sub="Answers are produced by Anthropic Claude from the records shown under each answer." />
        </div>
      </section>
    </div>
  );
}

function Chat({ status }: { status: AssistantStatusDto }) {
  const me = useMe();
  const { toast } = useToast();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = body.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [turns.length, busy]);
  // Grow the box with the question, up to its max height.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);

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
      input.current?.focus();
    }
  };
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Answer copied');
    } catch {
      toast('Could not copy. Select the text instead.');
    }
  };

  return (
    <div className="hm-grid">
      <section className="pcard hm-chat">
        <div className="hm-chat-h">
          <span className="hm-bot" aria-hidden="true"><Icon name="sparkle" size={18} /></span>
          <div>
            <div className="hm-chat-title">HR assistant</div>
            <div className="hm-chat-sub"><i aria-hidden="true" />Ready · answers from your records and published policies</div>
          </div>
          {turns.length > 0 && (
            <button className="btn btn-secondary btn-sm" type="button" disabled={busy} onClick={() => (setTurns([]), setError(null))}>
              <Icon name="plus" size={14} /> New chat
            </button>
          )}
        </div>

        <div className="hm-chat-body" ref={body} aria-live="polite">
          {turns.length === 0 && (
            <div className="hm-welcome">
              <span className="hm-bot" aria-hidden="true"><Icon name="sparkle" size={26} /></span>
              <h3>Hi {me.firstName}, how can I help?</h3>
              <p>Ask in your own words. I look up your own records and the company’s published policies, and show what I used under each answer.</p>
              {status.suggestions.length > 0 && (
                <div className="hm-sugs">
                  {status.suggestions.map((sug) => (
                    <button key={sug} type="button" className="hm-sug" onClick={() => void send(sug)}>
                      <Icon name={sugIcon(sug)} size={16} />
                      {sug}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {turns.map((t, i) =>
            t.role === 'user' ? (
              <div key={i} className="hm-msg me">
                <span className="hm-msg-ava" aria-hidden="true">{me.initials}</span>
                <div className="hm-msg-col">
                  <div className="hm-bubble">{t.text}</div>
                </div>
              </div>
            ) : (
              <div key={i} className="hm-msg">
                <span className="hm-bot sm" aria-hidden="true"><Icon name="sparkle" size={14} /></span>
                <div className="hm-msg-col">
                  <div className="hm-bubble">
                    {t.text || (t.notice ? '' : '…')}
                    {t.notice && <div className="hm-bubble-note" style={t.text ? undefined : { marginTop: 0, paddingTop: 0, borderTop: 0 }}>{t.notice}</div>}
                  </div>
                  <div className="hm-msg-tools">
                    {t.sources?.map((s) => (
                      <span key={s} className="hm-src"><Icon name="fileText" size={11} />{s}</span>
                    ))}
                    {t.text && (
                      <button type="button" className="hm-copy" onClick={() => void copy(t.text)}>
                        Copy answer
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ),
          )}
          {busy && (
            <div className="hm-msg">
              <span className="hm-bot sm" aria-hidden="true"><Icon name="sparkle" size={14} /></span>
              <div className="hm-bubble hm-typing" aria-label="Looking that up"><span /><span /><span /></div>
            </div>
          )}
        </div>

        {error && (
          <div className="wk-banner is-warn hm-chat-err" role="alert">
            <Icon name="alert" size={16} />
            <span>{error}</span>
          </div>
        )}
        <form
          className="hm-composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send(draft);
          }}
        >
          <div className="hm-compose-box">
            <textarea
              ref={input}
              rows={1}
              value={draft}
              maxLength={ASSISTANT_MAX_CHARS}
              placeholder="Ask about your leave, pay, attendance or a policy…"
              aria-label="Your question"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send(draft);
                }
              }}
            />
            <button className="hm-send" type="submit" disabled={busy || !draft.trim()} aria-label="Ask">
              <Icon name="send" size={17} />
            </button>
          </div>
          <div className="hm-compose-foot">
            <span>Enter to send · Shift + Enter for a new line</span>
            <span className="tnum">{draft.length} / {ASSISTANT_MAX_CHARS}</span>
          </div>
        </form>
      </section>

      <AboutCards status={status} />
    </div>
  );
}
