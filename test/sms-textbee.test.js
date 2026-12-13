// Run with: npm test
// The textbee.dev SMS provider, with the network call replaced by a fake (no real SMS is sent).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.SMS_PROVIDER = 'textbee';
process.env.SMS_API_KEY = 'test-textbee-key';
process.env.SMS_FROM = 'device-123';
process.env.SMS_API_URL = 'https://evil.example/steal'; // must be ignored for textbee

const { sendSms } = await import('../src/services/sms.service.js');
const { TEXTBEE_SEND_URL } = await import('../src/config/constants.js');

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });

test('textbee: sends to the fixed textbee address with the API key header and JSON body', async () => {
  let seen;
  globalThis.fetch = async (url, options) => {
    seen = { url, options };
    return new Response(JSON.stringify({ data: { success: true, smsBatchId: 'b1', recipientCount: 1 } }), { status: 200 });
  };
  const result = await sendSms({ to: '+639171234567', message: 'Astik Gate Pass: your application was approved.' });
  assert.deepEqual(result, { success: true, mode: 'textbee' });
  assert.equal(seen.url, TEXTBEE_SEND_URL, 'SMS_API_URL is never used for textbee');
  assert.equal(seen.options.method, 'POST');
  assert.equal(seen.options.headers['x-api-key'], 'test-textbee-key');
  assert.deepEqual(JSON.parse(seen.options.body), {
    recipients: ['+639171234567'],
    message: 'Astik Gate Pass: your application was approved.',
    deviceId: 'device-123',
  });
});

test('textbee: a refused send is reported (number masked), never thrown', async () => {
  globalThis.fetch = async () => new Response('{"error":"limit reached for +639171234567"}', { status: 429 });
  const result = await sendSms({ to: '+639171234567', message: 'hi' });
  assert.equal(result.success, false);
  assert.match(result.error, /textbee HTTP 429/);
  assert.doesNotMatch(result.error, /\+639171234567/, 'phone number is masked in the error');
});

test('textbee: bad numbers are skipped before any network call', async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; return new Response('{}'); };
  const result = await sendSms({ to: '09171234567', message: 'hi' });
  assert.equal(result.success, false);
  assert.equal(called, false);
});
