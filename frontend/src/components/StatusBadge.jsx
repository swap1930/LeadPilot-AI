export function WebsiteStatusBadge({ status }) {
  const config = {
    website_found: {
      label: 'Website found',
      classes: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    },
    no_website_found: {
      label: 'No website found (checked)',
      classes: 'bg-amber-50 text-amber-800 border-amber-200',
    },
    not_checked: {
      label: 'Website not checked',
      classes: 'bg-slate-100 text-slate-600 border-slate-200',
    },
    check_failed: {
      label: 'Check failed',
      classes: 'bg-rose-50 text-rose-700 border-rose-200',
    },
  }
  const item = config[status] || config.not_checked
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${item.classes}`}>
      {item.label}
    </span>
  )
}

export function VerificationBadge({ status }) {
  const config = {
    verified: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    unverified: 'bg-sky-50 text-sky-700 border-sky-200',
    not_found: 'bg-slate-100 text-slate-600 border-slate-200',
    not_checked: 'bg-slate-100 text-slate-500 border-slate-200',
    unavailable: 'bg-amber-50 text-amber-700 border-amber-200',
  }
  const labelMap = {
    verified: 'Verified',
    unverified: 'Unverified',
    not_found: 'Not found',
    not_checked: 'Not checked',
    unavailable: 'Unavailable',
  }
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border ${
        config[status] || config.not_checked
      }`}
    >
      {labelMap[status] || status}
    </span>
  )
}

export function MessageStatusBadge({ status }) {
  const config = {
    draft: 'bg-slate-100 text-slate-700',
    awaiting_approval: 'bg-amber-100 text-amber-800',
    approved: 'bg-sky-100 text-sky-800',
    queued: 'bg-indigo-100 text-indigo-800',
    sent: 'bg-blue-100 text-blue-800',
    delivered: 'bg-emerald-100 text-emerald-800',
    failed: 'bg-rose-100 text-rose-800',
    bounced: 'bg-rose-100 text-rose-800',
    reply_received: 'bg-purple-100 text-purple-800',
  }
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${config[status] || 'bg-slate-100 text-slate-700'}`}>
      {status?.replaceAll('_', ' ')}
    </span>
  )
}
