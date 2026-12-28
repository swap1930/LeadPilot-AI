function getInstagramUsername(value) {
  const raw = (value || '').trim()
  if (!raw) return ''

  if (/^https?:\/\//i.test(raw)) {
    try {
      const profile = new URL(raw)
      if (!['instagram.com', 'www.instagram.com'].includes(profile.hostname.toLowerCase())) return ''
      return profile.pathname.split('/').filter(Boolean)[0] || ''
    } catch {
      return ''
    }
  }

  return raw.replace(/^@/, '').replace(/\/+$/, '')
}

export function buildManualOutreachUrl(channel, target, subject, content) {
  const recipient = (target || '').trim()
  if (!recipient) return { url: '', error: 'No eligible contact is available for this channel.' }

  if (channel === 'email') {
    const query = new URLSearchParams({ subject: subject || '', body: content || '' })
    return { url: `mailto:${encodeURIComponent(recipient)}?${query.toString()}`, error: '' }
  }

  if (channel === 'whatsapp') {
    const phone = recipient.replace(/\D/g, '')
    if (phone.length < 7) {
      return { url: '', error: 'The prospect WhatsApp number is invalid or missing its country code.' }
    }
    return { url: `https://wa.me/${phone}?text=${encodeURIComponent(content || '')}`, error: '' }
  }

  if (channel === 'instagram') {
    const username = getInstagramUsername(recipient)
    if (!/^[A-Za-z0-9._]{1,30}$/.test(username)) {
      return { url: '', error: 'The prospect Instagram profile link or username is invalid.' }
    }
    return { url: `https://www.instagram.com/${username}/`, error: '' }
  }

  return { url: '', error: `Manual outreach is not supported for ${channel}.` }
}

export async function openManualOutreach(channel, target, subject, content) {
  const { url, error } = buildManualOutreachUrl(channel, target, subject, content)
  if (error) return { error }

  window.open(url, '_blank', 'noopener,noreferrer')
  if (channel === 'instagram') {
    try {
      await navigator.clipboard.writeText(content || '')
      return { info: 'Instagram profile opened and the prepared message copied. Click Message on the profile, paste it, then send manually.' }
    } catch {
      return { info: 'Instagram profile opened. Copy the prepared text from LeadPilot, then click Message and send it manually.' }
    }
  }

  if (channel === 'whatsapp') {
    return { info: 'WhatsApp chat opened with your text prefilled. Review it and press Send in WhatsApp.' }
  }

  return { info: 'Your email app opened with the recipient, subject, and message. Review it and press Send in your email app.' }
}
