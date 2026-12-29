import { lazy, Suspense, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Search,
  MapPin,
  LocateFixed,
  Globe,
  Phone,
  Mail,
  Bookmark,
  Trash2,
  RefreshCw,
  Copy,
  Check,
  Map as MapIcon,
  ExternalLink,
  Loader2,
  AlertCircle,
  Send,
} from 'lucide-react'
import { api, extractErrorMessage } from '../api/client'
import { WebsiteStatusBadge } from '../components/StatusBadge'
import ConfirmDialog from '../components/ConfirmDialog'

const QUICK_CATEGORIES = ['Restaurants', 'Hotels', 'Hospitals', 'Clinics', 'Gyms', 'Schools', 'Salons', 'Real Estate']
const BusinessMap = lazy(() => import('../components/BusinessMap'))

export default function SearchPage() {
  const [businessType, setBusinessType] = useState('Restaurants')
  const [location, setLocation] = useState('Pune')
  const [coords, setCoords] = useState(null)
  const [geoPromptInfo, setGeoPromptInfo] = useState('')

  const [websiteFilter, setWebsiteFilter] = useState('all')
  const [hasEmail, setHasEmail] = useState(false)
  const [hasPhone, setHasPhone] = useState(false)
  const [enrichContacts, setEnrichContacts] = useState(false)

  const [results, setResults] = useState([])
  const [searchMeta, setSearchMeta] = useState(null)
  const [showMap, setShowMap] = useState(true)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [mapReadyForSearchId, setMapReadyForSearchId] = useState(null)
  const [refreshingId, setRefreshingId] = useState(null)
  const [error, setError] = useState('')
  const [copiedId, setCopiedId] = useState('')
  const [recentSearches, setRecentSearches] = useState([])
  const [campaigns, setCampaigns] = useState([])
  const [campaignPickerBusiness, setCampaignPickerBusiness] = useState(null)
  const [addingToCampaign, setAddingToCampaign] = useState(false)
  const [toast, setToast] = useState('')
  const [searchToDelete, setSearchToDelete] = useState(null)
  const [deletingSearch, setDeletingSearch] = useState(false)

  const loadSidebarData = async () => {
    try {
      const [sRes, cRes] = await Promise.all([api.get('/api/searches'), api.get('/api/campaigns')])
      setRecentSearches(sRes.data.searches || [])
      const camps = cRes.data.campaigns || []
      setCampaigns(camps)
    } catch {
      // Non-blocking
    }
  }

  useEffect(() => {
    loadSidebarData()
  }, [])

  useEffect(() => {
    const searchId = searchMeta?.search_id
    if (!searchId) return

    let timeoutId
    const frameId = requestAnimationFrame(() => {
      timeoutId = window.setTimeout(() => setMapReadyForSearchId(searchId), 0)
    })

    return () => {
      cancelAnimationFrame(frameId)
      if (timeoutId !== undefined) window.clearTimeout(timeoutId)
    }
  }, [searchMeta?.search_id])

  const showToast = (msg) => {
    setToast(msg)
    setTimeout(() => setToast(''), 3000)
  }

  const runSearch = async (targetPage = 1, overrideCoords = coords, saveSearch = false) => {
    setError('')
    setSearchMeta(null)
    setResults([])
    setMapReadyForSearchId(null)
    setLoading(true)
    try {
      const payload = {
        business_type: businessType.trim(),
        location: overrideCoords ? '' : location.trim(),
        latitude: overrideCoords ? overrideCoords.lat : null,
        longitude: overrideCoords ? overrideCoords.lon : null,
        radius_meters: 5000,
        page: targetPage,
        page_size: 12,
        save_search: saveSearch,
        filters: {
          website_filter: websiteFilter,
          has_email: hasEmail,
          has_phone: hasPhone,
          enrich_contacts: enrichContacts,
        },
      }
      {
        const token = localStorage.getItem('leadpilot_token')
        const apiBaseURL = (api.defaults.baseURL || '').replace(/\/+$/, '')
        const response = await fetch(`${apiBaseURL}/api/search/businesses/stream`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(payload),
        })

        if (!response.ok) {
          const errorData = await response.json()
          const detail = errorData?.detail
          throw new Error(
            typeof detail === 'string'
              ? detail
              : Array.isArray(detail)
              ? detail.map((item) => item.msg).join(', ')
              : `Search failed (${response.status}).`
          )
        }
        if (!response.body) throw new Error('Streaming search is not supported by this browser.')

        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let completed = false

        const handleEvent = (event) => {
          if (event.type === 'meta') {
            setSearchMeta({ ...event, total: null, search_id: null })
          } else if (event.type === 'result') {
            setResults((current) => [...current, event.business])
          } else if (event.type === 'update') {
            setResults((current) =>
              current.map((business) =>
                business.id === event.business.id ? event.business : business
              )
            )
          } else if (event.type === 'complete') {
            completed = true
            setMapReadyForSearchId(event.search_id)
            setSearchMeta(event)
            setPage(targetPage)
            loadSidebarData()
          } else if (event.type === 'error') {
            throw new Error(event.message || 'Search failed. Please try again.')
          }
        }

        try {
          while (true) {
            const { value, done } = await reader.read()
            buffer += decoder.decode(value || new Uint8Array(), { stream: !done })
            const lines = buffer.split('\n')
            buffer = lines.pop() || ''
            for (const line of lines) {
              if (line.trim()) handleEvent(JSON.parse(line))
            }
            if (done) break
          }
          if (buffer.trim()) handleEvent(JSON.parse(buffer))
        } finally {
          reader.releaseLock()
        }
        if (!completed) throw new Error('Search ended before all results were received.')
      }
      setPage(targetPage)
    } catch (err) {
      setError(err instanceof Error
        ? err.message
        : extractErrorMessage(err, 'Search failed. Please verify the location and try again.'))
    } finally {
      setLoading(false)
    }
  }

  const handleSubmit = (e) => {
    e.preventDefault()
    runSearch(1, coords, false)
  }

  const handleUseMyLocation = () => {
    setError('')
    setGeoPromptInfo('Requesting browser location only to center your nearby business search. You can also type a city manually.')
    if (!navigator.geolocation) {
      setError('Geolocation is not supported by your browser. Please enter a city or area manually.')
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const nextCoords = { lat: pos.coords.latitude, lon: pos.coords.longitude }
        setCoords(nextCoords)
        setLocation(`Nearby (${nextCoords.lat.toFixed(3)}, ${nextCoords.lon.toFixed(3)})`)
        setGeoPromptInfo('')
        runSearch(1, nextCoords, false)
      },
      () => {
        setGeoPromptInfo('')
        setError('Location permission denied. Please type a city or area in the Location field.')
      }
    )
  }

  const handleSaveProspect = async (biz) => {
    try {
      const { data } = await api.post('/api/prospects', { business_id: biz.id })
      setResults((prev) =>
        prev.map((r) =>
          r.id === biz.id
            ? { ...r, is_saved_prospect: true, prospect_id: data.prospect.id, prospect_status: data.prospect.status }
            : r
        )
      )
      showToast(data.already_saved ? `${biz.name} is already in Prospects` : `Saved ${biz.name} to Prospects`)
      return data.prospect.id
    } catch (err) {
      setError(extractErrorMessage(err))
      return null
    }
  }

  const handleAddToCampaign = async (campaign) => {
    const biz = campaignPickerBusiness
    if (!biz || addingToCampaign) return
    setAddingToCampaign(true)
    try {
      let pid = biz.prospect_id
      if (!pid) {
        pid = await handleSaveProspect(biz)
      }
      if (!pid) return
      await api.post(`/api/campaigns/${campaign.id}/prospects`, { prospect_ids: [pid] })
      setCampaignPickerBusiness(null)
      showToast(`Added ${biz.name} to ${campaign.name}`)
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setAddingToCampaign(false)
    }
  }

  const handleRefreshBusiness = async (bizId) => {
    setRefreshingId(bizId)
    try {
      const { data } = await api.post(`/api/businesses/${bizId}/refresh`)
      setResults((prev) => prev.map((r) => (r.id === bizId ? data.business : r)))
      showToast('Updated public contact details')
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setRefreshingId(null)
    }
  }

  const handleCopyContact = (biz) => {
    const text = [biz.name, biz.phone, biz.email, biz.website_url, biz.address].filter(Boolean).join(' | ')
    navigator.clipboard.writeText(text)
    setCopiedId(biz.id)
    setTimeout(() => setCopiedId(''), 1800)
  }

  const handleToggleSaveCurrentSearch = async () => {
    if (!searchMeta?.search_id) return
    try {
      const { data } = await api.post(`/api/searches/${searchMeta.search_id}/save`)
      showToast(data.is_saved ? 'Search saved to your history' : 'Removed from saved searches')
      loadSidebarData()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const handleLoadPastSearch = async (searchItem) => {
    setBusinessType(searchItem.business_type)
    setLocation(searchItem.location || '')
    setCoords(null)
    setLoading(true)
    try {
      const { data } = await api.get(`/api/searches/${searchItem.id}`)
      setResults(data.results || [])
      setSearchMeta(data)
      setPage(1)
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  const handleDeleteSearch = async () => {
    if (!searchToDelete || deletingSearch) return
    setError('')
    setDeletingSearch(true)
    try {
      await api.delete(`/api/searches/${searchToDelete.id}`)
      setRecentSearches((current) => current.filter((item) => item.id !== searchToDelete.id))
      if (searchMeta?.search_id === searchToDelete.id) {
        setSearchMeta((current) => ({ ...current, search_id: null, is_saved: false }))
      }
      showToast('Search history deleted')
      setSearchToDelete(null)
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setDeletingSearch(false)
    }
  }

  const totalPages = searchMeta ? Math.max(1, Math.ceil((searchMeta.total || 0) / (searchMeta.page_size || 12))) : 1
  const hasSearchLayout = Boolean(searchMeta || loading)

  return (
    <div className="space-y-6">
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white px-4 py-2.5 rounded-xl shadow-lg text-sm">
          {toast}
        </div>
      )}
      <ConfirmDialog
        open={Boolean(searchToDelete)}
        title="Delete search history?"
        message={searchToDelete
          ? `Delete "${searchToDelete.business_type} · ${searchToDelete.location}" from your search history?`
          : ''}
        confirmLabel="Delete search"
        pending={deletingSearch}
        onConfirm={handleDeleteSearch}
        onCancel={() => setSearchToDelete(null)}
      />

      {campaignPickerBusiness && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !addingToCampaign) setCampaignPickerBusiness(null)
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="campaign-picker-title"
            className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="campaign-picker-title" className="text-base font-semibold text-slate-900">Choose a campaign</h2>
                <p className="mt-1 text-sm text-slate-500">Add {campaignPickerBusiness.name} to the campaign you select.</p>
              </div>
              <button
                type="button"
                onClick={() => setCampaignPickerBusiness(null)}
                disabled={addingToCampaign}
                aria-label="Close campaign picker"
                className="rounded-lg px-2 py-1 text-slate-500 hover:bg-slate-100 disabled:opacity-40"
              >
                ×
              </button>
            </div>
            <div className="mt-4 max-h-72 space-y-2 overflow-y-auto">
              {campaigns.length === 0 ? (
                <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-600">
                  You don’t have any campaigns yet. Create one from the Campaigns page first.
                </p>
              ) : (
                campaigns.map((campaign) => (
                  <button
                    type="button"
                    key={campaign.id}
                    onClick={() => handleAddToCampaign(campaign)}
                    disabled={addingToCampaign}
                    className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 text-left hover:border-blue-300 hover:bg-blue-50 disabled:opacity-50"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-slate-900">{campaign.name}</span>
                      <span className="mt-0.5 block text-xs capitalize text-slate-500">
                        {campaign.channel} · {campaign.prospect_count} businesses
                      </span>
                    </span>
                    {addingToCampaign ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-600" /> : null}
                  </button>
                ))
              )}
            </div>
            {campaigns.length === 0 && (
              <Link
                to="/campaigns"
                onClick={() => setCampaignPickerBusiness(null)}
                className="mt-3 inline-flex rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
              >
                Go to campaigns
              </Link>
            )}
          </section>
        </div>
      )}

      {/* Primary Search Hero */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Find Potential Business Customers</h1>
            <p className="text-sm text-slate-600">
              Search public business listings by category and location, verify available contact channels, and save qualified prospects.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowMap((visible) => !visible)}
            aria-pressed={showMap}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium ${
              showMap ? 'border-blue-200 bg-blue-50 text-blue-700' : 'border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <MapIcon className="h-4 w-4" />
            {showMap ? 'Hide map' : 'Show map'}
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-5">
              <label className="block text-xs font-medium text-slate-600 mb-1">Business category or keyword</label>
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="text"
                  required
                  value={businessType}
                  onChange={(e) => setBusinessType(e.target.value)}
                  placeholder="e.g. Restaurants, Clinics, Gyms"
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                />
              </div>
            </div>

            <div className="md:col-span-5">
              <label className="block text-xs font-medium text-slate-600 mb-1">City, area, or nearby coordinates</label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <MapPin className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    value={location}
                    onChange={(e) => {
                      setLocation(e.target.value)
                      setCoords(null)
                    }}
                    placeholder="e.g. Pune, Mumbai, Kolhapur"
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleUseMyLocation}
                  title="Use my current location"
                  className="px-3 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm flex items-center gap-1.5"
                >
                  <LocateFixed className="w-4 h-4" />
                  <span className="hidden sm:inline">Near me</span>
                </button>
              </div>
            </div>

            <div className="md:col-span-2 flex items-end">
              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-medium text-sm flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                Search
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-500">Popular:</span>
            {QUICK_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setBusinessType(cat)}
                className={`px-2.5 py-1 rounded-full text-xs border transition-colors ${
                  businessType.toLowerCase() === cat.toLowerCase()
                    ? 'bg-blue-50 border-blue-200 text-blue-700 font-medium'
                    : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          {/* Compact Filters */}
          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-4 text-sm">
            <div className="flex items-center gap-2">
              <label className="text-xs font-medium text-slate-600">Website:</label>
              <select
                value={websiteFilter}
                onChange={(e) => setWebsiteFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs bg-white"
              >
                <option value="all">All results</option>
                <option value="has_website">Website found</option>
                <option value="no_website_verified">No website found (verified check)</option>
              </select>
            </div>

            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
              <input type="checkbox" checked={hasEmail} onChange={(e) => setHasEmail(e.target.checked)} className="rounded" />
              Has public email
            </label>

            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
              <input type="checkbox" checked={hasPhone} onChange={(e) => setHasPhone(e.target.checked)} className="rounded" />
              Has public phone
            </label>

            <label
              className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer"
              title="Runs public web search and website parsing on top results during search"
            >
              <input
                type="checkbox"
                checked={enrichContacts}
                onChange={(e) => setEnrichContacts(e.target.checked)}
                className="rounded"
              />
              Auto-check top websites & contacts
            </label>
          </div>
        </form>

        {geoPromptInfo && (
          <div className="mt-3 p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-800">{geoPromptInfo}</div>
        )}
        {error && (
          <div className="mt-3 p-3 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-700 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {error}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Main Results Column */}
        <div className={`${
          hasSearchLayout ? 'lg:col-span-9' : 'lg:col-span-6'
        } space-y-4`}>
          {!hasSearchLayout ? (
            showMap ? <section className="flex h-[min(70vh,600px)] min-h-[460px] flex-col rounded-2xl border border-slate-200 bg-white p-4">
              <h2 className="mb-3 text-sm font-semibold text-slate-900">Business map</h2>
              <Suspense fallback={<div className="min-h-0 flex-1 rounded-xl bg-slate-50 animate-pulse" />}>
                <BusinessMap center={null} businesses={[]} fill />
              </Suspense>
            </section> : null
          ) : (
          <>
          {showMap && searchMeta && (
            <section className="rounded-2xl border border-slate-200 bg-white p-3 space-y-2">
              <h2 className="text-sm font-semibold text-slate-900">Business map</h2>
              {mapReadyForSearchId === searchMeta.search_id ? (
                <Suspense
                  fallback={<div className="h-[340px] rounded-xl border border-slate-200 bg-slate-50 animate-pulse" />}
                >
                  <BusinessMap center={searchMeta.center} businesses={results} height="340px" />
                </Suspense>
              ) : (
                <div className="h-[340px] rounded-xl border border-slate-200 bg-slate-50 animate-pulse" />
              )}
            </section>
          )}
          {searchMeta && (
            <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl px-4 py-3">
              <div className="text-sm text-slate-700">
                <span className="font-semibold text-slate-900">
                  {searchMeta.total == null ? `${results.length} loaded` : searchMeta.total}
                </span>{' '}
                {searchMeta.total == null ? '· Searching' : 'results'} for{' '}
                <span className="font-medium">{searchMeta.business_type}</span> in{' '}
                <span className="font-medium">{searchMeta.resolved_location}</span>
                <span className="ml-2 text-xs text-slate-500">· Source: {searchMeta.source || 'OpenStreetMap'}</span>
              </div>
              <div className="flex items-center gap-2">
                {searchMeta.search_id && (
                  <button
                    onClick={handleToggleSaveCurrentSearch}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Bookmark className="w-3.5 h-3.5" />
                    Save search
                  </button>
                )}
              </div>
            </div>
          )}

          {loading && results.length === 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="bg-white border border-slate-200 rounded-2xl p-5 animate-pulse space-y-3">
                  <div className="h-5 bg-slate-200 rounded w-2/3" />
                  <div className="h-3 bg-slate-100 rounded w-1/2" />
                  <div className="h-3 bg-slate-100 rounded w-full" />
                  <div className="h-8 bg-slate-100 rounded w-full" />
                </div>
              ))}
            </div>
          ) : results.length > 0 ? (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {results.map((biz) => (
                  <article
                    key={biz.id}
                    className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col justify-between gap-4 hover:border-slate-300 transition-colors"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <Link
                            to={`/businesses/${biz.id}`}
                            className="text-base font-semibold text-slate-900 hover:text-blue-600"
                          >
                            {biz.name}
                          </Link>
                          <div className="text-xs text-slate-500 mt-0.5">{biz.category}</div>
                        </div>
                        <WebsiteStatusBadge status={biz.website_status} />
                      </div>

                      <div className="text-xs text-slate-600 flex items-start gap-1.5">
                        <MapPin className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />
                        <span>{biz.address || 'Address not available'}</span>
                      </div>

                      <div className="grid grid-cols-1 gap-1.5 pt-1 text-xs">
                        <div className="flex items-center gap-2 text-slate-700">
                          <Globe className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          {biz.website_url ? (
                            <a
                              href={biz.website_url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-blue-600 hover:underline truncate flex items-center gap-1"
                            >
                              {biz.website_url}
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                          ) : (
                            <span className="text-slate-400">
                              {biz.website_status === 'no_website_found' ? 'No website found' : 'Not checked / unavailable'}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2 text-slate-700">
                          <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>{biz.phone || <span className="text-slate-400">Phone not found</span>}</span>
                        </div>

                        <div className="flex items-center gap-2 text-slate-700">
                          <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="truncate">
                            {biz.email || <span className="text-slate-400">Public email not found</span>}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-slate-500">
                        <span>WhatsApp: {biz.whatsapp ? 'Available' : 'Not verified'}</span>
                        <span>·</span>
                        <span>
                          Instagram:{' '}
                          {biz.social_profiles?.instagram ? (
                            <a
                              href={biz.social_profiles.instagram}
                              target="_blank"
                              rel="noreferrer"
                              className="text-blue-600 hover:underline"
                            >
                              Profile
                            </a>
                          ) : (
                            'Not found'
                          )}
                        </span>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => handleSaveProspect(biz)}
                          disabled={biz.is_saved_prospect}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border ${
                            biz.is_saved_prospect
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                              : 'bg-blue-600 border-blue-600 text-white hover:bg-blue-700'
                          }`}
                        >
                          {biz.is_saved_prospect ? 'Saved' : 'Save prospect'}
                        </button>
                        <button
                          onClick={() => setCampaignPickerBusiness(biz)}
                          className="px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
                        >
                          <Send className="w-3 h-3" />
                          Add to campaign
                        </button>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleRefreshBusiness(biz.id)}
                          disabled={refreshingId === biz.id}
                          title="Check website & public contacts"
                          className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${refreshingId === biz.id ? 'animate-spin' : ''}`} />
                        </button>
                        <button
                          onClick={() => handleCopyContact(biz)}
                          title="Copy available contact info"
                          className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
                        >
                          {copiedId === biz.id ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                        <Link
                          to={`/businesses/${biz.id}`}
                          className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-blue-600 hover:bg-blue-50"
                        >
                          Details
                        </Link>
                      </div>
                    </div>
                  </article>
                ))}
              </div>

              {totalPages > 1 && (
                <div className="flex items-center justify-center gap-3 pt-2">
                  <button
                    disabled={page <= 1}
                    onClick={() => runSearch(page - 1)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-sm disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <span className="text-sm text-slate-600">
                    Page {page} of {totalPages}
                  </span>
                  <button
                    disabled={page >= totalPages}
                    onClick={() => runSearch(page + 1)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-sm disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          ) : searchMeta ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-2">
              <Search className="w-8 h-8 text-slate-400 mx-auto" />
              <h2 className="text-base font-semibold text-slate-900">No matching businesses found</h2>
              <p className="text-sm text-slate-500 max-w-md mx-auto">
                Try clearing strict filters (such as verified no-website or email-only) or searching a broader city name.
              </p>
            </div>
          ) : null}
          </>
          )}
        </div>

        {/* Recent & Saved Searches Sidebar */}
        <aside className={`${
          hasSearchLayout ? 'lg:col-span-3' : 'lg:col-span-6'
        } min-w-0 self-start lg:sticky lg:top-4`}>
          <div className={`scrollbar-hidden min-w-0 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4 ${
            !hasSearchLayout ? 'h-[min(70vh,600px)] min-h-[460px]' : 'max-h-[calc(100vh-2rem)]'
          }`}>
            <h2 className="text-sm font-semibold text-slate-900 mb-3">Recent & Saved Searches</h2>
            {recentSearches.length === 0 ? (
              <p className="text-xs text-slate-500">Your searches will appear here for quick replay.</p>
            ) : (
              <ul className="space-y-2">
                {recentSearches.slice(0, 8).map((s) => (
                  <li key={s.id} className="flex items-stretch gap-1">
                    <button
                      onClick={() => handleLoadPastSearch(s)}
                      className="min-w-0 flex-1 text-left p-2.5 rounded-xl border border-slate-100 hover:border-slate-300 hover:bg-slate-50 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-slate-900 truncate">
                          {s.business_type} · {s.location}
                        </span>
                        {s.is_saved && <Bookmark className="w-3 h-3 text-blue-600 shrink-0" />}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">{s.result_count} businesses found</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSearchToDelete(s)}
                      title="Delete search history"
                      aria-label={`Delete search ${s.business_type} in ${s.location}`}
                      className="self-center rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}
