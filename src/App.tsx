import { Navigate, Route, Routes, useLocation } from 'react-router'
import { AboutPage } from '@/pages/about-page'
import { AdminTradersPage } from '@/pages/admin-traders-page'
import { CreditsPage } from '@/pages/credits-page'
import { EstimateEditorPage } from '@/pages/estimate-editor-page'
import { EstimateStatusPage } from '@/pages/estimate-status-page'
import { HomePage } from '@/pages/home-page'
import { NewEstimatePage } from '@/pages/new-estimate-page'
import { PublicQuotePage } from '@/pages/public-quote-page'
import { QuotePage } from '@/pages/quote-page'
import { PublicEstimatePage } from '@/pages/public-estimate-page'
import { SendPage } from '@/pages/send-page'
import { LandingPage } from '@/pages/landing-page'
import { PrivacyPage, TermsPage } from '@/pages/legal-pages'
import {
  AccountPage,
  BusinessDetailsPage,
  PricingPage,
  SettingsRedirect,
} from '@/pages/setup-pages'
import { OnboardingIndex, OnboardingPage } from '@/pages/onboarding-page'
import { SignInPage } from '@/pages/sign-in-page'
import { RequireSender, RequireSignedIn, SessionProvider, SignedOutOnly } from '@/session'

/** A new query (back from Stripe) starts the Credits screen afresh, so its polling starts. */
function CreditsRoute() {
  const { search } = useLocation()
  return <CreditsPage key={search} />
}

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
        <Route path="/q/:token" element={<PublicQuotePage />} />
        <Route element={<RequireSignedIn />}>
          <Route path="/setup" element={<OnboardingIndex />} />
          <Route path="/setup/:step" element={<OnboardingPage />} />
          <Route element={<RequireSender />}>
            <Route path="/home" element={<HomePage />} />
            <Route path="/new" element={<NewEstimatePage />} />
            {/* Earlier links to the two ways in now open the one notes box. */}
            <Route path="/record" element={<Navigate to="/new" replace />} />
            <Route path="/type" element={<Navigate to="/new" replace />} />
            <Route path="/estimates/:id" element={<EstimateStatusPage />} />
            <Route path="/estimates/:id/edit" element={<EstimateEditorPage />} />
            <Route path="/estimates/:id/send" element={<SendPage />} />
            <Route path="/estimates/:id/quote" element={<QuotePage />} />
            <Route path="/settings" element={<SettingsRedirect />} />
            <Route path="/account/pricing" element={<PricingPage />} />
            <Route path="/credits" element={<CreditsRoute />} />
            <Route path="/settings/about" element={<AboutPage />} />
            <Route path="/account" element={<AccountPage />} />
            <Route path="/account/business" element={<BusinessDetailsPage />} />
            <Route path="/admin/traders" element={<AdminTradersPage />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </SessionProvider>
  )
}
