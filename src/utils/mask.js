// Hides personal contact details in logs and saved error messages.
// Provider errors often repeat the recipient ("550 5.1.1 <juan@adnu.edu.ph>: user unknown",
// "Invalid 'To' number +639171234567"), so those texts are masked before they are logged or saved.

// +639171234567 -> +63917****567
export function maskPhone(phone) {
  if (!phone || typeof phone !== 'string') return '***';
  if (phone.length <= 7) return '***';
  return `${phone.slice(0, 6)}****${phone.slice(-3)}`;
}

// juan@adnu.edu.ph -> j***@adnu.edu.ph
export function maskEmail(email) {
  if (!email || typeof email !== 'string') return '***';
  const [name, domain] = email.split('@');
  if (!domain) return '***';
  return `${name.charAt(0) || ''}***@${domain}`;
}

// Either kind, for a value that may be an email address or a phone number.
export const maskRecipient = (value) => (String(value ?? '').includes('@') ? maskEmail(value) : maskPhone(value));

const EMAIL_IN_TEXT = /[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[^\s@<>"'(),;:]+/g;
// Philippine mobile numbers written as +639..., 639... or 09... (11-13 characters).
const PH_PHONE_IN_TEXT = /(?:\+?63|0)9\d{9}/g;

// Masks every email address and PH mobile number inside free text, and cuts it to maxLength.
export function maskContacts(text, maxLength = Infinity) {
  if (text === null || text === undefined) return text;
  const masked = String(text).replace(EMAIL_IN_TEXT, maskEmail).replace(PH_PHONE_IN_TEXT, maskPhone);
  return masked.length > maxLength ? `${masked.slice(0, maxLength - 1)}…` : masked;
}
