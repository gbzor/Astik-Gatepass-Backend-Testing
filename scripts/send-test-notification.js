// Sends ONE test email and ONE test SMS with the current settings, to prove they work.
//   npm run notify:test -- you@example.com +639XXXXXXXXX
// Reads SMTP_* / MAIL_FROM / SMS_* from .env or from the PowerShell window ($env:...).
// It never touches the database and never prints passwords or API keys.
process.env.DATABASE_URL ||= 'postgres://unused@localhost:1/unused'; // required by env.js, not used here

const [to, phone] = process.argv.slice(2);
if (!to && !phone) {
  console.error('Usage: npm run notify:test -- you@example.com +639XXXXXXXXX');
  process.exit(1);
}

const { sendEmail } = await import('../src/services/email.service.js');
const { sendSms } = await import('../src/services/sms.service.js');

if (to) {
  const r = await sendEmail({
    to,
    subject: 'Astik Gate Pass: test email',
    text: 'This is a test from Astik Gate Pass. If you can read this, email notifications work.',
  });
  console.log(`[notify:test] email -> ${r.success ? `OK (${r.mode})` : `FAILED: ${r.error}`}`);
}
if (phone) {
  const r = await sendSms({ to: phone, message: 'Astik Gate Pass: test SMS. If you got this, SMS notifications work.' });
  console.log(`[notify:test] sms   -> ${r.success ? `OK (${r.mode})` : `FAILED: ${r.error}`}`);
}
process.exit(0);
