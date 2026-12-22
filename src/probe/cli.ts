import { Command } from 'commander';
import { BRAND } from '../core/brand.js';
import { isMainModule } from '../core/net-safety.js';
import { runProbeCLI } from './agent.js';

export async function probeCommand(argv = process.argv): Promise<void> {
  const program = new Command();
  program
    .name('loadparty probe')
    .description('Run a LoadParty probe that claims and executes crowd load-test jobs.')
    .option('--server <url>', 'Control plane URL', process.env.LOADPARTY_API_URL || process.env.LOADPARTY_SERVER || 'http://localhost:4310')
    .option('--token <token>', 'Probe join token', process.env.PROBE_JOIN_TOKEN || 'dev-probe-join-token')
    .option('--name <name>', 'Probe name', process.env.PROBE_NAME || `probe-${Math.random().toString(36).slice(2, 6)}`)
    .option('--region <region>', 'Region label (e.g. eu, us, apac)', process.env.PROBE_REGION || 'eu')
    .option('--ipv4 <ip>', 'Probe public IPv4 (optional)', process.env.PROBE_IPV4)
    .option('--ipv6-prefix <cidr>', 'Routed IPv6 /64 or /96 prefix for source-IP rotation', process.env.PROBE_IPV6_PREFIX)
    .option('--egress-sources <ips>', 'Comma-separated egress source IPs (owned /27, local loopback pool)', process.env.EGRESS_SOURCES)
    .option('--echo-url <url>', 'IP echo URL used to verify the egress IP (default: control plane /api/ip)', process.env.PROBE_ECHO_URL)
    .option('--max-browsers <n>', 'Concurrent browser contexts this probe can host', (v) => Number(v), Number(process.env.PROBE_MAX_BROWSERS || 40))
    .option('--once', 'Run exactly one job and exit (for ephemeral crowd VMs)', false)
    .option('--verbose', 'Verbose logging', false)
    .action(async (opts) => {
      await runProbeCLI({
        serverUrl: opts.server,
        joinToken: opts.token,
        name: opts.name,
        region: String(opts.region).toLowerCase(),
        ipv4: opts.ipv4,
        ipv6Prefix: opts.ipv6Prefix,
        egressSources: opts.egressSources
          ? String(opts.egressSources)
              .split(',')
              .map((s: string) => s.trim())
              .filter(Boolean)
          : undefined,
        maxBrowsers: opts.maxBrowsers,
        echoUrl: opts.echoUrl || undefined,
        once: !!opts.once,
        verbose: !!opts.verbose,
        version: BRAND.version,
      });
    });
  await program.parseAsync(argv);
}

if (isMainModule(import.meta.url)) {
  probeCommand().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
