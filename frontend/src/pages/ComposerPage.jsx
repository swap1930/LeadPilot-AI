import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CheckCircle2, ChevronDown, Loader2, Send, Sparkles } from 'lucide-react'
import { api, extractErrorMessage } from '../api/client'
import { MessageStatusBadge } from '../components/StatusBadge'
import { openManualOutreach } from '../utils/manualOutreach'

export default function ComposerPage() {
  const [searchParams] = useSearchParams()
  const initialCampaignId = searchParams.get('campaignId') || ''
  const initialProspectId = searchParams.get('composeProspect') || ''
  const [campaigns, setCampaigns] = useState([])
  const [prospects, setProspects] = useState([])
  const [selectedCampaign, setSelectedCampaign] = useState(null)
  const [campaignId, setCampaignId] = useState(initialCampaignId)
  const [prospectId, setProspectId] = useState(initialProspectId)
  const [channel, setChannel] = useState('email')
  const [tone, setTone] = useState('professional')
  const [draftResult, setDraftResult] = useState(null)
  const [editSubject, setEditSubject] = useState('')
  const [editContent, setEditContent] = useState('')
  const [loading, setLoading] = useState(true)
  const [drafting, setDrafting] = useState(false)
  const [sending, setSending] = useState(false)
  const [manualSendReady, setManualSendReady] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')

  useEffect(() => {
    const load = async () => {
      try {
        const [campaignRes, prospectRes] = await Promise.all([
          api.get('/api/campaigns'),
          api.get('/api/prospects'),
        ])
        setCampaigns(campaignRes.data.campaigns || [])
        setProspects(prospectRes.data.prospects || [])
        if (initialCampaignId) {
          const { data } = await api.get(`/api/campaigns/${initialCampaignId}`)
          setSelectedCampaign(data)
          if (!data.prospects.some((member) => member.id === initialProspectId)) {
            setProspectId(data.prospects[0]?.id || '')
          }
        } else if (initialProspectId) {
          setProspectId(initialProspectId)
        }
      } catch (err) {
        if (channel === 'email' && err.response?.status === 502) {
          setDraftResult((current) => current && ({
            ...current,
            message: { ...current.message, status: 'failed' },
          }))
        }
        setError(extractErrorMessage(err))
      } finally {
        setLoading(false)
      }
    }
    load()
  }, [])

  const handleCampaignChange = async (nextCampaignId) => {
    setError('')
    setInfo('')
    setDraftResult(null)
    setCampaignId(nextCampaignId)
    if (!nextCampaignId) {
      setSelectedCampaign(null)
      setChannel('email')
      return
    }
    try {
      const { data } = await api.get(`/api/campaigns/${nextCampaignId}`)
      setSelectedCampaign(data)
      setProspectId(data.prospects[0]?.id || '')
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleChannelChange = (nextChannel) => {
    setChannel(nextChannel)
    setDraftResult(null)
    setManualSendReady(false)
    setInfo('')
  }

  const availableProspects = selectedCampaign
    ? selectedCampaign.prospects.map((member) => ({
        id: member.id,
        business: member.business,
      }))
    : prospects

  const selectedProspect = availableProspects.find((prospect) => prospect.id === prospectId)
  const handleGenerateDraft = async () => {
    if (!prospectId) {
      setError(selectedCampaign
        ? 'Add a business to this campaign before drafting a message.'
        : 'Select a saved business to compose a message for.')
      return
    }
    setError('')
    setInfo('')
    setManualSendReady(false)
    setDrafting(true)
    try {
      const { data } = await api.post('/api/outreach/draft', {
        campaign_id: campaignId || null,
        prospect_id: prospectId,
        channel,
        offer_summary: selectedCampaign?.campaign?.offer_summary || '',
        tone,
        use_ai: true,
      })
      setDraftResult(data)
      setEditSubject(data.message.subject || '')
      setEditContent(data.message.content || '')
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setDrafting(false)
    }
  }

  const handleApprove = async () => {
    if (!draftResult) return
    setError('')
    setInfo('')
    try {
      await api.patch(`/api/outreach/${draftResult.message.id}`, {
        subject: editSubject,
        content: editContent,
      })
      const { data } = await api.post(`/api/outreach/${draftResult.message.id}/approve`)
      setDraftResult((current) => ({ ...current, message: data.message }))
      setInfo('Message approved. Send email through the configured SMTP server, or open the social channel draft to send manually.')
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleSend = async () => {
    if (!draftResult) return
    setError('')
    setInfo('')
    setSending(true)
    try {
      if (channel === 'email') {
        const { data } = await api.post(`/api/outreach/${draftResult.message.id}/send`)
        setDraftResult((current) => ({ ...current, message: data.message }))
        setManualSendReady(false)
        setInfo('Email submitted to your SMTP server.')
        return
      }

      const result = await openManualOutreach(
        channel,
        draftResult.eligibility?.target_contact,
        editSubject,
        editContent,
      )
      if (result.error) setError(result.error)
      else {
        setInfo(result.info)
        setManualSendReady(true)
      }
    } catch (err) {
      if (channel === 'email' && err.response?.status === 502) {
        setDraftResult((current) => current && ({
          ...current,
          message: { ...current.message, status: 'failed' },
        }))
      }
      setError(extractErrorMessage(err))
    } finally {
      setSending(false)
    }
  }

  const handleConfirmManualSend = async () => {
    if (!draftResult) return
    setError('')
    try {
      const { data } = await api.post(`/api/outreach/${draftResult.message.id}/manual-sent`)
      setDraftResult((current) => ({ ...current, message: data.message }))
      setManualSendReady(false)
      setInfo('Manual send recorded. Replies are not imported automatically; add them in Inbox to keep the conversation together.')
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header>
        <h1 className="text-xl font-bold text-slate-900">Composer</h1>
        <p className="text-sm text-slate-600">
          Create, review, and approve a personalized outreach message. Nothing is sent without your approval.
        </p>
      </header>

      {error && <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</div>}
      {info && <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{info}</div>}

      <section className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-7 space-y-6">
        <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-12">
          <label className="flex flex-col gap-2 text-xs font-medium text-slate-700 sm:col-span-3">
            Campaign (optional)
            <div className="relative">
              <select
                value={campaignId}
                onChange={(event) => handleCampaignChange(event.target.value)}
                className="w-full appearance-none rounded-xl border border-slate-300 bg-white py-2.5 pl-3 pr-10 text-sm font-normal"
                disabled={loading}
              >
                <option value="">No campaign</option>
                {campaigns.map((campaign) => (
                  <option key={campaign.id} value={campaign.id}>{campaign.name}</option>
                ))}
              </select>
              <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            </div>
          </label>

          <label className="flex flex-col gap-2 text-xs font-medium text-slate-700 sm:col-span-4">
            Business
            <div className="relative">
              <select
                value={prospectId}
                onChange={(event) => setProspectId(event.target.value)}
                className="w-full appearance-none rounded-xl border border-slate-300 bg-white py-2.5 pl-3 pr-10 text-sm font-normal"
                disabled={loading}
              >
                <option value="">Select a saved business...</option>
                {availableProspects.map((prospect) => (
                  <option key={prospect.id} value={prospect.id}>
                    {prospect.business?.name || 'Unknown business'}
                  </option>
                ))}
              </select>
              <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            </div>
          </label>

          <label className="flex flex-col gap-2 text-xs font-medium text-slate-700 sm:col-span-2">
            Tone
            <div className="relative">
              <select
                value={tone}
                onChange={(event) => setTone(event.target.value)}
                className="w-full appearance-none rounded-xl border border-slate-300 bg-white py-2.5 pl-3 pr-10 text-sm font-normal"
              >
                <option value="professional">Professional</option>
                <option value="friendly">Friendly</option>
                <option value="concise">Concise</option>
              </select>
              <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            </div>
          </label>

          <label className="flex flex-col gap-2 text-xs font-medium text-slate-700 sm:col-span-3">
            Channel
            <div className="relative">
              <select
                value={channel}
                onChange={(event) => handleChannelChange(event.target.value)}
                className="w-full appearance-none rounded-xl border border-slate-300 bg-white py-2.5 pl-3 pr-10 text-sm font-normal disabled:bg-slate-50 disabled:text-slate-500"
              >
                <option value="email">Email</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="instagram">Instagram</option>
              </select>
              <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            </div>
          </label>
        </div>

        {selectedCampaign ? (
          <p className="rounded-xl bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
            Campaign offer: {selectedCampaign.campaign.offer_summary || 'No campaign offer set'}
          </p>
        ) : null}

        <button
          type="button"
          onClick={handleGenerateDraft}
          disabled={loading || drafting || !selectedProspect}
          className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-40"
        >
          {drafting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
          {drafting ? 'Drafting...' : 'Draft message'}
        </button>
      </section>

      {draftResult && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium text-slate-700">Status:</span>
            <MessageStatusBadge status={draftResult.message.status} />
            <span className="text-slate-500">· Target: {draftResult.eligibility?.target_contact || 'Unavailable'}</span>
          </div>
          {!draftResult.eligibility?.eligible && (
            <p className="text-xs font-medium text-rose-700">Blocked: {draftResult.eligibility?.reasons?.join(' ')}</p>
          )}
          {channel === 'email' && (
            <input
              value={editSubject}
              onChange={(event) => setEditSubject(event.target.value)}
              disabled={draftResult.message.status === 'approved'}
              placeholder="Email subject"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-medium disabled:bg-slate-50"
            />
          )}
          <textarea
            rows={8}
            value={editContent}
            onChange={(event) => setEditContent(event.target.value)}
            disabled={draftResult.message.status === 'approved'}
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm leading-relaxed disabled:bg-slate-50"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleApprove}
              disabled={draftResult.message.status === 'sent' || draftResult.message.status === 'delivered'}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-40"
            >
              <CheckCircle2 className="h-4 w-4" /> Approve draft
            </button>
            <button
              type="button"
              onClick={handleSend}
              disabled={draftResult.message.status !== 'approved' || sending || !draftResult.eligibility?.eligible}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-40"
            >
              <Send className="h-4 w-4" /> {sending ? (channel === 'email' ? 'Sending...' : 'Opening...') : channel === 'email' ? 'Send email' : `Open ${channel === 'whatsapp' ? 'WhatsApp' : 'Instagram'} draft`}
            </button>
            {channel !== 'email' && manualSendReady && draftResult.message.status === 'approved' && (
              <button
                type="button"
                onClick={handleConfirmManualSend}
                className="rounded-xl border border-emerald-300 px-4 py-2 text-sm font-medium text-emerald-800 hover:bg-emerald-50"
              >
                I sent it
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
