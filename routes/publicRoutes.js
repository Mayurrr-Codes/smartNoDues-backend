import express from 'express';
import { verifyCertificatePublic, handleBrevoWebhook } from '../controllers/publicController.js';

const router = express.Router();

router.get('/verify/:certificateId', verifyCertificatePublic);
router.post('/webhooks/brevo', handleBrevoWebhook);

export default router;
