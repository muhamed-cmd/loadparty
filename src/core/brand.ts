export const BRAND = {
  name: 'LoadParty',
  short: 'LoadParty',
  slug: 'loadparty',
  tagline: 'Meet your first 40 visitors before launch day does.',
  description:
    'Open-source crowd load test: 40 real visitors from different IPs hit your site at once, then a plain-English report shows what broke and what to fix.',
  domain: process.env.PUBLIC_URL || 'https://github.com/muhamed-cmd/loadparty',
  repo: 'https://github.com/muhamed-cmd/loadparty',
  botUa: 'LoadPartyBot/1.0 (+https://github.com/muhamed-cmd/loadparty)',
  version: '0.1.0',
  reportVersion: '1.0',
  sessionCookie: 'lp_session',
  verificationMeta: 'loadparty-site-verification',
  verificationDnsPrefix: '_loadparty',
  verificationWellKnown: '/.well-known/loadparty.txt',
  tokenPrefix: 'lp_',
  probeTokenPrefix: 'lpp_',
} as const;
