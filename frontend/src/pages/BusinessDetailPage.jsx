import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft,
  RefreshCw,
  ExternalLink,
  ShieldAlert,
  Sparkles,
  Loader2,
  Bookmark,
  Send,
} from 'lucide-react'
import { api, extractErrorMessage } from '../api/client'
import { VerificationBadge, WebsiteStatusBadge, MessageStatusBadge } from '../components/StatusBadge'
import BusinessMap from '../components/BusinessMap'

export default function BusinessDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [corrType, setCorrType] = useState('email')
  const [corrValue, setCorrValue] = useState('')
  const [corrStatus, setCorrStatus] = useState('verified')
  const [savingCorr, setSavingCorr] = useState(false)

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const res = await api.get(`/api/businesses/${id}`)
      setData(res.data)
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [id])

  const handleRefresh = async () => {
    setRefreshing(true)
    setError('')
    try {
      const res = await api.post(`/api/businesses/${id}/refresh`)
      setData(res.data)
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setRefreshing(false)
    }
  }

  const handleSaveProspect = async () => {
    try {
      await api.post('/api/prospects', { business_id: id })
      await load()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleExclude = async () => {
    if (!data?.prospect?.id) return
    try {
      await api.post(`/api/prospects/${data.prospect.id}/exclude`, {
        reason: 'Excluded from Business Details page',
      })
      await load()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleSaveCorrection = async (e) => {
    e.preventDefault()
    setSavingCorr(true)
    try {
      const res = await api.patch(`/api/businesses/${id}/contacts`, {
        type: corrType,
        value: corrValue,
        verification_status: corrStatus,
        note: `Updated ${corrType} manually`,
      })
      setData(res.data)
      setCorrValue('')
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setSavingCorr(false)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-500 gap-2">
        <Loader2 className="w-5 h-5 animate-spin" /> Loading business profile...
      </div>
    )
  }

  if (!data?.business) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
        <p className="text-rose-600 text-sm mb-3">{error || 'Business not found'}</p>
        <Link to="/search" className="text-blue-600 text-sm font-medium hover:underline">
          Back to Search
        </Link>
      </div>
    )
  }

  const { business, contact_points, research_evidence, ai_research, prospect, messages } = data

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Checking public sources...' : 'Re-check public contacts'}
          </button>

          {!prospect ? (
            <button
              onClick={handleSaveProspect}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700"
            >
              <Bookmark className="w-4 h-4" />
              Save to Prospects
            </button>
          ) : (
            <>
              <Link
                to={`/campaigns?composeProspect=${prospect.id}`}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700"
              >
                <Send className="w-4 h-4" />
                Draft Outreach
              </Link>
              {!prospect.excluded && (
                <button
                  onClick={handleExclude}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 text-sm font-medium hover:bg-rose-100"
                >
                  <ShieldAlert className="w-4 h-4" />
                  Exclude
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {error && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">{error}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 space-y-6">
          {/* Header Card */}
          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h1 className="text-2xl font-bold text-slate-900">{business.name}</h1>
                <p className="text-sm text-slate-600 mt-1">
                  {business.category} · {business.address}
                </p>
              </div>
              <WebsiteStatusBadge status={business.website_status} />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm pt-2 border-t border-slate-100">
              <div>
                <span className="text-xs text-slate-500 block">Source</span>
                <span className="font-medium text-slate-800">{business.source || 'OpenStreetMap'}</span>
              </div>
              <div>
                <span className="text-xs text-slate-500 block">Last Checked</span>
                <span className="font-medium text-slate-800">
                  {business.last_checked_at ? new Date(business.last_checked_at).toLocaleString() : 'Not checked'}
                </span>
              </div>
              <div>
                <span className="text-xs text-slate-500 block">Rating</span>
                <span className="font-medium text-slate-800">
                  {business.rating ? `${business.rating} (${business.review_count || 0} reviews)` : 'Not supplied by provider'}
                </span>
              </div>
              <div>
                <span className="text-xs text-slate-500 block">Prospect Status</span>
                <span className="font-medium text-slate-800">
                  {prospect ? (prospect.excluded ? 'Excluded / Suppressed' : prospect.status) : 'Not saved yet'}
                </span>
              </div>
            </div>
          </div>

          {/* Evidence-Grounded AI Research */}
          {ai_research && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3">
              <div className="flex items-center gap-2 text-slate-900 font-semibold">
                <Sparkles className="w-4 h-4 text-blue-600" />
                Evidence-Backed Research Summary
              </div>
              <p className="text-sm text-slate-700 leading-relaxed">{ai_research.summary}</p>
              {ai_research.opportunities?.length > 0 && (
                <div className="pt-2">
                  <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                    Potential Opportunities (verify before pitching)
                  </div>
                  <ul className="list-disc pl-5 text-sm text-slate-700 space-y-1">
                    {ai_research.opportunities.map((op, i) => (
                      <li key={i}>{op}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Contact Points & Verification */}
          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">Contact Points & Confidence</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500">
                    <th className="py-2 pr-4">Channel</th>
                    <th className="py-2 pr-4">Value</th>
                    <th className="py-2 pr-4">Status</th>
                    <th className="py-2 pr-4">Source</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {contact_points.map((cp) => (
                    <tr key={cp.id}>
                      <td className="py-2.5 pr-4 font-medium capitalize text-slate-800">{cp.type}</td>
                      <td className="py-2.5 pr-4 text-slate-700 break-all">
                        {cp.value ? (
                          cp.value.startsWith('http') ? (
                            <a href={cp.value} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline inline-flex items-center gap-1">
                              {cp.value} <ExternalLink className="w-3 h-3" />
                            </a>
                          ) : (
                            cp.value
                          )
                        ) : (
                          <span className="text-slate-400">Not available</span>
                        )}
                      </td>
                      <td className="py-2.5 pr-4">
                        <VerificationBadge status={cp.verification_status} />
                      </td>
                      <td className="py-2.5 pr-4 text-xs text-slate-500">{cp.public_source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Correct Contact Form */}
            <form onSubmit={handleSaveCorrection} className="pt-4 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-12 gap-2">
              <select
                value={corrType}
                onChange={(e) => setCorrType(e.target.value)}
                className="sm:col-span-3 px-2.5 py-2 rounded-lg border border-slate-300 text-xs bg-white"
              >
                <option value="email">Email</option>
                <option value="phone">Phone</option>
                <option value="website">Website</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="instagram">Instagram</option>
              </select>
              <input
                type="text"
                value={corrValue}
                onChange={(e) => setCorrValue(e.target.value)}
                placeholder="Correct or add value"
                className="sm:col-span-5 px-3 py-2 rounded-lg border border-slate-300 text-xs"
              />
              <select
                value={corrStatus}
                onChange={(e) => setCorrStatus(e.target.value)}
                className="sm:col-span-2 px-2 py-2 rounded-lg border border-slate-300 text-xs bg-white"
              >
                <option value="verified">Verified</option>
                <option value="unverified">Unverified</option>
                <option value="not_found">Not found</option>
              </select>
              <button
                type="submit"
                disabled={savingCorr}
                className="sm:col-span-2 px-3 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
              >
                Save fix
              </button>
            </form>
          </div>

          {/* Research Evidence */}
          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3">
            <h2 className="text-base font-semibold text-slate-900">Source Evidence Log</h2>
            {research_evidence.length === 0 ? (
              <p className="text-sm text-slate-500">No source evidence logged yet.</p>
            ) : (
              <ul className="space-y-2.5 text-sm">
                {research_evidence.map((ev) => (
                  <li key={ev.id} className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                    <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
                      <span className="font-medium text-slate-700">{ev.source_name} · {ev.field}</span>
                      <span>{new Date(ev.retrieved_at).toLocaleString()}</span>
                    </div>
                    <p className="text-slate-700 text-xs">{ev.evidence_summary}</p>
                    {ev.source_url && (
                      <a href={ev.source_url} target="_blank" rel="noreferrer" className="text-xs text-blue-600 hover:underline mt-1 inline-block">
                        {ev.source_url}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Right Column: Map + Messages */}
        <div className="lg:col-span-4 space-y-6">
          {business.geo?.lat != null && (
            <BusinessMap center={business.geo} businesses={[business]} height="260px" />
          )}

          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
            <h2 className="text-base font-semibold text-slate-900">Outreach History</h2>
            {messages.length === 0 ? (
              <p className="text-xs text-slate-500">No messages drafted or sent to this business yet.</p>
            ) : (
              <ul className="space-y-3">
                {messages.map((m) => (
                  <li key={m.id} className="p-3 rounded-xl border border-slate-100 bg-slate-50 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium capitalize">{m.direction} · {m.channel}</span>
                      <MessageStatusBadge status={m.status} />
                    </div>
                    {m.subject && <div className="text-xs font-medium text-slate-800">{m.subject}</div>}
                    <p className="text-xs text-slate-600 whitespace-pre-line line-clamp-4">{m.content}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
