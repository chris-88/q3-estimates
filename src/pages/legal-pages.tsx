import type { ReactNode } from 'react'
import { PublicLayout } from '@/components/layout'

/*
 * Drafts. The bracketed placeholders are for the seller to fill in: who they are, where they are,
 * how to reach them and which processors they use. Nothing in brackets is invented.
 */

function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <PublicLayout>
      <article className="[&_h2]:text-title mx-auto flex w-full max-w-prose flex-col gap-4 px-4 pt-4 pb-12 [&_h2]:mt-4 [&_h2]:font-medium [&_li]:ml-5 [&_li]:list-disc">
        <p
          role="note"
          className="border-destructive text-destructive rounded-md border p-3 text-sm font-medium"
        >
          Draft, not yet in force. Text in [square brackets] is still to be completed.
        </p>
        <h1 className="text-section font-medium">{title}</h1>
        {children}
      </article>
    </PublicLayout>
  )
}

export function PrivacyPage() {
  return (
    <LegalPage title="Privacy notice">
      <p>
        Q3 Estimates is provided by [seller&apos;s legal name], [address]. We decide how your
        personal data is used in Q3 Estimates and are responsible for it. Contact: [contact email or
        phone for privacy questions].
      </p>

      <h2>What we collect</h2>
      <ul>
        <li>
          Your account email, used to send your sign-in codes and to identify your account. It is
          also the contact email on your estimates unless you change or remove it in Business
          details.
        </li>
        <li>
          Your business details: business name, logo or initials, phone, email, and the pricing
          defaults you choose to save.
        </li>
        <li>
          The notes you type or dictate about a job. If you dictate, your phone&apos;s own keyboard
          turns your speech into text before it reaches us; we receive text, not audio.
        </li>
        <li>The estimates you create, including the scope, prices and notes you enter.</li>
        <li>
          When a customer answers an estimate (asks for a quote or says they won&apos;t go ahead),
          their answer and any short message they add are stored and shown to the tradesman who sent
          the estimate.
        </li>
        <li>
          The quotes you send, and your customer&apos;s answer to each (accepted or not) with any
          short message they add, stored and shown to you.
        </li>
        <li>
          Your customers&apos; contact details that you enter (such as a name, phone number, email
          or address) so that you can send them an estimate.
        </li>
        <li>Basic technical records needed to keep the service secure and working.</li>
      </ul>

      <h2>What we learn about you as a tradesman, and why</h2>
      <ul>
        <li>
          Your trade and the counties you work in, asked when you set up, so we understand who uses
          the tool.
        </li>
        <li>
          The answers you choose to give on &quot;About your business&quot; (such as years trading,
          team size, insurance and registrations). They are optional and taken as you give them; we
          do not check them.
        </li>
        <li>
          Where your sign-up came from: the campaign on the link you followed, the website that sent
          you (its name only), and the page you landed on.
        </li>
        <li>
          Activity counts: when you signed up and were last active, how many estimates you sent and
          how many were opened, whether you have topped up, and the kinds and usual size of job,
          worked out from your estimates.
        </li>
      </ul>
      <p>
        Q3 Interiors never looks at your costs, your pay, your margin, your prices or your
        customers. Q3 Interiors contacts you about work only if you ticked &quot;Tell me about work
        through Q3 Interiors.&quot;, and you can untick it any time under Your account, About your
        business.
      </p>

      <h2>Why we use it</h2>
      <p>
        To provide the service you signed up for: signing you in, producing and showing your
        estimates, sending them where you ask, and keeping account of the estimates you pay for.
        [Lawful bases to be confirmed.]
      </p>

      <h2>Your customers&apos; details</h2>
      <p>
        When you enter a customer&apos;s details, you are responsible for having a good reason to
        use them, and for telling your customer how you use them. [Seller&apos;s role for customer
        data, for example processor on the trader&apos;s behalf, to be confirmed.]
      </p>

      <h2>Who processes it for us</h2>
      <ul>
        <li>[Hosting and database provider, location]</li>
        <li>[Email provider for sign-in codes]</li>
        <li>[Speech-to-text provider]</li>
        <li>[AI provider used to structure the scope]</li>
        <li>[Payment provider]</li>
      </ul>

      <h2>How long we keep it</h2>
      <p>
        Account, business details and estimates: while your account is open, then [retention
        period]. Payment records: [period required by law].
      </p>

      <h2>Your rights</h2>
      <p>
        You can ask for a copy of your data, ask us to correct or delete it, or object to how we use
        it, by contacting [contact]. You can also complain to the Data Protection Commission
        (dataprotection.ie).
      </p>

      <p className="text-muted-foreground text-sm">Last updated: [date].</p>
    </LegalPage>
  )
}

export function TermsPage() {
  return (
    <LegalPage title="Terms of use">
      <p>
        These terms are between you and [seller&apos;s legal name], [address] (&quot;we&quot;).
        Contact: [contact email or phone].
      </p>

      <h2>What Q3 Estimates is</h2>
      <p>
        Q3 Estimates is a tool that helps you write up an estimate from your own notes and figures.
        It gives you information, not advice. It suggests a scope from the notes you type or
        dictate, and works out a price from the figures you enter.
      </p>

      <h2>Your prices are your responsibility</h2>
      <p>
        You check every estimate before you send it. You are responsible for the scope, the prices,
        the VAT treatment and anything else you send to your customer, and for any agreement you
        make with them. We do not see your customer&apos;s job and cannot know whether a price is
        right for it.
      </p>

      <h2>Quotes</h2>
      <p>
        A quote you send through Q3 Estimates is your own price for the work. If your customer
        accepts it, that is an agreement between your customer and you; [seller&apos;s legal name]
        is not a party to it.
      </p>
      <p>
        When your customer chooses one of the options on your estimate, a quote at that price is
        sent to them and states a deposit. The deposit and its terms are set by you and paid to you,
        not through Q3 Estimates.
      </p>

      <h2>Your account</h2>
      <p>
        You sign in with a code sent to your email. Keep access to that email secure. You must give
        accurate business details, and only enter customer details you are entitled to use.
      </p>

      <h2>Credit and payment</h2>
      <p>
        Your first 3 estimates are free. After that, each estimate costs €1, taken from your credit
        only when your customer opens it by tapping View estimate. Credit is used per delivered
        estimate: an estimate that is never opened, or that you withdraw first, costs nothing, and
        sending a revision of an estimate already paid for is free.
      </p>
      <p>
        You buy credit in advance. On your first top-up of €10 we add €10, once. There is no
        subscription. [Refunds, VAT on credit, and what happens to unused credit.]
      </p>

      <h2>Availability</h2>
      <p>
        We work to keep the service running but cannot promise it will always be available or free
        of errors. [Limits of liability to be completed.]
      </p>

      <h2>Ending your account</h2>
      <p>[How to close an account and what happens to its data.]</p>

      <h2>Law</h2>
      <p>These terms are governed by the law of [Ireland].</p>

      <p className="text-muted-foreground text-sm">Last updated: [date].</p>
    </LegalPage>
  )
}
