import { useEffect, useState } from 'react'
import { api, extractErrorMessage } from '../api/client'
import { MessageStatusBadge } from '../components/StatusBadge'

const CLASSIFICATIONS = [
  'interested',
  'meeting_requested',
  'not_interested',
  'neutral',
  'unsubscribed',
  'converted',
]

export default function InboxPage() {
  const [messages, setMessages] = useState([])
  const [prospects, setProspects] = useState([])
  const [filterClass, setFilterClass] = useState('all')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // Log reply form
  const [replyProspectId, setReplyProspectId] = useState('')
  const [replyContent, setReplyContent] = useState('')

  const load = async () => {
    setLoading(true)
    try {
      const [inRes, pRes] = await Promise.all([
        api.get('/api/inbox', { params: { classification: filterClass } }),
        api.get('/api/prospects'),
      ])
      setMessages(inRes.data.messages || [])
      setProspects(pRes.data.prospects || [])
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [filterClass])

  const handleRecordReply = async (e) => {
    e.preventDefault()
    setError('')
    try {
      await api.post('/api/inbox/record-reply', {
        prospect_id: replyProspectId,
        channel: 'email',
        content: replyContent,
      })
      setReplyContent('')
      await load()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleReclassify = async (msgId, classification) => {
    try {
      await api.patch(`/api/messages/${msgId}/classification`, { classification })
      await load()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Inbox & Replies</h1>
          <p className="text-sm text-slate-600">
            Track outbound messages and incoming replies. AI reply labels are suggestions and can be corrected manually.
          </p>
        </div>
        <select
          value={filterClass}
          onChange={(e) => setFilterClass(e.target.value)}
          className="px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
        >
          <option value="all">All messages</option>
          {CLASSIFICATIONS.map((c) => (
            <option key={c} value={c}>
              {c.replaceAll('_', ' ')}
            </option>
          ))}
        </select>
      </div>

      {error && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">{error}</div>}

      {/* Log incoming reply manually */}
      <form onSubmit={handleRecordReply} className="bg-white border border-slate-200 rounded-2xl p-4 grid grid-cols-1 md:grid-cols-12 gap-3">
        <select
          required
          value={replyProspectId}
          onChange={(e) => setReplyProspectId(e.target.value)}
          className="md:col-span-4 px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
        >
          <option value="">Log an incoming reply for prospect...</option>
          {prospects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.business?.name}
            </option>
          ))}
        </select>
        <input
          type="text"
          required
          value={replyContent}
          onChange={(e) => setReplyContent(e.target.value)}
          placeholder="Paste received reply text (auto-classified with opt-out detection)..."
          className="md:col-span-6 px-3 py-2 rounded-xl border border-slate-300 text-sm"
        />
        <button type="submit" className="md:col-span-2 px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-medium">
          Record Reply
        </button>
      </form>

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">Loading inbox...</div>
      ) : messages.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-slate-500">
          No messages or replies yet.
        </div>
      ) : (
        <div className="space-y-3">
          {messages.map((m) => (
            <div key={m.id} className="bg-white border border-slate-200 rounded-2xl p-5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-sm text-slate-900">{m.business_name}</span>
                  <span className="ml-2 text-xs text-slate-500 capitalize">
                    {m.direction} · {m.channel}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <MessageStatusBadge status={m.status} />
                  {m.direction === 'inbound' && (
                    <select
                      value={m.classification || 'neutral'}
                      onChange={(e) => handleReclassify(m.id, e.target.value)}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 text-xs bg-white"
                    >
                      {CLASSIFICATIONS.map((c) => (
                        <option key={c} value={c}>
                          {c.replaceAll('_', ' ')}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
              {m.subject && <div className="text-xs font-medium text-slate-800">{m.subject}</div>}
              <p className="text-sm text-slate-700 whitespace-pre-line">{m.content}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
