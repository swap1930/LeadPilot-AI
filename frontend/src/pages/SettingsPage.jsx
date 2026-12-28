import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Download, Trash2, CheckCircle2, PlugZap } from 'lucide-react'
import { api, extractErrorMessage } from '../api/client'
import { useAuth } from '../context/AuthContext'
import ConfirmDialog from '../components/ConfirmDialog'

export default function SettingsPage() {
  const { user, setUser, logout } = useAuth()
  const navigate = useNavigate()

  const [name, setName] = useState(user?.name || '')
  const [companyName, setCompanyName] = useState(user?.settings?.company_name || '')
  const [serviceOffer, setServiceOffer] = useState(user?.settings?.service_offer || '')
  const [waitDays, setWaitDays] = useState(user?.settings?.default_no_response_days || 5)
  const [aiProvider, setAiProvider] = useState(user?.settings?.ai_provider || 'huggingface')

  const [integrations, setIntegrations] = useState([])
  const [smtpEmail, setSmtpEmail] = useState('')
  const [smtpHost, setSmtpHost] = useState('smtp.gmail.com')
  const [smtpPort, setSmtpPort] = useState(587)
  const [smtpPassword, setSmtpPassword] = useState('')
  const [statusMsg, setStatusMsg] = useState('')
  const [error, setError] = useState('')
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false)
  const [deletingAccount, setDeletingAccount] = useState(false)

  const loadIntegrations = async () => {
    try {
      const { data } = await api.get('/api/integrations')
      setIntegrations(data.integrations || [])
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  useEffect(() => {
    loadIntegrations()
  }, [])

  const handleSaveProfile = async (e) => {
    e.preventDefault()
    setError('')
    setStatusMsg('')
    try {
      const { data } = await api.patch('/api/settings/profile', {
        name,
        company_name: companyName,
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

  const handleConnectSmtp = async (e) => {
    e.preventDefault()
    setError('')
    setStatusMsg('')
    try {
      await api.post('/api/integrations/email/connect', {
        provider: 'smtp_custom',
        account_email: smtpEmail,
        smtp_host: smtpHost,
        smtp_port: Number(smtpPort),
        app_password: smtpPassword,
      })
      setSmtpPassword('')
      setStatusMsg('Email account connected securely.')
      await loadIntegrations()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleStartGmailOAuth = async () => {
    setError('')
    try {
      const { data } = await api.get('/api/integrations/email/oauth-url')
      window.location.href = data.auth_url
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleDisconnect = async (channel) => {
    try {
      await api.post(`/api/integrations/${channel}/disconnect`)
      await loadIntegrations()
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
        <p className="text-sm text-slate-600">Configure your profile, AI provider, authorized messaging channels, and privacy controls.</p>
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

      {/* Channel Integrations */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-900">Channel Integrations</h2>
        <div className="space-y-3">
          {integrations.map((intg) => (
            <div key={intg.channel} className="p-4 rounded-xl border border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="font-semibold text-sm text-slate-900 flex items-center gap-2">
                  {intg.display_name}
                  {intg.connection_status === 'connected' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-emerald-50 text-emerald-700 border border-emerald-200">
                      <CheckCircle2 className="w-3 h-3" /> Connected ({intg.provider_account_id})
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full text-xs bg-slate-100 text-slate-600">
                      {intg.connection_status.replaceAll('_', ' ')}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 mt-1">{intg.notes}</p>
              </div>
              {intg.channel === 'email' && (
                <div className="flex items-center gap-2">
                  {intg.connection_status === 'connected' ? (
                    <button onClick={() => handleDisconnect('email')} className="px-3 py-1.5 rounded-lg border border-rose-200 text-rose-700 text-xs font-medium">
                      Disconnect
                    </button>
                  ) : (
                    <button onClick={handleStartGmailOAuth} className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium inline-flex items-center gap-1">
                      <PlugZap className="w-3.5 h-3.5" /> Connect Gmail OAuth
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* SMTP fallback form for Email */}
        <form onSubmit={handleConnectSmtp} className="pt-4 border-t border-slate-100 space-y-3">
          <div className="text-xs font-semibold text-slate-700">Or connect Email via SMTP / App Password</div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <input type="email" required value={smtpEmail} onChange={(e) => setSmtpEmail(e.target.value)} placeholder="Sender email" className="px-3 py-2 rounded-lg border border-slate-300 text-xs" />
            <input type="text" required value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} placeholder="SMTP host" className="px-3 py-2 rounded-lg border border-slate-300 text-xs" />
            <input type="number" required value={smtpPort} onChange={(e) => setSmtpPort(e.target.value)} placeholder="Port" className="px-3 py-2 rounded-lg border border-slate-300 text-xs" />
            <input type="password" required value={smtpPassword} onChange={(e) => setSmtpPassword(e.target.value)} placeholder="App password" className="px-3 py-2 rounded-lg border border-slate-300 text-xs" />
          </div>
          <button type="submit" className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium">
            Save SMTP Connection
          </button>
        </form>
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
