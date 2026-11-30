import { whatsAppNumber } from '@/lib/estimate'

/*
 * The message that carries the link, and the links that open WhatsApp or an email draft with it.
 * Nothing about the customer goes in the estimate link itself; these links only prefill a message
 * on the trader's own phone.
 */

export function firstName(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0]
  return first ? first : null
}

export function shareMessage(args: {
  customerName: string | null
  businessName: string
  jobTitle: string | null
  url: string
}): string {
  const hello = firstName(args.customerName) ? `Hi ${firstName(args.customerName)},` : 'Hi,'
  const what = args.jobTitle?.trim() ? `your estimate for ${args.jobTitle.trim()}` : 'your estimate'
  return `${hello} here is ${what} from ${args.businessName}: ${args.url}`
}

export function whatsAppLink(phone: string | null, message: string): string {
  const number = phone ? whatsAppNumber(phone) : null
  return `https://wa.me/${number ?? ''}?text=${encodeURIComponent(message)}`
}

export function emailLink(email: string | null, businessName: string, message: string): string {
  const subject = encodeURIComponent(`Your estimate from ${businessName}`)
  return `mailto:${encodeURIComponent(email?.trim() ?? '').replace('%40', '@')}?subject=${subject}&body=${encodeURIComponent(message)}`
}
