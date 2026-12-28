import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider, useAuth } from './context/AuthContext'
import Layout from './components/Layout'
import { ForgotPasswordPage, LoginPage, SignupPage } from './pages/AuthPages'
import SearchPage from './pages/SearchPage'
import BusinessDetailPage from './pages/BusinessDetailPage'
import ProspectsPage from './pages/ProspectsPage'
import CampaignsPage from './pages/CampaignsPage'
import ComposerPage from './pages/ComposerPage'
import InboxPage from './pages/InboxPage'
import FollowUpsPage from './pages/FollowUpsPage'
import AnalyticsPage from './pages/AnalyticsPage'
import SettingsPage from './pages/SettingsPage'

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth()
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">
        Loading LeadPilot AI...
      </div>
    )
  }
  if (!user) {
    return <Navigate to="/login" replace />
  }
  return children
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />

          <Route
            path="/"
            element={
              <ProtectedRoute>
                <Layout />
              </ProtectedRoute>
            }
          >
            {/* Search-first landing page */}
            <Route index element={<Navigate to="/search" replace />} />
            <Route path="search" element={<SearchPage />} />
            <Route path="businesses/:id" element={<BusinessDetailPage />} />
            <Route path="prospects" element={<ProspectsPage />} />
            <Route path="campaigns" element={<CampaignsPage />} />
            <Route path="composer" element={<ComposerPage />} />
            <Route path="inbox" element={<InboxPage />} />
            <Route path="follow-ups" element={<FollowUpsPage />} />
            <Route path="analytics" element={<AnalyticsPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>

          <Route path="*" element={<Navigate to="/search" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  )
}
