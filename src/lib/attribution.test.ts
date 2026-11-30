import { captureOnce, forgetAttribution, readAttribution, withoutTags } from './attribution'
import { checkPicks, emptyPicks } from '@/components/profile-picks'

afterEach(() => {
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('sign-up attribution', () => {
  it('strips campaign tags before and after the #, keeping everything else', () => {
    expect(
      withoutTags('https://est.q3interiors.ie/?utm_source=ig&x=1#/sign-in?utm_campaign=c1&next=2'),
    ).toBe('https://est.q3interiors.ie/?x=1#/sign-in?next=2')
    expect(withoutTags('https://est.q3interiors.ie/#/?utm_medium=paid')).toBe(
      'https://est.q3interiors.ie/#/',
    )
  })

  it('captures once per tab, then tidies the address bar', () => {
    window.history.replaceState(null, '', '/?utm_source=instagram&utm_campaign=launch#/')
    captureOnce(new Date('2026-11-30T12:00:00Z'))
    expect(readAttribution()).toMatchObject({
      utm_source: 'instagram',
      utm_campaign: 'launch',
      first_seen: '2026-11-30T12:00:00.000Z',
    })
    expect(window.location.search).toBe('')
    window.history.replaceState(null, '', '/?utm_source=other#/sign-in')
    captureOnce()
    expect(readAttribution()?.utm_source).toBe('instagram')
    forgetAttribution()
    expect(readAttribution()).toBeNull()
  })
})

describe('setup picks', () => {
  it('needs a trade, words for Other, and a county', () => {
    expect(checkPicks(emptyPicks())).toEqual({
      trades: 'Pick at least one trade.',
      counties: 'Pick at least one county.',
    })
    expect(checkPicks({ trades: ['other'], tradeOther: ' ', counties: ['cork'] })).toEqual({
      trades: 'Say which trade, in a few words.',
    })
    expect(checkPicks({ trades: ['tiler'], tradeOther: '', counties: ['cork'] })).toEqual({})
  })
})
