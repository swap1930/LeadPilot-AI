import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Download, Pencil, Trash2 } from 'lucide-react'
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
  const [profileSaved, setProfileSaved] = useState(Boolean(user?.settings?.profile_saved))
  const [profileEditing, setProfileEditing] = useState(!user?.settings?.profile_saved)
  const [emailSettings, setEmailSettings] = useState({
    host: '',
    port: 587,
    username: '',
    password: '',
    from_email: '',
    from_name: '',
    use_ssl: false,
    use_starttls: true,
  })
  const [emailConfigured, setEmailConfigured] = useState(false)
  const [systemDefaultAvailable, setSystemDefaultAvailable] = useState(false)
  const [savedEmailSettings, setSavedEmailSettings] = useState(null)
  const [emailEditing, setEmailEditing] = useState(true)
  const [emailLoading, setEmailLoading] = useState(true)
  const [emailSaving, setEmailSaving] = useState(false)
  const [statusMsg, setStatusMsg] = useState('')
  const [error, setError] = useState('')
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false)
  const [deletingAccount, setDeletingAccount] = useState(false)

  useEffect(() => {
    api.get('/api/settings/email')
      .then(({ data }) => {
        const saved = data.email_settings
        const values = { ...emailSettings, ...saved, password: '' }
        setEmailSettings(values)
        setSavedEmailSettings(values)
        setEmailConfigured(saved.configured)
        setSystemDefaultAvailable(saved.system_default_available)
        setEmailEditing(!saved.configured)
      })
      .catch((err) => setError(extractErrorMessage(err)))
      .finally(() => setEmailLoading(false))
  }, [])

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
      setProfileSaved(true)
      setProfileEditing(false)
      setStatusMsg('Profile & outreach defaults saved.')
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleSaveEmailSettings = async (e) => {
    e.preventDefault()
    setError('')
    setStatusMsg('')
    setEmailSaving(true)
    try {
      const { data } = await api.put('/api/settings/email', emailSettings)
      const saved = data.email_settings
      const values = { ...emailSettings, ...saved, password: '' }
      setEmailSettings(values)
      setSavedEmailSettings(values)
      setEmailConfigured(saved.configured)
      setSystemDefaultAvailable(saved.system_default_available)
      setEmailEditing(false)
      setStatusMsg('Your email sending settings were saved securely.')
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setEmailSaving(false)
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

      {profileSaved && !profileEditing ? (
        <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-900">Profile & Outreach Defaults</h2>
            <button type="button" onClick={() => setProfileEditing(true)} className="px-3 py-2 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5">
              <Pencil className="w-4 h-4" /> Edit profile
            </button>
          </div>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div><dt className="text-xs text-slate-500">Your name</dt><dd className="mt-1 text-slate-900">{name || '—'}</dd></div>
            <div><dt className="text-xs text-slate-500">Account email</dt><dd className="mt-1 text-slate-900">{user?.email || '—'}</dd></div>
            <div><dt className="text-xs text-slate-500">Agency / Company</dt><dd className="mt-1 text-slate-900">{companyName || '—'}</dd></div>
            <div><dt className="text-xs text-slate-500">WhatsApp number</dt><dd className="mt-1 text-slate-900">{whatsappNumber || '—'}</dd></div>
            <div><dt className="text-xs text-slate-500">Instagram username</dt><dd className="mt-1 text-slate-900">{instagramUsername ? `@${instagramUsername.replace(/^@/, '')}` : '—'}</dd></div>
            <div><dt className="text-xs text-slate-500">No-response window</dt><dd className="mt-1 text-slate-900">{waitDays} days</dd></div>
            <div><dt className="text-xs text-slate-500">AI draft provider</dt><dd className="mt-1 text-slate-900">{aiProvider === 'template' ? 'Evidence-Grounded Templates only' : 'Hugging Face Inference API'}</dd></div>
            <div className="sm:col-span-2"><dt className="text-xs text-slate-500">Default service offer</dt><dd className="mt-1 whitespace-pre-wrap text-slate-900">{serviceOffer || '—'}</dd></div>
          </dl>
        </section>
      ) : (
      <form onSubmit={handleSaveProfile} className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">Profile & Outreach Defaults</h2>
          {profileSaved && <button type="button" onClick={() => {
            setName(user?.name || '')
            setCompanyName(user?.settings?.company_name || '')
            setWhatsappNumber(user?.settings?.whatsapp_number || '')
            setInstagramUsername(user?.settings?.instagram_username || '')
            setServiceOffer(user?.settings?.service_offer || '')
            setWaitDays(user?.settings?.default_no_response_days || 5)
            setAiProvider(user?.settings?.ai_provider || 'huggingface')
            setProfileEditing(false)
          }} className="text-sm text-slate-600 hover:text-slate-900">Cancel</button>}
        </div>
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
          Save Profile
        </button>
      </form>
      )}

      {emailConfigured && !emailEditing ? (
        <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Email sending (SMTP)</h2>
              <p className="mt-1 text-xs text-emerald-700">Your personal SMTP settings are saved and will be used for your approved email sends.</p>
            </div>
            <button type="button" onClick={() => setEmailEditing(true)} className="px-3 py-2 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5">
              <Pencil className="w-4 h-4" /> Edit email settings
            </button>
          </div>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div><dt className="text-xs text-slate-500">SMTP server</dt><dd className="mt-1 text-slate-900">{emailSettings.host}:{emailSettings.port}</dd></div>
            <div><dt className="text-xs text-slate-500">SMTP username</dt><dd className="mt-1 text-slate-900">{emailSettings.username}</dd></div>
            <div><dt className="text-xs text-slate-500">Sender email</dt><dd className="mt-1 text-slate-900">{emailSettings.from_email}</dd></div>
            <div><dt className="text-xs text-slate-500">Sender name</dt><dd className="mt-1 text-slate-900">{emailSettings.from_name}</dd></div>
          </dl>
        </section>
      ) : (
        <form onSubmit={handleSaveEmailSettings} className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Email sending (SMTP)</h2>
              <p className="mt-1 text-xs text-slate-500">
                {systemDefaultAvailable
                  ? 'Until you save personal settings, approved email sends use the system email server.'
                  : 'Add your email provider’s SMTP details. Credentials are encrypted before storage and are never shown again.'}
              </p>
            </div>
            {emailConfigured && <button type="button" onClick={() => {
              setEmailSettings(savedEmailSettings)
              setEmailEditing(false)
            }} className="text-sm text-slate-600 hover:text-slate-900">Cancel</button>}
          </div>
          {emailLoading ? <p className="text-sm text-slate-500">Loading email settings…</p> : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">SMTP host</label>
                  <input required type="text" value={emailSettings.host} onChange={(e) => setEmailSettings({ ...emailSettings, host: e.target.value })} placeholder="smtp.example.com" className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">SMTP port</label>
                  <input required type="number" min={1} max={65535} value={emailSettings.port} onChange={(e) => setEmailSettings({ ...emailSettings, port: Number(e.target.value) })} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">SMTP username</label>
                  <input required type="text" autoComplete="username" value={emailSettings.username} onChange={(e) => setEmailSettings({ ...emailSettings, username: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">SMTP password</label>
                  <input required={!emailConfigured} type="password" autoComplete="new-password" value={emailSettings.password} onChange={(e) => setEmailSettings({ ...emailSettings, password: e.target.value })} placeholder={emailConfigured ? 'Leave blank to keep the current password' : 'Your email provider password or app password'} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Sender email</label>
                  <input required type="email" value={emailSettings.from_email} onChange={(e) => setEmailSettings({ ...emailSettings, from_email: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Sender name</label>
                  <input required type="text" value={emailSettings.from_name} onChange={(e) => setEmailSettings({ ...emailSettings, from_name: e.target.value })} placeholder={name || 'Your name or company'} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
                </div>
              </div>
              <div className="flex flex-wrap gap-5 text-sm text-slate-700">
                <label className="inline-flex items-center gap-2"><input type="checkbox" checked={emailSettings.use_ssl} onChange={(e) => setEmailSettings({ ...emailSettings, use_ssl: e.target.checked, use_starttls: e.target.checked ? false : emailSettings.use_starttls })} /> Use SSL</label>
                <label className="inline-flex items-center gap-2"><input type="checkbox" checked={emailSettings.use_starttls} onChange={(e) => setEmailSettings({ ...emailSettings, use_starttls: e.target.checked, use_ssl: e.target.checked ? false : emailSettings.use_ssl })} /> Use STARTTLS</label>
              </div>
              <p className="text-xs text-slate-500">WhatsApp opens a Click to Chat link and Instagram opens the prospect profile with the prepared text copied; send those manually. Incoming replies are not synced automatically, so add them in Inbox.</p>
              <button type="submit" disabled={emailSaving} className="px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-60">
                {emailSaving ? 'Saving…' : 'Save email settings'}
              </button>
            </>
          )}
        </form>
      )}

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
