import { useEffect, useState } from 'react'
import {
  BarChart, Bar, LineChart, Line, PieChart, Pie, Cell, XAxis, YAxis,
  Tooltip, ResponsiveContainer, CartesianGrid, Legend,
} from 'recharts'
import { Info } from 'lucide-react'
import { api, extractErrorMessage } from '../api/client'

export default function AnalyticsPage() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    api
      .get('/api/analytics/overview')
      .then((res) => setData(res.data))
      .catch((err) => setError(extractErrorMessage(err)))
  }, [])

  if (error) {
    return <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">{error}</div>
  }
  if (!data) {
    return <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">Loading analytics...</div>
  }

  const m = data.metrics || {}
  const campaignData = data.campaign_breakdown || []
  const trendData = data.activity_trend || []
  const replyClassifications = data.reply_classifications || []
  const deliveryRate = m.messages_sent ? Math.round((m.messages_delivered / m.messages_sent) * 100) : 0
  const replyRate = m.messages_delivered ? Math.round((m.replies_received / m.messages_delivered) * 100) : 0
  const chartColors = ['#2563eb', '#10b981', '#f59e0b', '#f43f5e', '#8b5cf6', '#64748b']
  const cards = [
    { label: 'Businesses Discovered', value: m.businesses_discovered ?? 0 },
    { label: 'Prospects Saved', value: m.prospects_saved ?? 0 },
    { label: 'Messages Sent', value: m.messages_sent ?? 0 },
    { label: 'Delivered (Webhook Confirmed)', value: m.messages_delivered ?? 0 },
    { label: 'Failed / Bounced', value: (m.messages_failed ?? 0) + (m.messages_bounced ?? 0) },
    { label: 'Replies Received', value: m.replies_received ?? 0 },
    { label: 'Interested Prospects', value: m.interested_prospects ?? 0 },
    { label: 'Converted Clients', value: m.converted_clients ?? 0 },
    { label: 'Delivery Rate', value: `${deliveryRate}%` },
    { label: 'Reply Rate', value: `${replyRate}%` },
  ]
  const chartData = [
    { stage: 'Discovered', count: m.businesses_discovered ?? 0 },
    { stage: 'Saved', count: m.prospects_saved ?? 0 },
    { stage: 'Sent', count: m.messages_sent ?? 0 },
    { stage: 'Delivered', count: m.messages_delivered ?? 0 },
    { stage: 'Replies', count: m.replies_received ?? 0 },
    { stage: 'Interested', count: m.interested_prospects ?? 0 },
    { stage: 'Converted', count: m.converted_clients ?? 0 },
  ]

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Outreach Analytics</h1>
        <p className="text-sm text-slate-600">Metrics derived strictly from collected system and provider events.</p>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {cards.map((c) => (
          <div key={c.label} className="bg-white border border-slate-200 rounded-2xl p-4">
            <div className="text-xs text-slate-500">{c.label}</div>
            <div className="text-2xl font-bold text-slate-900 mt-1">{c.value}</div>
          </div>
        ))}
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
        <h2 className="text-base font-semibold text-slate-900">Pipeline Funnel</h2>
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="stage" tick={{ fontSize: 12 }} />
              <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
              <Tooltip />
              <Bar dataKey="count" fill="#2563eb" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Outreach Activity · 14 Days</h2>
            <p className="text-xs text-slate-500">Compare sent messages with replies recorded each day.</p>
          </div>
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={trendData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(value) => value.slice(5)} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Legend />
                <Line type="monotone" dataKey="sent" name="Sent" stroke="#2563eb" strokeWidth={2} />
                <Line type="monotone" dataKey="replies" name="Replies" stroke="#10b981" strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Reply Sentiment</h2>
            <p className="text-xs text-slate-500">AI-suggested or manually corrected classifications of inbound replies.</p>
          </div>
          <div className="h-72 w-full">
            {replyClassifications.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={replyClassifications} dataKey="count" nameKey="classification" cx="50%" cy="50%" outerRadius={92} label>
                    {replyClassifications.map((entry, index) => (
                      <Cell key={entry.classification} fill={chartColors[index % chartColors.length]} />
                    ))}
                  </Pie>
                  <Tooltip />
                  <Legend />
                </PieChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full grid place-items-center text-sm text-slate-500">No replies recorded yet.</div>
            )}
          </div>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Campaign Performance</h2>
          <p className="text-xs text-slate-500">Sent, delivered, and reply counts for each campaign.</p>
        </div>
        <div className="h-72 w-full">
          {campaignData.length ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={campaignData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="sent" fill="#2563eb" />
                <Bar dataKey="delivered" fill="#10b981" />
                <Bar dataKey="replies" fill="#f59e0b" />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-full grid place-items-center text-sm text-slate-500">Create a campaign to see its performance.</div>
          )}
        </div>
      </div>

      <div className="bg-blue-50 border border-blue-200 rounded-2xl p-4 space-y-1.5 text-xs text-blue-900">
        <div className="font-semibold flex items-center gap-1.5">
          <Info className="w-4 h-4" /> Measurement Integrity Notes
        </div>
        <ul className="list-disc pl-5 space-y-1">
          {(data.measurement_notes || []).map((note, idx) => (
            <li key={idx}>{note}</li>
          ))}
        </ul>
      </div>
    </div>
  )
}
