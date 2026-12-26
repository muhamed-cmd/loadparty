export const BRAND = {
  name: 'LoadParty',
  short: 'LoadParty',
  slug: 'loadparty',
  tagline: 'Find out where your site slows down.',
  description:
    'Run authorised synthetic browser tests and review latency, errors and page rendering under load.',
  domain: process.env.PUBLIC_URL || 'https://github.com/muhamed-cmd/loadparty',
  repo: 'https://github.com/muhamed-cmd/loadparty',
  botUa: 'LoadPartyBot/1.0 (+https://github.com/muhamed-cmd/loadparty)',
  version: '0.2.0',
  reportVersion: '2.0',
  sessionCookie: 'lp_session',
  verificationMeta: 'loadparty-site-verification',
  verificationDnsPrefix: '_loadparty',
  verificationWellKnown: '/.well-known/loadparty.txt',
  tokenPrefix: 'lp_',
  probeTokenPrefix: 'lpp_',
} as const;
