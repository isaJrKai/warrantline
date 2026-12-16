import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dockerWrap, removeDockerContainer } from '../../src/core/check-engine.js';
import { run } from '../../src/io/run-process.js';

const enabled = process.env.TORCHPASS_DOCKER_TESTS === '1';

describe.skipIf(!enabled)('real Docker execution sandbox', () => {
  it('enforces host isolation and runtime restrictions inside a real container', () => {
    const worktree = mkdtempSync(path.join(os.tmpdir(), 'torchpass-docker-wt-'));
    const hostSecretDirectory = mkdtempSync(path.join(os.tmpdir(), 'torchpass-host-only-'));
    const hostSecret = path.join(hostSecretDirectory, 'secret.txt');

    // Keep mkdtemp's private directory permissions: the container must run as
    // the host owner to access its worktree without granting broader access.
    writeFileSync(path.join(worktree, 'host-input.txt'), 'mounted-worktree', { mode: 0o600 });
    writeFileSync(hostSecret, 'must-not-be-visible-in-container', { mode: 0o600 });

    const probe = [
      "const fs = require('node:fs');",
      "const net = require('node:net');",
      "async function main() {",
      "const status = fs.readFileSync('/proc/self/status', 'utf8');",
      "const capEff = status.match(/^CapEff:\\s*([a-f0-9]+)$/mi)?.[1] ?? '';",
      "const noNewPrivs = status.match(/^NoNewPrivs:\\s*(\\d+)$/mi)?.[1] === '1';",
      "const rootMount = fs.readFileSync('/proc/mounts', 'utf8').split('\\n').map(line => line.split(' ')).find(parts => parts[1] === '/');",
      "const rootFsReadOnly = rootMount?.[3]?.split(',').includes('ro') ?? false;",
      "fs.writeFileSync('/tmp/torchpass-tmpfs-probe', 'tmpfs');",
      "fs.writeFileSync('container-output.txt', fs.readFileSync('host-input.txt', 'utf8'));",
      "const hostPathVisible = fs.existsSync(" + JSON.stringify(hostSecret) + ");",
      "const networkBlocked = await new Promise(resolve => {",
      "  const socket = net.createConnection({ host: '1.1.1.1', port: 80 });",
      "  let settled = false;",
      "  const finish = value => { if (settled) return; settled = true; socket.destroy(); resolve(value); };",
      "  socket.once('connect', () => finish(false));",
      "  socket.once('error', () => finish(true));",
      "  socket.setTimeout(1000, () => finish(true));",
      "});",
      "console.log(JSON.stringify({",
      "  rootFsReadOnly,",
      "  tmpWritable: fs.readFileSync('/tmp/torchpass-tmpfs-probe', 'utf8') === 'tmpfs',",
      "  worktreeWritable: fs.readFileSync('container-output.txt', 'utf8') === 'mounted-worktree',",
      "  hostPathHidden: !hostPathVisible,",
      "  capabilitiesDropped: capEff.length > 0 && BigInt('0x' + capEff) === 0n,",
      "  noNewPrivs,",
      "  networkBlocked,",
      "}));",
      "}",
      "main().catch(error => { console.error(error); process.exitCode = 1; });",
    ].join('\n');

    try {
      const args = dockerWrap(['node', '-e', probe], worktree, process.env.TORCHPASS_DOCKER_IMAGE ?? '');
      expect(args[0]).toBe('docker');
      const result = spawnSync('docker', args.slice(1), {
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
        shell: false,
      });
      expect(result.error, result.stderr || result.error?.message).toBeUndefined();
      expect(result.status, result.stderr || result.stdout).toBe(0);

      const output = result.stdout.trim().split(/\r?\n/).at(-1) ?? '';
      const observed = JSON.parse(output) as Record<string, boolean>;
      expect(observed).toEqual({
        rootFsReadOnly: true,
        tmpWritable: true,
        worktreeWritable: true,
        hostPathHidden: true,
        capabilitiesDropped: true,
        noNewPrivs: true,
        networkBlocked: true,
      });
      expect(readFileSync(path.join(worktree, 'container-output.txt'), 'utf8')).toBe('mounted-worktree');
    } finally {
      rmSync(worktree, { recursive: true, force: true });
      rmSync(hostSecretDirectory, { recursive: true, force: true });
    }
  }, 45_000);
  it('removes a daemon-managed container when the host command times out', async () => {
    const worktree = mkdtempSync(path.join(os.tmpdir(), 'torchpass-docker-timeout-'));
    const containerName = `torchpass-${randomUUID()}`;
    try {
      const result = await run(
        dockerWrap(['node', '-e', 'setInterval(() => {}, 1000)'], worktree, process.env.TORCHPASS_DOCKER_IMAGE ?? '', containerName),
        {
          cwd: worktree,
          timeoutMs: 1_500,
          afterExit: () => removeDockerContainer(containerName, worktree),
        },
      );
      expect(result.timedOut).toBe(true);
      expect(result.cleanupError).toBeUndefined();
      const inspect = spawnSync('docker', ['inspect', containerName], {
        encoding: 'utf8',
        timeout: 10_000,
        windowsHide: true,
        shell: false,
      });
      expect(inspect.status, inspect.stderr || inspect.stdout).not.toBe(0);
    } finally {
      rmSync(worktree, { recursive: true, force: true });
    }
  }, 45_000);

});
