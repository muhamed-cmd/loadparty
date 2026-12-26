import { startServer, BRAND } from './index.js';
import { isMainModule } from '../core/net-safety.js';

async function main() {
  try {
    const running = await startServer();
    const { config } = running;
    console.log(`\n  ${BRAND.name} v${BRAND.version} — ${BRAND.tagline}`);
    console.log(`  ➜  App:      ${running.url}`);
    console.log(`  ➜  API:      ${running.url}/api/health`);
    console.log(`  ➜  Demo:     ${running.url}/demo-site/  (${config.demoEnabled ? 'enabled' : 'disabled'})`);
    console.log(
      `  ➜  Probe:    ${config.probeLocal ? `${config.probeName} (region ${config.probeRegion})` : 'embedded probe disabled'}`,
    );
    console.log(
      `  ➜  Sign-in:  ${config.devAuth ? 'dev email login enabled' : 'dev login disabled'}${config.github.enabled ? ' · GitHub OAuth enabled' : ''}`,
    );
    console.log(
      `  ➜  Access:   ${config.privateMode ? `PRIVATE (owner only${config.devAuthCode ? ' + access code' : ''}${config.github.enabled ? ' + GitHub OAuth' : ''})` : 'public/self-hosted'}`,
    );
    console.log(`  ➜  Data:     ${config.dataDir}\n`);
    const shutdown = async () => {
      console.log('\nShutting down...');
      await running.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (err) {
    console.error('[loadparty] failed to start:', err);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  void main();
}

export { startServer, BRAND };
