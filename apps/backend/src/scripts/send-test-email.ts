import { readConfig } from '../config/env.js';
import { renderEmail, sendEmail } from '../features/notifications/email.js';

const config = readConfig();
if (config.NODE_ENV !== 'development') throw new Error('Test email is development-only');
if (process.env.CONFIRM_TEST_EMAIL_SEND !== 'YES')
  throw new Error('Set CONFIRM_TEST_EMAIL_SEND=YES to authorize one external test email');
if (!config.TEST_EMAIL_RECIPIENT) throw new Error('TEST_EMAIL_RECIPIENT must be configured');
const result = await sendEmail(config, config.TEST_EMAIL_RECIPIENT, renderEmail({
  type: 'approval', shopName: 'Development test shop', loginUrl: `${config.APP_ORIGIN}/login`,
}));
console.info('Resend accepted the development test email. Provider id:', result.providerId);
