// Sticker application request handlers. HTTP only: read the request, call the service, respond.
// All rules (ownership, statuses, duplicates) and database access live in services/stickers.service.js.
import * as stickersService from '../services/stickers.service.js';
import * as documentsService from '../services/documents.service.js';
import { pageInfo } from '../utils/present.js';

// POST /api/sticker-applications (student, faculty)
export async function submit(req, res) {
  const application = await stickersService.submitApplication(req.user, req.body);
  res.status(201).json({ application });
}

// GET /api/sticker-applications/mine (student, faculty)
export async function listMine(req, res) {
  const applications = await stickersService.listOwnApplications(req.user.id, req.validQuery);
  res.json({ applications });
}

// GET /api/sticker-applications (admin)
export async function list(req, res) {
  const { applications, total } = await stickersService.listApplications(req.validQuery);
  res.json({ applications, pagination: pageInfo(req.validQuery, total) });
}

// GET /api/sticker-applications/:id (applicant or admin)
export async function getOne(req, res) {
  const application = await stickersService.getApplication(req.user, req.params.id);
  res.json({ application });
}

// GET /api/sticker-applications/:id/qr (admin, or the applicant): PNG image of the sticker's QR code.
// The file name only uses the sticker number, which is letters, numbers and hyphens (validated).
export async function qr(req, res) {
  // Binary PNG, never HTML (see below), so not an XSS sink.
  const { png, stickerNumber } = await stickersService.stickerQrPng(req.user, req.params.id); // nosemgrep
  res.set({
    'Content-Type': 'image/png',
    'Content-Disposition': `inline; filename="sticker-${stickerNumber}.png"`,
    'Cache-Control': 'private, no-store',
  });
  // A PNG Buffer made by the qrcode library (never HTML), sent as image/png with helmet's
  // X-Content-Type-Options: nosniff, so a browser can't treat it as a page.
  res.send(png); // nosemgrep
}

// PATCH /api/sticker-applications/:id/approve (admin)
export async function approve(req, res) {
  const application = await stickersService.approveApplication(req.user, req.params.id, req.body);
  res.json({ application });
}

// PATCH /api/sticker-applications/:id/reject (admin)
export async function reject(req, res) {
  const application = await stickersService.rejectApplication(req.user, req.params.id, req.body);
  res.json({ application });
}

// POST /api/sticker-applications/reminders (admin)
export async function triggerReminders(req, res) {
  const result = await stickersService.sendExpirationReminders(req.body);
  res.json({ result });
}

// GET /api/sticker-applications/counts (admin): { pending, approved, rejected, expired, total }
export async function counts(req, res) {
  res.json({ counts: await stickersService.statusCounts() });
}

// PUT /api/sticker-applications/:id/documents/:type (the applicant). Body = the file.
export async function uploadDocument(req, res) {
  const document = await documentsService.uploadDocument(req.user, req.params.id, req.params.type, req.body);
  res.status(201).json({ document });
}

// GET /api/sticker-applications/:id/documents/:type (the applicant or an admin).
// Always a download (attachment), never shown as a page, with nosniff (helmet) and a CSP that
// blocks scripts, so even a file that slipped through can't run in the site's name.
// The file name is fixed by the API ("driversLicense.pdf"), never the uploader's.
export async function downloadDocument(req, res) {
  // A PDF/JPEG/PNG checked on upload, sent as an attachment: not an XSS sink.
  const { buffer, mimeType, fileName } = await documentsService.downloadDocument(req.user, req.params.id, req.params.type); // nosemgrep
  res.set({
    'Content-Type': mimeType,
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, no-store',
  });
  // A stored PDF/JPEG/PNG (type checked from its bytes on upload), sent as an attachment with nosniff.
  res.send(buffer); // nosemgrep
}
