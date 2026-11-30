import { Navigate, Route, Routes } from 'react-router'
import { EstimateEditorPage } from '@/pages/estimate-editor-page'
import { EstimateStatusPage } from '@/pages/estimate-status-page'
import { HomePage } from '@/pages/home-page'
import { RecordPage, TypeNotesPage } from '@/pages/new-estimate-pages'
import { PublicEstimatePage } from '@/pages/public-estimate-page'
import { SendPage } from '@/pages/send-page'
import { LandingPage } from '@/pages/landing-page'
import { PrivacyPage, TermsPage } from '@/pages/legal-pages'
import { SettingsPage, SetupPage } from '@/pages/setup-pages'
import { SignInPage } from '@/pages/sign-in-page'
import { RequireBusiness, RequireSignedIn, SessionProvider, SignedOutOnly } from '@/session'

export default function App() {
  return (
    <SessionProvider>
      <Routes>
        <Route
          path="/"
          element={
            <SignedOutOnly>
              <LandingPage />
            </SignedOutOnly>
          }
        />
        <Route
          path="/sign-in"
          element={
            <SignedOutOnly>
              <SignInPage />
            </SignedOutOnly>
          }
        />
        <Route path="/privacy" element={<PrivacyPage />} />
        <Route path="/terms" element={<TermsPage />} />
        <Route path="/e/:token" element={<PublicEstimatePage />} />
        <Route element={<RequireSignedIn />}>
          <Route path="/setup" element={<SetupPage />} />
          <Route element={<RequireBusiness />}>
            <Route path="/home" element={<HomePage />} />
            <Route path="/record" element={<RecordPage />} />
            <Route path="/type" element={<TypeNotesPage />} />
            <Route path="/estimates/:id" element={<EstimateStatusPage />} />
            <Route path="/estimates/:id/edit" element={<EstimateEditorPage />} />
            <Route path="/estimates/:id/send" element={<SendPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </SessionProvider>
  )
}
