import { useCallback, useEffect, useState } from 'react'
import { Clock, CheckCircle2, Send, X } from 'lucide-react'
import { api, extractErrorMessage } from '../api/client'
import { MessageStatusBadge } from '../components/StatusBadge'
import { openManualOutreach } from '../utils/manualOutreach'

export default function FollowUpsPage() {
  const [due, setDue] = useState([])
  const [exhausted, setExhausted] = useState([])
  const [drafts, setDrafts] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [openedDraftIds, setOpenedDraftIds] = useState([])
  const [draftToSend, setDraftToSend] = useState(null)
  const [sendingEmail, setSendingEmail] = useState(false)
  const [now, setNow] = useState(Date.now())

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    try {
      const { data } = await api.get('/api/follow-ups')
      setDue(data.due_follow_ups || [])
      setExhausted(data.exhausted_follow_ups || [])
      setDrafts(data.pending_drafts || [])
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    const timer = window.setInterval(() => load(true), 10000)
    window.addEventListener('focus', load)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', load)
    }
  }, [load])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const handleDraftFollowUp = async (item) => {
    if (new Date(item.due_at).getTime() > Date.now() || item.pending_draft_id) return
    setError('')
    try {
      await api.post('/api/follow-ups/draft', {
        prospect_id: item.prospect_id,
        campaign_id: item.campaign_id,
        channel: item.channel,
      })
      setInfo(`Follow-up draft created for ${item.business_name}. Please review and approve below.`)
      await load()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleSnooze = async (prospectId) => {
    try {
      await api.post(`/api/follow-ups/${prospectId}/snooze`, { snooze_days: 3 })
      await load()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleDismissExhausted = async (item) => {
    setError('')
    try {
      await api.post(`/api/follow-ups/${item.prospect_id}/dismiss-exhausted`)
      setExhausted((current) => current.filter((entry) => entry.prospect_id !== item.prospect_id))
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleApprove = async (id) => {
    try {
      await api.post(`/api/follow-ups/${id}/approve`)
      await load()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleSend = async (draft) => {
    if (draft.channel === 'email') {
      setDraftToSend(draft)
      return
    }

    setError('')
    try {
      const result = await openManualOutreach(
        draft.channel,
        draft.target_contact,
        draft.subject,
        draft.content,
      )
      if (result.error) setError(result.error)
      else {
        setInfo(result.info)
        setOpenedDraftIds((current) => current.includes(draft.id) ? current : [...current, draft.id])
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open the selected channel.')
    }
  }

  const handleConfirmSendEmail = async () => {
    if (!draftToSend || sendingEmail) return
    setError('')
    setSendingEmail(true)
    try {
      if (draftToSend.status !== 'approved') {
        await api.post(`/api/follow-ups/${draftToSend.id}/approve`)
      }
      await api.post(`/api/outreach/${draftToSend.id}/send`)
      setInfo(`Follow-up email sent to ${draftToSend.business_name}.`)
      setDraftToSend(null)
      await load()
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setSendingEmail(false)
    }
  }

  const handleConfirmManualSend = async (draft) => {
    setError('')
    try {
      await api.post(`/api/outreach/${draft.id}/manual-sent`)
      setInfo('Manual send recorded. Replies are not imported automatically; add them in Inbox to keep the conversation together.')
      setOpenedDraftIds((current) => current.filter((id) => id !== draft.id))
      await load()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  return (
    <div className="space-y-6">
      {draftToSend && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/40 p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !sendingEmail) setDraftToSend(null)
          }}
        >
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="follow-up-confirm-title"
            aria-describedby="follow-up-confirm-message"
            className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
          >
            <h2 id="follow-up-confirm-title" className="text-base font-semibold text-slate-900">
              Send this follow-up email?
            </h2>
            <p id="follow-up-confirm-message" className="mt-2 text-sm leading-relaxed text-slate-600">
              This will send the reviewed message to {draftToSend.business_name} using your configured email sender.
            </p>
            <div className="mt-4 max-h-48 overflow-y-auto rounded-xl bg-sky-50 p-3">
              {draftToSend.subject && <div className="mb-2 text-sm font-semibold text-slate-800">{draftToSend.subject}</div>}
              <p className="whitespace-pre-line text-sm text-slate-700">{draftToSend.content}</p>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDraftToSend(null)}
                disabled={sendingEmail}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmSendEmail}
                disabled={sendingEmail}
                className="rounded-xl bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-50"
              >
                {sendingEmail ? 'Sending…' : 'Approve & send'}
              </button>
            </div>
          </section>
        </div>
      )}
      <div>
        <h1 className="text-xl font-bold text-slate-900">Follow-up Queue</h1>
        <p className="text-sm text-slate-600">
          Review companies with no reply recorded after the waiting period, check the last message you sent, and approve a follow-up before it goes out.
        </p>
      </div>

      {error && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">{error}</div>}
      {info && <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">{info}</div>}

      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
        <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
          <Clock className="w-4 h-4 text-amber-600" /> Sent, awaiting reply ({due.length})
        </h2>
        {loading ? (
          <p className="text-sm text-slate-500">Checking follow-ups...</p>
        ) : due.length === 0 ? (
          <p className="text-sm text-slate-500">No sent messages are currently waiting for a reply.</p>
        ) : (
          <div className="space-y-3">
          {due.map((item) => {
            const hasPendingDraft = Boolean(item.pending_draft_id)
            const isDue = item.is_due || new Date(item.due_at).getTime() <= now
            const secondsRemaining = Math.max(0, Math.ceil((new Date(item.due_at).getTime() - now) / 1000))
            return (
              <article key={item.prospect_id} className="space-y-3 rounded-xl border border-slate-200 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-slate-900">{item.business_name}</span>
                      <span className="rounded-full bg-sky-100 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-sky-800">
                        {item.channel}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-slate-500">
                      No reply recorded · Last sent {new Date(item.last_sent_at).toLocaleString()} · Wait window: {item.wait_minutes} minute (temporary)
                    </div>
                    <div className="mt-1 text-xs text-slate-500">
                      {isDue
                        ? 'A follow-up can be prepared now.'
                        : `Follow-up available in ${Math.floor(secondsRemaining / 60)}:${String(secondsRemaining % 60).padStart(2, '0')}.`}
                      {item.channel === 'email' ? ' Email read status is not available.' : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {hasPendingDraft ? (
                      <span className="text-xs font-medium text-amber-700">Follow-up draft pending review below</span>
                    ) : !isDue ? (
                      <button
                        type="button"
                        disabled
                        className="cursor-not-allowed rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-500"
                      >
                        Waiting period
                      </button>
                    ) : (
                      <button
                        onClick={() => handleDraftFollowUp(item)}
                        className="px-3 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-medium hover:bg-sky-700"
                      >
                        Create follow-up draft
                      </button>
                    )}
                    <button
                      onClick={() => handleSnooze(item.prospect_id)}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-700 hover:bg-slate-50"
                    >
                      Snooze 3d
                    </button>
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="mb-1 flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-600">
                    <span>Last message sent{item.last_sent_message?.subject ? `: ${item.last_sent_message.subject}` : ''}</span>
                    <span className="rounded-full bg-slate-200 px-2 py-0.5 uppercase tracking-wide text-slate-700">{item.channel}</span>
                  </div>
                  <p className="whitespace-pre-line text-sm text-slate-700">{item.last_sent_message?.content || 'Message content unavailable.'}</p>
                </div>
              </article>
            )
          })}
          </div>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Pending Follow-up Drafts ({drafts.length})</h2>
        {drafts.length === 0 ? (
          <p className="text-sm text-slate-500">No pending follow-up drafts.</p>
        ) : (
          <div className="space-y-3">
            {drafts.map((d) => (
              <div key={d.id} className="p-4 rounded-xl border border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="text-sm font-semibold text-slate-900">{d.business_name}</div>
                      <span className="rounded-full bg-sky-100 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-sky-800">{d.channel}</span>
                    </div>
                    {d.subject && <div className="mt-1 text-xs font-medium text-slate-700">{d.subject}</div>}
                  </div>
                  <MessageStatusBadge status={d.status} />
                </div>
                <p className="text-xs text-slate-600 whitespace-pre-line">{d.content}</p>
                <div className="flex items-center gap-2">
                  {d.status !== 'approved' && (
                    <button
                      onClick={() => handleApprove(d.id)}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium inline-flex items-center gap-1"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                    </button>
                  )}
                  <button
                    onClick={() => handleSend(d)}
                    disabled={!(d.status === 'awaiting_approval' || d.status === 'approved') || !d.target_contact}
                    className="px-3 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-medium disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    <Send className="w-3.5 h-3.5" /> {d.channel === 'email'
                      ? 'Review & send email'
                      : `Open ${d.channel === 'whatsapp' ? 'WhatsApp' : 'Instagram'} draft`}
                  </button>
                  {d.status === 'approved' && openedDraftIds.includes(d.id) && (
                    <button
                      onClick={() => handleConfirmManualSend(d)}
                      className="px-3 py-1.5 rounded-lg border border-emerald-300 text-emerald-800 text-xs font-medium hover:bg-emerald-50"
                    >
                      I sent it
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
        <h2 className="text-base font-semibold text-slate-900">
          No response after 3 follow-ups ({exhausted.length})
        </h2>
        {loading ? (
          <p className="text-sm text-slate-500">Checking completed follow-ups...</p>
        ) : exhausted.length === 0 ? (
          <p className="text-sm text-slate-500">No prospects have reached the three-follow-up limit.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {exhausted.map((item) => (
              <div key={item.prospect_id} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 py-1.5 pl-4 pr-1.5 text-sm font-medium text-slate-800">
                <span>{item.business_name}</span>
                <button
                  type="button"
                  title={`Remove ${item.business_name} from this section`}
                  aria-label={`Remove ${item.business_name} from the no-response section`}
                  onClick={() => handleDismissExhausted(item)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
