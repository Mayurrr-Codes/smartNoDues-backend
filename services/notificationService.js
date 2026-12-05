import { Notification, User } from '../models/index.js';
import { emitToUser } from './socketService.js';
import { sendEmailNotification } from './emailService.js';
import { buildInstitutionalNotificationEmailHtml } from './brevo-email.service.js';
import { env } from '../config/env.js';

export const createNotification = async ({
  recipient,
  sender = null,
  type,
  title,
  message,
  link = '',
  metadata = {},
  sendEmail = false,
}) => {
  if (!recipient) return null;

  const notification = await Notification.create({
    recipient,
    sender,
    type,
    title,
    message,
    link,
    metadata,
  });

  emitToUser(recipient, 'notification:new', {
    _id: notification._id,
    type: notification.type,
    title: notification.title,
    message: notification.message,
    link: notification.link,
    metadata: notification.metadata,
    isRead: false,
    createdAt: notification.createdAt,
  });

  if (sendEmail) {
    const recipientUser = await User.findById(recipient).select('email name preferences').lean();
    if (recipientUser?.email && recipientUser?.preferences?.emailNotifications !== false) {
      const frontendBase = (env.frontendUrl || env.clientUrl || 'http://localhost:5173').replace(
        /\/+$/,
        ''
      );
      const portalLink = link ? `${frontendBase}${link.startsWith('/') ? link : `/${link}`}` : frontendBase;
      const certDownloadUrl = metadata?.certificateDownloadUrl || '';
      const verifyUrl = metadata?.verificationUrl || '';

      sendEmailNotification({
        to: recipientUser.email,
        toName: recipientUser.name,
        subject: `[IIST No-Dues] ${title}`,
        text: `${message}\n\n${certDownloadUrl ? `Download Certificate: ${certDownloadUrl}\n` : ''}Open portal: ${portalLink}`,
        html: buildInstitutionalNotificationEmailHtml({
          recipientName: recipientUser.name,
          title,
          message,
          ctaLabel: certDownloadUrl ? 'Download No-Dues Certificate (PDF)' : 'Open No-Dues Portal',
          ctaUrl: certDownloadUrl || portalLink,
          secondaryLabel: verifyUrl ? 'Verify Certificate Online' : '',
          secondaryUrl: verifyUrl,
        }),
      }).catch(() => {});
    }
  }

  return notification;
};

export const notifyMany = async (recipients, payloadBuilder) => {
  const uniqueIds = [...new Set(recipients.filter(Boolean).map((id) => String(id)))];
  await Promise.all(
    uniqueIds.map((recipientId) =>
      createNotification({
        recipient: recipientId,
        ...payloadBuilder(recipientId),
      })
    )
  );
};
