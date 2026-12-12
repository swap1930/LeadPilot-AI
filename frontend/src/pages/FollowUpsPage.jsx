import { useEffect, useState } from 'react'
import { Clock, CheckCircle2, Send } from 'lucide-react'
import { api, extractErrorMessage } from '../api/client'
import { MessageStatusBadge } from '../components/StatusBadge'

export default function FollowUpsPage() {
  const [due, setDue] = useState([])
  const [drafts, setDrafts] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')

  const load = async () => {
    setLoading(true)
    try {
      const { data } = await api.get('/api/follow-ups')
      setDue(data.due_follow_ups || [])
      setDrafts(data.pending_drafts || [])
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [])

  const handleDraftFollowUp = async (item) => {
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

  const handleApprove = async (id) => {
    try {
      await api.post(`/api/follow-ups/${id}/approve`)
      await load()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleSend = async (id) => {
    setError('')
    try {
      await api.post(`/api/outreach/${id}/send`, {})
      setInfo('Follow-up sent and logged.')
      await load()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Follow-up Queue</h1>
        <p className="text-sm text-slate-600">
          Prospects appear here only after your configured waiting period passes without a reply.
        </p>
      </div>

      {error && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">{error}</div>}
      {info && <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">{info}</div>}

      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
        <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
          <Clock className="w-4 h-4 text-amber-600" /> Due for Follow-up ({due.length})
        </h2>
        {loading ? (
          <p className="text-sm text-slate-500">Checking follow-ups...</p>
        ) : due.length === 0 ? (
          <p className="text-sm text-slate-500">No follow-ups are currently due.</p>
        ) : (
          <div className="space-y-3">
            {due.map((item) => (
              <div key={item.prospect_id} className="p-4 rounded-xl border border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-sm text-slate-900">{item.business_name}</div>
                  <div className="text-xs text-slate-500">
                    Last sent {new Date(item.last_sent_at).toLocaleDateString()} · Wait window: {item.wait_days} days
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleDraftFollowUp(item)}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700"
                  >
                    Generate Draft
                  </button>
                  <button
                    onClick={() => handleSnooze(item.prospect_id)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-700 hover:bg-slate-50"
                  >
                    Snooze 3d
                  </button>
                </div>
              </div>
            ))}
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
                  <div className="text-xs font-semibold text-slate-800">{d.subject}</div>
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
                    onClick={() => handleSend(d.id)}
                    disabled={d.status !== 'approved'}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    <Send className="w-3.5 h-3.5" /> Send
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
