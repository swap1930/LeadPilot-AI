import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Plus, Send, CheckCircle2, Sparkles, AlertTriangle, Loader2 } from 'lucide-react'
import { api, extractErrorMessage } from '../api/client'
import { MessageStatusBadge } from '../components/StatusBadge'

export default function CampaignsPage() {
  const [searchParams] = useSearchParams()
  const preselectedProspectId = searchParams.get('composeProspect') || ''

  const [campaigns, setCampaigns] = useState([])
  const [selectedCampaign, setSelectedCampaign] = useState(null)
  const [prospects, setProspects] = useState([])
  const [integrations, setIntegrations] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')

  // Create campaign form
  const [newName, setNewName] = useState('')
  const [newChannel, setNewChannel] = useState('email')
  const [newOffer, setNewOffer] = useState('')

  // Outreach composer state
  const [composeProspectId, setComposeProspectId] = useState(preselectedProspectId)
  const [composeTone, setComposeTone] = useState('professional')
  const [draftResult, setDraftResult] = useState(null)
  const [editSubject, setEditSubject] = useState('')
  const [editContent, setEditContent] = useState('')
  const [drafting, setDrafting] = useState(false)
  const [sendingId, setSendingId] = useState('')

  const loadAll = async () => {
    setLoading(true)
    try {
      const [cRes, pRes, iRes] = await Promise.all([
        api.get('/api/campaigns'),
        api.get('/api/prospects'),
        api.get('/api/integrations'),
      ])
      const camps = cRes.data.campaigns || []
      setCampaigns(camps)
      setProspects(pRes.data.prospects || [])
      setIntegrations(iRes.data.integrations || [])
      if (camps.length > 0 && !selectedCampaign) {
        await loadCampaignDetail(camps[0].id)
      }
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  const loadCampaignDetail = async (cid) => {
    try {
      const { data } = await api.get(`/api/campaigns/${cid}`)
      setSelectedCampaign(data)
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  useEffect(() => {
    loadAll()
  }, [])

  const handleCreateCampaign = async (e) => {
    e.preventDefault()
    setError('')
    try {
      const { data } = await api.post('/api/campaigns', {
        name: newName,
        channel: newChannel,
        offer_summary: newOffer,
        prospect_ids: composeProspectId ? [composeProspectId] : [],
      })
      setNewName('')
      setNewOffer('')
      await loadAll()
      await loadCampaignDetail(data.campaign.id)
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleGenerateDraft = async () => {
    if (!composeProspectId) {
      setError('Please select a prospect to compose a message for.')
      return
    }
    setError('')
    setInfo('')
    setDrafting(true)
    try {
      const channel = selectedCampaign?.campaign?.channel || 'email'
      const { data } = await api.post('/api/outreach/draft', {
        campaign_id: selectedCampaign?.campaign?.id || null,
        prospect_id: composeProspectId,
        channel,
        offer_summary: selectedCampaign?.campaign?.offer_summary || '',
        tone: composeTone,
        use_ai: true,
      })
      setDraftResult(data)
      setEditSubject(data.message.subject || '')
      setEditContent(data.message.content || '')
      if (selectedCampaign?.campaign?.id) {
        await loadCampaignDetail(selectedCampaign.campaign.id)
      }
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setDrafting(false)
    }
  }

  const handleSaveAndApprove = async (msgId) => {
    setError('')
    setInfo('')
    try {
      if (draftResult?.message?.id === msgId) {
        await api.patch(`/api/outreach/${msgId}`, { subject: editSubject, content: editContent })
      }
      const { data } = await api.post(`/api/outreach/${msgId}/approve`)
      if (draftResult?.message?.id === msgId) {
        setDraftResult((prev) => ({ ...prev, message: data.message }))
      }
      setInfo('Message approved! Review channel status and click Send when ready.')
      if (selectedCampaign?.campaign?.id) {
        await loadCampaignDetail(selectedCampaign.campaign.id)
      }
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleSend = async (msgId) => {
    setError('')
    setInfo('')
    setSendingId(msgId)
    try {
      const { data } = await api.post(`/api/outreach/${msgId}/send`, {})
      if (draftResult?.message?.id === msgId) {
        setDraftResult((prev) => ({ ...prev, message: data.message }))
      }
      setInfo('Message handed off to provider and recorded as Sent.')
      if (selectedCampaign?.campaign?.id) {
        await loadCampaignDetail(selectedCampaign.campaign.id)
      }
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setSendingId('')
    }
  }

  const activeChannel = selectedCampaign?.campaign?.channel || 'email'
  const activeIntegration = integrations.find((i) => i.channel === activeChannel)
  const isChannelConnected = activeIntegration?.connection_status === 'connected'

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Campaigns & Outreach Composer</h1>
        <p className="text-sm text-slate-600">
          Generate personalized drafts grounded in verified business facts. Human review and approval are required before any send.
        </p>
      </div>

      {error && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">{error}</div>}
      {info && <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">{info}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Campaign list + New campaign */}
        <div className="lg:col-span-4 space-y-4">
          <form onSubmit={handleCreateCampaign} className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <Plus className="w-4 h-4 text-blue-600" /> Create Campaign
            </h2>
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Pune Restaurants Web Redesign"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
            />
            <select
              value={newChannel}
              onChange={(e) => setNewChannel(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
            >
              <option value="email">Email (Gmail / SMTP)</option>
              <option value="whatsapp">WhatsApp Business Cloud API</option>
              <option value="instagram">Instagram Messaging API</option>
            </select>
            <textarea
              rows={2}
              value={newOffer}
              onChange={(e) => setNewOffer(e.target.value)}
              placeholder="Your service offer (e.g. fast mobile-friendly restaurant websites & online table booking)"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
            />
            <button type="submit" className="w-full py-2 rounded-xl bg-slate-900 text-white text-sm font-medium hover:bg-slate-800">
              Create Campaign
            </button>
          </form>

          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
            <h2 className="text-sm font-semibold text-slate-900">Your Campaigns</h2>
            {loading ? (
              <p className="text-xs text-slate-500">Loading...</p>
            ) : campaigns.length === 0 ? (
              <p className="text-xs text-slate-500">No campaigns yet. Create one above.</p>
            ) : (
              <ul className="space-y-2">
                {campaigns.map((c) => (
                  <li key={c.id}>
                    <button
                      onClick={() => loadCampaignDetail(c.id)}
                      className={`w-full text-left p-3 rounded-xl border transition-colors ${
                        selectedCampaign?.campaign?.id === c.id
                          ? 'bg-blue-50 border-blue-200'
                          : 'border-slate-100 hover:bg-slate-50'
                      }`}
                    >
                      <div className="font-medium text-sm text-slate-900">{c.name}</div>
                      <div className="text-xs text-slate-500 mt-0.5 capitalize">
                        {c.channel} · {c.prospect_count} prospects · {c.sent_count} sent
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Right: Outreach Composer + Messages */}
        <div className="lg:col-span-8 space-y-6">
          {!isChannelConnected && (
            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-sm text-amber-900 flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">{activeChannel.toUpperCase()} channel is not connected</div>
                <p className="text-xs mt-0.5">
                  You can generate, review, and approve drafts now, but sending requires connecting an authorized account in Settings.
                </p>
              </div>
            </div>
          )}

          {/* Composer Card */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">Outreach Composer (Human Approval Required)</h2>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <select
                value={composeProspectId}
                onChange={(e) => setComposeProspectId(e.target.value)}
                className="sm:col-span-6 px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
              >
                <option value="">Select a saved prospect...</option>
                {prospects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.business?.name} ({p.business?.email || 'no email'})
                  </option>
                ))}
              </select>

              <select
                value={composeTone}
                onChange={(e) => setComposeTone(e.target.value)}
                className="sm:col-span-3 px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
              >
                <option value="professional">Professional</option>
                <option value="friendly">Friendly</option>
                <option value="concise">Concise</option>
              </select>

              <button
                type="button"
                onClick={handleGenerateDraft}
                disabled={drafting}
                className="sm:col-span-3 px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 inline-flex items-center justify-center gap-1.5"
              >
                {drafting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                Draft Message
              </button>
            </div>

            {draftResult && (
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-medium text-slate-700">Status:</span>
                    <MessageStatusBadge status={draftResult.message.status} />
                    <span className="text-slate-500">· Target: {draftResult.eligibility?.target_contact || 'Unavailable'}</span>
                  </div>
                  {!draftResult.eligibility?.eligible && (
                    <span className="text-xs text-rose-700 font-medium">
                      Blocked: {draftResult.eligibility?.reasons?.join(' ')}
                    </span>
                  )}
                </div>

                {activeChannel === 'email' && (
                  <input
                    type="text"
                    value={editSubject}
                    onChange={(e) => setEditSubject(e.target.value)}
                    placeholder="Email subject"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm font-medium"
                  />
                )}

                <textarea
                  rows={7}
                  value={editContent}
                  onChange={(e) => setEditContent(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm leading-relaxed"
                />

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => handleSaveAndApprove(draftResult.message.id)}
                    className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-medium hover:bg-emerald-700 inline-flex items-center gap-1.5"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    Approve Draft
                  </button>
                  <button
                    onClick={() => handleSend(draftResult.message.id)}
                    disabled={draftResult.message.status !== 'approved' || sendingId === draftResult.message.id}
                    className="px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-40 inline-flex items-center gap-1.5"
                  >
                    <Send className="w-4 h-4" />
                    {sendingId === draftResult.message.id ? 'Sending...' : 'Send Approved Message'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Campaign Messages Queue */}
          {selectedCampaign && (
            <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
              <h3 className="text-base font-semibold text-slate-900">
                {selectedCampaign.campaign.name} — Messages ({selectedCampaign.messages.length})
              </h3>
              {selectedCampaign.messages.length === 0 ? (
                <p className="text-sm text-slate-500">No messages drafted in this campaign yet.</p>
              ) : (
                <div className="space-y-3">
                  {selectedCampaign.messages.map((m) => (
                    <div key={m.id} className="p-4 rounded-xl border border-slate-200 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-xs font-medium text-slate-700">
                          {m.channel.toUpperCase()} · {m.subject || '(No subject)'}
                        </div>
                        <MessageStatusBadge status={m.status} />
                      </div>
                      <p className="text-xs text-slate-600 whitespace-pre-line">{m.content}</p>
                      {m.error_reason && <div className="text-xs text-rose-600">Error: {m.error_reason}</div>}
                      {m.direction === 'outbound' && m.status !== 'sent' && m.status !== 'delivered' && (
                        <div className="flex items-center gap-2 pt-1">
                          {m.status !== 'approved' && (
                            <button
                              onClick={() => handleSaveAndApprove(m.id)}
                              className="px-3 py-1 rounded-lg bg-emerald-600 text-white text-xs font-medium"
                            >
                              Approve
                            </button>
                          )}
                          <button
                            onClick={() => handleSend(m.id)}
                            disabled={m.status !== 'approved'}
                            className="px-3 py-1 rounded-lg bg-blue-600 text-white text-xs font-medium disabled:opacity-40"
                          >
                            Send
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
