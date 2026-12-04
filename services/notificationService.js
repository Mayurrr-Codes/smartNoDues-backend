import { Notification, User } from '../models/index.js';
import { emitToUser } from './socketService.js';
import { sendEmailNotification } from './emailService.js';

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
      sendEmailNotification({
        to: recipientUser.email,
        toName: recipientUser.name,
        subject: `[Smart No-Dues] ${title}`,
        text: `${message}\n\nOpen portal: ${link || '/'}`,
        html: `<div style="font-family:Inter,Arial,sans-serif;padding:20px;max-width:560px">
          <h2 style="color:#1e40af;margin-bottom:8px">${title}</h2>
          <p style="color:#334155;line-height:1.6">${message}</p>
        </div>`,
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
