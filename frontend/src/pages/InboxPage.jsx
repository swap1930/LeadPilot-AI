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

function getTimestamp(value) {
  const timestamp = Date.parse(value || '')
  return Number.isNaN(timestamp) ? 0 : timestamp
}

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
  const [replyProspectId, setReplyProspectId] = useState('')
  const [replyChannel, setReplyChannel] = useState('email')
  const [replyContent, setReplyContent] = useState('')

  const load = async () => {
    setLoading(true)
    try {
      const [inboxResponse, prospectResponse] = await Promise.all([
        api.get('/api/inbox'),
        api.get('/api/prospects'),
      ])
      setMessages(inboxResponse.data.messages || [])
      setProspects(prospectResponse.data.prospects || [])
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [])

  const handleRecordReply = async (event) => {
    event.preventDefault()
    setError('')
    try {
      await api.post('/api/inbox/record-reply', {
        prospect_id: replyProspectId,
        channel: replyChannel,
        content: replyContent,
      })
      setReplyContent('')
      setNotice('Reply added to the conversation.')
      setTimeout(() => setNotice(''), 3500)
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

  const grouped = messages.reduce((groups, message) => {
    const key = `${message.prospect_id}:${message.channel}:${message.thread_id || 'conversation'}`
    if (!groups[key]) groups[key] = []
    groups[key].push(message)
    return groups
  }, {})
  const conversations = Object.entries(grouped)
    .map(([id, items]) => ({
      id,
      messages: items.sort((a, b) => getTimestamp(a.created_at) - getTimestamp(b.created_at)),
    }))
    .filter((conversation) => filterClass === 'all' || conversation.messages.some((message) => message.classification === filterClass))
    .sort((a, b) => getTimestamp(b.messages[b.messages.length - 1]?.created_at) - getTimestamp(a.messages[a.messages.length - 1]?.created_at))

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
            Review sent messages and received replies. Approved drafts appear only after you confirm they were sent.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={filterClass}
            onChange={(event) => setFilterClass(event.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
          >
            <option value="all">All conversations</option>
            {CLASSIFICATIONS.map((classification) => (
              <option key={classification} value={classification}>
                {classification.replaceAll('_', ' ')}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">{error}</div>}
      {notice && <div role="status" className="fixed bottom-5 right-5 z-40 rounded-xl bg-slate-900 px-4 py-2.5 text-sm text-white shadow-lg">{notice}</div>}

      <form onSubmit={handleRecordReply} className="grid grid-cols-1 gap-3 rounded-2xl border border-slate-200 bg-white p-4 md:grid-cols-12">
        <select
          required
          value={replyProspectId}
          onChange={(event) => setReplyProspectId(event.target.value)}
          className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm md:col-span-4"
        >
          <option value="">Choose business for reply...</option>
          {prospects.map((prospect) => (
            <option key={prospect.id} value={prospect.id}>{prospect.business?.name || 'Unknown business'}</option>
          ))}
        </select>
        <select
          value={replyChannel}
          onChange={(event) => setReplyChannel(event.target.value)}
          className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm md:col-span-2"
        >
          <option value="email">Email</option>
          <option value="whatsapp">WhatsApp</option>
          <option value="instagram">Instagram</option>
        </select>
        <input
          required
          value={replyContent}
          onChange={(event) => setReplyContent(event.target.value)}
          placeholder="Paste the reply you received..."
          className="rounded-xl border border-slate-300 px-3 py-2 text-sm md:col-span-4"
        />
        <button type="submit" className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white md:col-span-2">
          Add reply
        </button>
      </form>

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">Loading inbox...</div>
      ) : conversations.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-slate-500">
          No conversations found. After sending a draft, add a received reply above to keep the conversation together.
        </div>
      ) : (
        <div className="space-y-3">
          {conversations.map((conversation) => {
            const latest = conversation.messages[conversation.messages.length - 1]
            const expanded = expandedId === conversation.id
            const preview = latest.content?.replace(/\s+/g, ' ').slice(0, 100)
            return (
              <section key={conversation.id} className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-semibold text-sm text-slate-900">{latest.business_name}</span>
                    <span className="ml-2 text-xs capitalize text-slate-500">
                      {conversation.messages.length} messages · {latest.channel} · {latest.created_at ? new Date(latest.created_at).toLocaleString() : 'Time unavailable'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-label={`${expanded ? 'Collapse' : 'Expand'} conversation with ${latest.business_name}`}
                      onClick={() => setExpandedId(expanded ? null : conversation.id)}
                      className="inline-flex items-center gap-2 rounded-lg px-2 py-1 text-xs text-slate-600 hover:bg-slate-50"
                    >
                      {preview}{latest.content?.length > 100 ? '…' : ''}
                      <ChevronDown className={`h-4 w-4 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                    </button>
                  </div>
                </div>
                {expanded && (
                  <div className="space-y-3 border-t border-slate-100 pt-3">
                    {conversation.messages.map((m) => (
                      <article key={m.id} className={`rounded-xl p-3 ${m.direction === 'inbound' ? 'bg-blue-50' : 'bg-slate-50'}`}>
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
                            <span>{m.direction === 'inbound' ? 'Client' : 'You'}</span>
                            <span>·</span><span>{m.created_at ? new Date(m.created_at).toLocaleString() : ''}</span>
                            <MessageStatusBadge status={m.status} />
                          </div>
                          <div className="flex items-center gap-2">
                            {m.direction === 'inbound' && (
                              <select
                                aria-label="Reply classification"
                                value={m.classification || 'neutral'}
                                onChange={(event) => handleReclassify(m.id, event.target.value)}
                                className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                              >
                                {CLASSIFICATIONS.map((classification) => (
                                  <option key={classification} value={classification}>
                                    {classification.replaceAll('_', ' ')}
                                  </option>
                                ))}
                              </select>
                            )}
                            <button
                              type="button"
                              title="Delete message"
                              aria-label={`Delete message from ${m.business_name}`}
                              onClick={() => setMessageToDelete(m)}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                        {m.subject && <div className="mb-1 text-xs font-medium text-slate-800">{m.subject}</div>}
                        <p className="whitespace-pre-line text-sm text-slate-700">{m.content}</p>
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
