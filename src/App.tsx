import { Navigate, Route, Routes } from 'react-router'
import { ComingNextPage, HomePage } from '@/pages/home-page'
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
        <Route element={<RequireSignedIn />}>
          <Route path="/setup" element={<SetupPage />} />
          <Route element={<RequireBusiness />}>
            <Route path="/home" element={<HomePage />} />
            <Route path="/record" element={<ComingNextPage what="record" />} />
            <Route path="/type" element={<ComingNextPage what="type" />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </SessionProvider>
  )
}
