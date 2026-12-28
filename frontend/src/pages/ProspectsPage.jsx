import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Search, ShieldAlert, Send, Trash2, CheckCircle2, XCircle, Pencil, Plus } from 'lucide-react'
import { api, extractErrorMessage } from '../api/client'
import { WebsiteStatusBadge } from '../components/StatusBadge'

const STATUS_OPTIONS = ['all', 'new', 'relevant', 'not_relevant', 'contacted', 'interested', 'not_interested', 'converted', 'excluded']

export default function ProspectsPage() {
  const [prospects, setProspects] = useState([])
  const [statusFilter, setStatusFilter] = useState('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editingNotes, setEditingNotes] = useState({})
  const [editingNoteIds, setEditingNoteIds] = useState([])

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const { data } = await api.get('/api/prospects', {
        params: { status_filter: statusFilter, q: searchQuery || undefined },
      })
      setProspects(data.prospects || [])
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [statusFilter])

  const handleUpdate = async (prospectId, patch) => {
    try {
      await api.patch(`/api/prospects/${prospectId}`, patch)
      await load()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleSaveNote = async (prospectId) => {
    const notes = editingNotes[prospectId] || ''
    setError('')
    try {
      await api.patch(`/api/prospects/${prospectId}`, { notes })
      setProspects((current) => current.map((prospect) =>
        prospect.id === prospectId ? { ...prospect, notes } : prospect
      ))
      setEditingNoteIds((current) => current.filter((id) => id !== prospectId))
      setEditingNotes((current) => {
        const next = { ...current }
        delete next[prospectId]
        return next
      })
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleCancelNoteEdit = (prospectId) => {
    setEditingNoteIds((current) => current.filter((id) => id !== prospectId))
    setEditingNotes((current) => {
      const next = { ...current }
      delete next[prospectId]
      return next
    })
  }

  const handleExclude = async (prospectId) => {
    try {
      await api.post(`/api/prospects/${prospectId}/exclude`, {
        reason: 'Excluded by user from Prospects list',
      })
      await load()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleDelete = async (prospectId) => {
    try {
      await api.delete(`/api/prospects/${prospectId}`)
      setProspects((prev) => prev.filter((p) => p.id !== prospectId))
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Saved Prospects</h1>
          <p className="text-sm text-slate-600">Review outreach eligibility, add notes/tags, or exclude contacts.</p>
        </div>
        <Link
          to="/search"
          className="px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700"
        >
          Discover more businesses
        </Link>
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && load()}
            placeholder="Filter by business name, category, tag, or notes..."
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 text-sm"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
        >
          {STATUS_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>
              Status: {opt.replaceAll('_', ' ')}
            </option>
          ))}
        </select>
        <button onClick={load} className="px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-medium">
          Apply
        </button>
      </div>

      {error && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">{error}</div>}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
          Loading saved prospects...
        </div>
      ) : prospects.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-2">
          <p className="text-base font-semibold text-slate-800">No prospects match your filter</p>
          <p className="text-sm text-slate-500">Search for businesses and click "Save prospect" to build your outreach list.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {prospects.map((p) => {
            const biz = p.business || {}
            const emailElig = p.channel_eligibility?.email
            const noteVal = editingNotes[p.id] !== undefined ? editingNotes[p.id] : p.notes || ''
            const isEditingNote = editingNoteIds.includes(p.id)
            return (
              <div key={p.id} className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <Link to={`/businesses/${biz.id}`} className="text-base font-semibold text-slate-900 hover:text-blue-600">
                        {biz.name || 'Unknown business'}
                      </Link>
                      <WebsiteStatusBadge status={biz.website_status} />
                      {p.excluded && (
                        <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-rose-100 text-rose-800">
                          Excluded / Suppressed
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 mt-1">
                      {biz.category} · {biz.address}
                    </div>
                    <div className="text-xs text-slate-700 mt-1.5 flex flex-wrap items-center gap-3">
                      <span>Email: {biz.email || 'Not found'}</span>
                      <span>Phone: {biz.phone || 'Not found'}</span>
                      <span className="inline-flex items-center gap-1">
                        Email eligible:{' '}
                        {emailElig?.eligible ? (
                          <span className="text-emerald-700 inline-flex items-center gap-0.5 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Yes
                          </span>
                        ) : (
                          <span className="text-amber-700 inline-flex items-center gap-0.5 font-medium" title={emailElig?.reasons?.join(' ')}>
                            <XCircle className="w-3.5 h-3.5" /> {emailElig?.reasons?.[0] || 'No'}
                          </span>
                        )}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <select
                      value={p.status}
                      onChange={(e) => handleUpdate(p.id, { status: e.target.value })}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs bg-white"
                    >
                      {STATUS_OPTIONS.filter((o) => o !== 'all').map((opt) => (
                        <option key={opt} value={opt}>
                          {opt.replaceAll('_', ' ')}
                        </option>
                      ))}
                    </select>
                    <Link
                      to={`/composer?composeProspect=${p.id}`}
                      className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 inline-flex items-center gap-1"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Compose
                    </Link>
                    {!p.excluded && (
                      <button
                        onClick={() => handleExclude(p.id)}
                        title="Exclude from future outreach"
                        className="p-1.5 rounded-lg border border-amber-200 text-amber-700 hover:bg-amber-50"
                      >
                        <ShieldAlert className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      onClick={() => handleDelete(p.id)}
                      title="Delete prospect"
                      className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-100">
                  {isEditingNote ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        autoFocus
                        value={noteVal}
                        onChange={(e) => setEditingNotes((prev) => ({ ...prev, [p.id]: e.target.value }))}
                        placeholder="Add research notes..."
                        className="flex-1 min-w-[200px] px-3 py-2 rounded-lg border border-slate-200 text-sm"
                      />
                      <button
                        onClick={() => handleSaveNote(p.id)}
                        className="px-3 py-2 rounded-lg bg-blue-600 text-xs font-medium text-white hover:bg-blue-700"
                      >
                        Save note
                      </button>
                      <button
                        onClick={() => handleCancelNoteEdit(p.id)}
                        className="px-3 py-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : p.notes ? (
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="min-w-0 flex-1 whitespace-pre-line text-sm text-slate-600">{p.notes}</p>
                      <button
                        onClick={() => {
                          setEditingNotes((current) => ({ ...current, [p.id]: p.notes }))
                          setEditingNoteIds((current) => [...current, p.id])
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Pencil className="h-3.5 w-3.5" /> Edit note
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => {
                        setEditingNotes((current) => ({ ...current, [p.id]: '' }))
                        setEditingNoteIds((current) => [...current, p.id])
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add note
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
