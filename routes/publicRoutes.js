import express from 'express';
import {
  verifyCertificatePublic,
  handleBrevoWebhook,
  downloadPublicCertificatePdf,
} from '../controllers/publicController.js';

const router = express.Router();

router.get('/verify/:certificateId', verifyCertificatePublic);
router.get('/certificates/:certificateId/pdf', downloadPublicCertificatePdf);
router.post('/webhooks/brevo', handleBrevoWebhook);

export default router;
