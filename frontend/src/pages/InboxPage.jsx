import { useEffect, useState } from 'react'
import { ChevronDown, Filter, MessageSquare, Search, Trash2 } from 'lucide-react'
import { api, extractErrorMessage } from '../api/client'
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
  const [search, setSearch] = useState('')
  const [filterClass, setFilterClass] = useState('all')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [expandedId, setExpandedId] = useState(null)
  const [messageToDelete, setMessageToDelete] = useState(null)
  const [conversationToDelete, setConversationToDelete] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [deletingConversation, setDeletingConversation] = useState(false)
  const [notice, setNotice] = useState('')

  const load = async () => {
    setLoading(true)
    try {
      const inboxResponse = await api.get('/api/inbox')
      setMessages(inboxResponse.data.messages || [])
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [])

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

  const handleDeleteConversation = async () => {
    if (!conversationToDelete || deletingConversation) return
    setError('')
    setDeletingConversation(true)
    try {
      await api.delete('/api/inbox/conversations', {
        data: {
          prospect_id: conversationToDelete.prospect_id,
          channel: conversationToDelete.channel,
          thread_id: conversationToDelete.thread_id || null,
        },
      })
      if (expandedId === conversationToDelete.id) setExpandedId(null)
      await load()
      setNotice(`Chat with ${conversationToDelete.business_name} deleted from Inbox.`)
      setTimeout(() => setNotice(''), 3000)
      setConversationToDelete(null)
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setDeletingConversation(false)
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
      prospect_id: items[0].prospect_id,
      channel: items[0].channel,
      thread_id: items[0].thread_id || null,
      business_name: items[items.length - 1].business_name,
    }))
    .filter((conversation) => conversation.messages.some((message) => (message.business_name || '').toLowerCase().includes(search.trim().toLowerCase())))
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
      <ConfirmDialog
        open={Boolean(conversationToDelete)}
        title="Delete entire chat?"
        message={conversationToDelete
          ? `This permanently deletes all ${conversationToDelete.channel} messages in the chat with ${conversationToDelete.business_name}. This cannot be undone.`
          : ''}
        confirmLabel="Delete chat"
        pending={deletingConversation}
        onConfirm={handleDeleteConversation}
        onCancel={() => setConversationToDelete(null)}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Inbox & Replies</h1>
          <p className="text-sm text-slate-600">
            Search company conversations to review sent messages and recorded replies. Email replies are not synced automatically.
          </p>
        </div>
      </div>

      {error && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">{error}</div>}
      {notice && <div role="status" className="fixed bottom-5 right-5 z-40 rounded-xl bg-slate-900 px-4 py-2.5 text-sm text-white shadow-lg">{notice}</div>}

      <div className="flex flex-col gap-3 sm:flex-row">
        <label className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search conversations by company..."
            aria-label="Search conversations by company"
            className="w-full border-0 bg-transparent text-sm outline-none placeholder:text-slate-400 focus:ring-0"
          />
        </label>
        <label className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-white px-3 py-2">
          <Filter className="h-4 w-4 text-slate-400" />
          <select
            value={filterClass}
            onChange={(event) => setFilterClass(event.target.value)}
            aria-label="Filter conversations by reply classification"
            className="min-w-36 border-0 bg-transparent text-sm text-slate-700 focus:ring-0"
          >
            <option value="all">All conversations</option>
            {CLASSIFICATIONS.map((classification) => (
              <option key={classification} value={classification}>
                {classification.replaceAll('_', ' ')}
              </option>
            ))}
          </select>
        </label>
      </div>

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">Loading inbox...</div>
      ) : conversations.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-slate-500">
          {search || filterClass !== 'all' ? 'No conversations match your search and filter.' : 'No conversations found.'}
        </div>
      ) : (
        <div className="space-y-3">
          {conversations.map((conversation) => {
            const latest = conversation.messages[conversation.messages.length - 1]
            const expanded = expandedId === conversation.id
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
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <MessageSquare className="h-4 w-4" />
                      {expanded ? 'Hide chat' : 'View chat'}
                      <ChevronDown className={`h-4 w-4 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                    </button>
                    <button
                      type="button"
                      title={`Delete entire chat with ${latest.business_name}`}
                      aria-label={`Delete entire chat with ${latest.business_name}`}
                      onClick={() => setConversationToDelete(conversation)}
                      className="inline-flex items-center gap-2 rounded-lg border border-rose-200 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50"
                    >
                      <Trash2 className="h-4 w-4" />
                      <span className="hidden sm:inline">Delete chat</span>
                    </button>
                  </div>
                </div>
                {expanded && (
                  <div className="space-y-4 rounded-xl border-t border-slate-100 bg-slate-50/70 px-3 py-4 sm:px-5">
                    {conversation.messages.map((m) => (
                      <div key={m.id} className={`flex ${m.direction === 'inbound' ? 'justify-start' : 'justify-end'}`}>
                        <article className={`w-full max-w-[85%] rounded-2xl p-3 shadow-sm sm:max-w-[75%] ${m.direction === 'inbound' ? 'rounded-tl-sm bg-white' : 'rounded-tr-sm bg-sky-100'}`}>
                          <div className={`mb-2 flex flex-wrap items-center justify-between gap-2 text-xs ${m.direction === 'inbound' ? 'text-slate-500' : 'text-slate-500'}`}>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold">{m.direction === 'inbound' ? latest.business_name : 'You'}</span>
                              <span>{m.created_at ? new Date(m.created_at).toLocaleString() : ''}</span>
                              <span className={`rounded-full px-2 py-0.5 font-medium ${m.direction === 'inbound' ? 'bg-slate-100 text-slate-600' : 'bg-sky-200 text-sky-900'}`}>
                                {m.status?.replaceAll('_', ' ')}
                              </span>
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
                                className={`rounded-lg p-1.5 ${m.direction === 'inbound' ? 'text-slate-400 hover:bg-rose-50 hover:text-rose-600' : 'text-slate-500 hover:bg-sky-200 hover:text-slate-800'}`}
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                          {m.subject && <div className="mb-1 text-xs font-semibold text-slate-800">{m.subject}</div>}
                          <p className="whitespace-pre-line text-sm text-slate-700">{m.content}</p>
                        </article>
                      </div>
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
