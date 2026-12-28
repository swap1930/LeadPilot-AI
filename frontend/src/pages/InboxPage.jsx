import { useEffect, useState } from 'react'
import { ChevronDown, Trash2 } from 'lucide-react'
import { api, extractErrorMessage } from '../api/client'
import { MessageStatusBadge } from '../components/StatusBadge'
import ConfirmDialog from '../components/ConfirmDialog'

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
  const [expandedId, setExpandedId] = useState(null)
  const [messageToDelete, setMessageToDelete] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [notice, setNotice] = useState('')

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

  const handleDelete = async () => {
    if (!messageToDelete || deleting) return
    setError('')
    setDeleting(true)
    try {
      await api.delete(`/api/messages/${messageToDelete.id}`)
      if (expandedId === messageToDelete.id) setExpandedId(null)
      await load()
      setNotice('Message deleted from Inbox.')
      setTimeout(() => setNotice(''), 3000)
      setMessageToDelete(null)
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="space-y-6">
      <ConfirmDialog
        open={Boolean(messageToDelete)}
        title="Delete message?"
        message="This message will be permanently removed from Inbox."
        confirmLabel="Delete message"
        pending={deleting}
        onConfirm={handleDelete}
        onCancel={() => setMessageToDelete(null)}
      />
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
      {notice && <div role="status" className="fixed bottom-5 right-5 z-40 rounded-xl bg-slate-900 px-4 py-2.5 text-sm text-white shadow-lg">{notice}</div>}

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
          {messages.map((m) => {
            const expanded = expandedId === m.id
            const preview = m.content?.replace(/\s+/g, ' ').slice(0, 80)

            return (
              <div
                key={m.id}
                role="button"
                tabIndex={0}
                aria-expanded={expanded}
                onClick={() => setExpandedId(expanded ? null : m.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    setExpandedId(expanded ? null : m.id)
                  }
                }}
                className="bg-white border border-slate-200 rounded-2xl p-5 space-y-2 cursor-pointer hover:border-slate-300"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-semibold text-sm text-slate-900">{m.business_name}</span>
                    <span className="ml-2 text-xs text-slate-500 capitalize">
                      {m.direction} · {m.channel}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {expanded && <MessageStatusBadge status={m.status} />}
                    <button
                      type="button"
                      title="Delete message"
                      aria-label={`Delete message from ${m.business_name}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        setMessageToDelete(m)
                      }}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                    <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                  </div>
                </div>

                {m.subject && <div className="text-xs font-medium text-slate-800">{m.subject}</div>}
                <p className="text-sm text-slate-600">
                  {expanded ? null : `${preview}${m.content?.length > 80 ? '...' : ''}`}
                </p>

                {expanded && (
                  <div className="pt-3 border-t border-slate-100 space-y-3" onClick={(e) => e.stopPropagation()}>
                    {m.direction === 'inbound' && (
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-slate-500">Reply classification:</span>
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
                      </div>
                    )}
                    <p className="text-sm text-slate-700 whitespace-pre-line">{m.content}</p>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
