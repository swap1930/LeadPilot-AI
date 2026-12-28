import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Download, Trash2 } from 'lucide-react'
import { api, extractErrorMessage } from '../api/client'
import { useAuth } from '../context/AuthContext'
import ConfirmDialog from '../components/ConfirmDialog'

export default function SettingsPage() {
  const { user, setUser, logout } = useAuth()
  const navigate = useNavigate()

  const [name, setName] = useState(user?.name || '')
  const [companyName, setCompanyName] = useState(user?.settings?.company_name || '')
  const [whatsappNumber, setWhatsappNumber] = useState(user?.settings?.whatsapp_number || '')
  const [instagramUsername, setInstagramUsername] = useState(user?.settings?.instagram_username || '')
  const [serviceOffer, setServiceOffer] = useState(user?.settings?.service_offer || '')
  const [waitDays, setWaitDays] = useState(user?.settings?.default_no_response_days || 5)
  const [aiProvider, setAiProvider] = useState(user?.settings?.ai_provider || 'huggingface')
  const [statusMsg, setStatusMsg] = useState('')
  const [error, setError] = useState('')
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false)
  const [deletingAccount, setDeletingAccount] = useState(false)

  const handleSaveProfile = async (e) => {
    e.preventDefault()
    setError('')
    setStatusMsg('')
    try {
      const { data } = await api.patch('/api/settings/profile', {
        name,
        company_name: companyName,
        whatsapp_number: whatsappNumber,
        instagram_username: instagramUsername,
        service_offer: serviceOffer,
        default_no_response_days: Number(waitDays),
        ai_provider: aiProvider,
      })
      setUser(data.user)
      setStatusMsg('Profile & outreach defaults saved.')
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleExport = async () => {
    try {
      const { data } = await api.get('/api/settings/export')
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'leadpilot-ai-export.json'
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleDeleteAccount = async () => {
    setConfirmDeleteAccount(true)
  }

  const handleConfirmDeleteAccount = async () => {
    if (deletingAccount) return
    setDeletingAccount(true)
    setError('')
    try {
      await api.delete('/api/settings/account')
      await logout()
      navigate('/signup')
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setDeletingAccount(false)
    }
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <ConfirmDialog
        open={confirmDeleteAccount}
        title="Permanently delete your account?"
        message="This deletes your account and all saved prospects, campaigns, and messages. This action cannot be undone."
        confirmLabel="Delete account"
        pending={deletingAccount}
        onConfirm={handleConfirmDeleteAccount}
        onCancel={() => setConfirmDeleteAccount(false)}
      />
      <div>
        <h1 className="text-xl font-bold text-slate-900">Settings & Integrations</h1>
        <p className="text-sm text-slate-600">Configure your profile, manual outreach defaults, and privacy controls.</p>
      </div>

      {error && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">{error}</div>}
      {statusMsg && <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">{statusMsg}</div>}

      {/* Profile & AI settings */}
      <form onSubmit={handleSaveProfile} className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-900">Profile & Outreach Defaults</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Your name</label>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Agency / Company name</label>
            <input type="text" value={companyName} onChange={(e) => setCompanyName(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Your WhatsApp mobile number</label>
            <input
              type="tel"
              value={whatsappNumber}
              onChange={(e) => setWhatsappNumber(e.target.value)}
              placeholder="Include country code, e.g. +14155550123"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
            />
            <p className="mt-1 text-[11px] text-slate-500">Saved to your profile; chats open to each prospect’s WhatsApp number.</p>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Your Instagram username</label>
            <input
              type="text"
              value={instagramUsername}
              onChange={(e) => setInstagramUsername(e.target.value)}
              placeholder="@yourusername"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
            />
            <p className="mt-1 text-[11px] text-slate-500">Saved to your profile; outreach opens the prospect’s Instagram profile.</p>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">No-response waiting window (days)</label>
            <input type="number" min={1} max={30} value={waitDays} onChange={(e) => setWaitDays(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">AI Draft Provider</label>
            <select value={aiProvider} onChange={(e) => setAiProvider(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white">
              <option value="huggingface">Hugging Face Inference API (with grounded fallback)</option>
              <option value="template">Evidence-Grounded Templates only</option>
            </select>
          </div>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Default service offer</label>
          <textarea rows={2} value={serviceOffer} onChange={(e) => setServiceOffer(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" placeholder="Describe what you offer to businesses..." />
        </div>
        <button type="submit" className="px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700">
          Save Settings
        </button>
      </form>

      <div className="rounded-2xl border border-blue-200 bg-blue-50 p-5 space-y-2">
        <h2 className="text-base font-semibold text-blue-950">Channel sending</h2>
        <p className="text-sm text-blue-900">
          Email sends through the SMTP server configured in backend/.env after approval. WhatsApp opens a Click to Chat link, and Instagram opens the prospect profile with the prepared text copied; send those messages manually in the selected app. Incoming replies are not synced automatically, so add them manually in Inbox.
        </p>
      </div>

      {/* Privacy & Data Controls */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Privacy & Account Data</h2>
          <p className="text-xs text-slate-500">Export your account records or permanently delete your account.</p>
        </div>
        <div className="flex items-center gap-3">
          <button onClick={handleExport} className="px-3 py-2 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5">
            <Download className="w-4 h-4" /> Export JSON
          </button>
          <button onClick={handleDeleteAccount} className="px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 text-sm font-medium hover:bg-rose-100 inline-flex items-center gap-1.5">
            <Trash2 className="w-4 h-4" /> Delete Account
          </button>
        </div>
      </div>
    </div>
  )
}
