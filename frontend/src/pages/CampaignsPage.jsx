import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Plus, Trash2 } from 'lucide-react'
import { api, extractErrorMessage } from '../api/client'
import { MessageStatusBadge } from '../components/StatusBadge'
import ConfirmDialog from '../components/ConfirmDialog'

export default function CampaignsPage() {
  const [campaigns, setCampaigns] = useState([])
  const [selectedCampaign, setSelectedCampaign] = useState(null)
  const [prospects, setProspects] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [newName, setNewName] = useState('')
  const [newChannel, setNewChannel] = useState('email')
  const [newOffer, setNewOffer] = useState('')
  const [selectedProspectIds, setSelectedProspectIds] = useState([])
  const [addProspectId, setAddProspectId] = useState('')
  const [confirmAction, setConfirmAction] = useState(null)
  const [confirming, setConfirming] = useState(false)

  const loadCampaigns = async () => {
    const { data } = await api.get('/api/campaigns')
    setCampaigns(data.campaigns || [])
    return data.campaigns || []
  }

  const loadCampaignDetail = async (campaignId) => {
    const { data } = await api.get(`/api/campaigns/${campaignId}`)
    setSelectedCampaign(data)
    return data
  }

  const loadPage = async () => {
    setLoading(true)
    setError('')
    try {
      const [campaignRes, prospectRes] = await Promise.all([
        api.get('/api/campaigns'),
        api.get('/api/prospects'),
      ])
      const campaignList = campaignRes.data.campaigns || []
      setCampaigns(campaignList)
      setProspects(prospectRes.data.prospects || [])
      if (campaignList.length > 0) {
        await loadCampaignDetail(campaignList[0].id)
      }
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadPage()
  }, [])

  const handleCreateCampaign = async (event) => {
    event.preventDefault()
    setError('')
    setInfo('')
    try {
      const { data } = await api.post('/api/campaigns', {
        name: newName,
        channel: newChannel,
        offer_summary: newOffer,
        prospect_ids: selectedProspectIds,
      })
      setNewName('')
      setNewOffer('')
      setSelectedProspectIds([])
      await loadCampaigns()
      await loadCampaignDetail(data.campaign.id)
      setInfo('Campaign created.')
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleAddBusiness = async () => {
    if (!selectedCampaign || !addProspectId) return
    setError('')
    setInfo('')
    try {
      await api.post(`/api/campaigns/${selectedCampaign.campaign.id}/prospects`, {
        prospect_ids: [addProspectId],
      })
      await Promise.all([loadCampaigns(), loadCampaignDetail(selectedCampaign.campaign.id)])
      setAddProspectId('')
      setInfo('Business added to campaign.')
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleRemoveBusiness = async (member) => {
    const businessName = member.business?.name || 'this business'
    setConfirmAction({
      type: 'remove-business',
      member,
      title: 'Remove business from campaign?',
      message: `Remove ${businessName} from this campaign? Its messages will remain in Inbox.`,
      confirmLabel: 'Remove business',
    })
  }

  const handleDeleteCampaign = async () => {
    if (!selectedCampaign) return
    setConfirmAction({
      type: 'delete-campaign',
      campaignId: selectedCampaign.campaign.id,
      campaignName: selectedCampaign.campaign.name,
      title: 'Delete campaign?',
      message: `Delete "${selectedCampaign.campaign.name}"? Businesses will remain saved, and its messages will remain in Inbox.`,
      confirmLabel: 'Delete campaign',
    })
  }

  const handleConfirmAction = async () => {
    if (!confirmAction || confirming) return
    setError('')
    setInfo('')
    setConfirming(true)
    try {
      if (confirmAction.type === 'remove-business') {
        const campaignId = selectedCampaign.campaign.id
        const memberId = confirmAction.member.id
        const businessName = confirmAction.member.business?.name || 'Business'
        await api.delete(`/api/campaigns/${campaignId}/prospects/${memberId}`)
        await Promise.all([loadCampaigns(), loadCampaignDetail(campaignId)])
        setInfo(`${businessName} removed from campaign.`)
      } else {
        await api.delete(`/api/campaigns/${confirmAction.campaignId}`)
        const remainingCampaigns = await loadCampaigns()
        if (remainingCampaigns.length > 0) {
          await loadCampaignDetail(remainingCampaigns[0].id)
        } else {
          setSelectedCampaign(null)
        }
        setInfo(`Campaign "${confirmAction.campaignName}" deleted.`)
      }
      setConfirmAction(null)
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setConfirming(false)
    }
  }

  return (
    <div className="space-y-6">
      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={confirmAction?.title}
        message={confirmAction?.message}
        confirmLabel={confirmAction?.confirmLabel}
        pending={confirming}
        onConfirm={handleConfirmAction}
        onCancel={() => setConfirmAction(null)}
      />
      <header>
        <h1 className="text-xl font-bold text-slate-900">Campaigns</h1>
        <p className="text-sm text-slate-600">
          Organize businesses, your offer, communication channel, and outreach progress in one place.
        </p>
      </header>

      {error && <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</div>}
      {info && <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{info}</div>}

      <form onSubmit={handleCreateCampaign} className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
          <Plus className="h-4 w-4 text-blue-600" /> Create campaign
        </h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <input
            required
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            placeholder="Campaign name"
            className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
          <select
            value={newChannel}
            onChange={(event) => setNewChannel(event.target.value)}
            className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="email">Email</option>
            <option value="whatsapp">WhatsApp</option>
            <option value="instagram">Instagram</option>
          </select>
          <input
            value={newOffer}
            onChange={(event) => setNewOffer(event.target.value)}
            placeholder="Service offer (optional)"
            className="rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        {prospects.length > 0 && (
          <fieldset className="space-y-2">
            <legend className="text-xs font-medium text-slate-700">Add saved businesses</legend>
            <div className="flex max-h-32 flex-wrap gap-x-4 gap-y-2 overflow-y-auto rounded-xl border border-slate-200 p-3">
              {prospects.map((prospect) => (
                <label key={prospect.id} className="flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={selectedProspectIds.includes(prospect.id)}
                    onChange={(event) => {
                      setSelectedProspectIds((current) => event.target.checked
                        ? [...current, prospect.id]
                        : current.filter((id) => id !== prospect.id))}
                    }
                  />
                  {prospect.business?.name || 'Unknown business'}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <button type="submit" className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">
          Create campaign
        </button>
      </form>

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Your campaigns</h2>
        {loading ? (
          <p className="text-sm text-slate-500">Loading campaigns...</p>
        ) : campaigns.length === 0 ? (
          <p className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-500">No campaigns yet. Create one above.</p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {campaigns.map((campaign) => (
              <button
                type="button"
                key={campaign.id}
                onClick={async () => {
                  setError('')
                  try {
                    await loadCampaignDetail(campaign.id)
                  } catch (err) {
                    setError(extractErrorMessage(err))
                  }
                }}
                className={`w-full rounded-xl border p-4 text-left transition-colors ${
                  selectedCampaign?.campaign.id === campaign.id
                    ? 'border-blue-300 bg-blue-50'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="font-medium text-sm text-slate-900">{campaign.name}</div>
                <div className="mt-1 text-xs capitalize text-slate-500">
                  {campaign.channel} · {campaign.prospect_count} businesses
                </div>
                <div className="mt-2 text-xs text-slate-600">
                  {campaign.sent_count} sent · {campaign.reply_count} replies · {campaign.awaiting_approval_count} to approve
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {selectedCampaign && (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">{selectedCampaign.campaign.name}</h2>
              <p className="mt-1 text-xs capitalize text-slate-500">
                {selectedCampaign.campaign.channel} · {selectedCampaign.campaign.offer_summary || 'No service offer set'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleDeleteCampaign}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50"
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete campaign
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {[
              ['Businesses', selectedCampaign.prospects.length],
              ['Eligible', selectedCampaign.prospects.filter((member) => member.eligible).length],
              ['Sent', selectedCampaign.messages.filter((message) => message.direction === 'outbound' && ['sent', 'delivered'].includes(message.status)).length],
              ['Replies', selectedCampaign.messages.filter((message) => message.direction === 'inbound').length],
              ['Awaiting approval', selectedCampaign.messages.filter((message) => message.direction === 'outbound' && ['draft', 'awaiting_approval'].includes(message.status)).length],
            ].map(([label, count]) => (
              <div key={label} className="rounded-xl bg-slate-50 p-3">
                <div className="text-lg font-semibold text-slate-900">{count}</div>
                <div className="text-xs text-slate-500">{label}</div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <select
              value={addProspectId}
              onChange={(event) => setAddProspectId(event.target.value)}
              className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">Add a saved business...</option>
              {prospects
                .filter((prospect) => !selectedCampaign.prospects.some((member) => member.id === prospect.id))
                .map((prospect) => <option key={prospect.id} value={prospect.id}>{prospect.business?.name || 'Unknown business'}</option>)}
            </select>
            <button
              type="button"
              onClick={handleAddBusiness}
              disabled={!addProspectId}
              className="rounded-xl bg-slate-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-40"
            >
              Add business
            </button>
          </div>

          {selectedCampaign.prospects.length === 0 ? (
            <p className="text-sm text-slate-500">No businesses are in this campaign. Add a saved business above.</p>
          ) : (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-slate-800">Businesses in this campaign</h3>
              {selectedCampaign.prospects.map((member) => {
                const latestMessage = selectedCampaign.messages.find((message) => message.prospect_id === member.id)
                return (
                  <div key={member.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-100 p-3">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-800">{member.business?.name || 'Unknown business'}</div>
                      <div className="text-xs text-slate-500">
                        {member.eligible
                          ? `Eligible · ${member.target_contact || 'contact available'}`
                          : member.eligibility_reasons?.join(' ') || 'Not eligible for this channel'}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {latestMessage && <MessageStatusBadge status={latestMessage.status} />}
                      <Link
                        to={`/composer?campaignId=${selectedCampaign.campaign.id}&composeProspect=${member.id}`}
                        className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                      >
                        Compose
                      </Link>
                      <button
                        type="button"
                        onClick={() => handleRemoveBusiness(member)}
                        aria-label={`Remove ${member.business?.name || 'business'} from campaign`}
                        title="Remove from campaign"
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}
    </div>
  )
}
