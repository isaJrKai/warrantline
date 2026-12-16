// v1.3.2 P1: execution.sandbox policy — none (default) or docker. When docker
// is selected, cmd checks run in a constrained container: no network, readonly
// rootfs, no capabilities, resource limits and only the worktree host-mounted.
// Doctor warns when unsandboxed cmd execution
// is configured outside CI.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PolicySchema } from '../../src/core/schemas.js';
import { dockerWrap, removeDockerContainer, commandSandboxRequirement } from '../../src/core/check-engine.js';
import { doctor } from '../../src/commands/doctor.js';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

describe('execution.sandbox policy (v1.3.2 P1)', () => {
  it('defaults to none and denies unsafe high-risk execution', () => {
    const p = PolicySchema.parse({ baton_version: 1 });
    expect(p.execution.sandbox).toBe('none');
  });
  it('accepts docker', () => {
    const p = PolicySchema.parse({ baton_version: 1, execution: { sandbox: 'docker', docker_image: 'node:20@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } });
    expect(p.execution.sandbox).toBe('docker');
    expect(p.execution.docker_image).toBe('node:20@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  });
  it('rejects attempts to configure an unsafe execution override', () => {
    expect(() => PolicySchema.parse({
      baton_version: 1,
      execution: { allow_unsafe_high_risk: true },
    })).toThrow();
  });
  it('rejects mutable Docker image tags without an immutable digest', () => {
    expect(() => PolicySchema.parse({ baton_version: 1, execution: { sandbox: 'docker', docker_image: 'node:20' } })).toThrow(/sha256 digest/);
  });
  it('rejects unknown sandbox values', () => {
    expect(() => PolicySchema.parse({ baton_version: 1, execution: { sandbox: 'fleet' } })).toThrow();
  });
});

describe('non-overridable command sandbox enforcement', () => {
  it('blocks host execution regardless of task risk classification', () => {
    expect(commandSandboxRequirement('none')).toContain('host execution is prohibited');
  });
  it('allows command checks only through Docker', () => {
    expect(commandSandboxRequirement('docker')).toBeNull();
  });
});

describe('dockerWrap (v1.3.2 P1)', () => {
  it('wraps argv with network, privilege, filesystem and resource restrictions', () => {
    const argv = dockerWrap(['npm', 'test'], '/repo/.baton/tmp/wt-1', 'node:20@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(argv[0]).toBe('docker');
    expect(argv[1]).toBe('run');
    expect(argv).toContain('--rm');
    for (const flag of [
      '--network=none', '--read-only', '--cap-drop=ALL',
      '--security-opt=no-new-privileges', '--pids-limit=256',
      '--memory=4g', '--cpus=2', '--ulimit', 'nofile=1024:1024',
      '--tmpfs', '/tmp:rw,nosuid,nodev,size=256m',
      '--env=HOME=/tmp', '--env=TMPDIR=/tmp', '--env=TEMP=/tmp', '--env=TMP=/tmp',
      '--init',
    ]) expect(argv).toContain(flag);
    if (typeof process.getuid === 'function' && typeof process.getgid === 'function') {
      const userIndex = argv.indexOf('--user');
      expect(userIndex).toBeGreaterThan(0);
      expect(argv[userIndex + 1]).toBe(`${process.getuid()}:${process.getgid()}`);
    }
    const joined = argv.join(' ');
    expect(joined).toContain('-v /repo/.baton/tmp/wt-1:/repo/.baton/tmp/wt-1:rw');
    expect(joined).toContain('-w /repo/.baton/tmp/wt-1');
    expect(joined).not.toContain('/var/run/docker.sock');
    expect(argv).not.toContain('--privileged');
    // image directly precedes the wrapped argv
    const imageIdx = argv.indexOf('node:20@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(imageIdx).toBeGreaterThan(0);
    expect(argv.slice(imageIdx + 1)).toEqual(['npm', 'test']);
  });
});

describe('Docker sandbox identity controls', () => {
  const image = 'node:20@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const worktree = '/repo/.baton/tmp/wt-1';
  const containerName = 'torchpass-00000000-0000-4000-8000-000000000000';

  it('requires immutable image references in the runtime wrapper', () => {
    expect(() => dockerWrap(['npm', 'test'], worktree, 'node:20')).toThrow(/sha256 digest/);
  });

  it('labels UUID-scoped containers for supervised cleanup', () => {
    const argv = dockerWrap(['npm', 'test'], worktree, image, containerName);
    const nameIndex = argv.indexOf('--name');
    const labelIndex = argv.indexOf('--label');
    expect(argv[nameIndex + 1]).toBe(containerName);
    expect(argv[labelIndex + 1]).toBe('io.torchpass.managed=true');
  });

  it('refuses to remove a container without Torchpass UUID identity', async () => {
    await expect(removeDockerContainer('untrusted-container', tmpdir()))
      .rejects.toThrow(/Torchpass UUID identity/);
  });
});

describe('doctor sandbox warning (v1.3.2 P1)', () => {
  let dir: string;
  const prevCI = process.env.CI;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'torchpass-doctor-sandbox-'));
    await mkdir(path.join(dir, '.baton'), { recursive: true });
    delete process.env.CI;
  });
  afterEach(async () => {
    if (prevCI === undefined) delete process.env.CI; else process.env.CI = prevCI;
    await rm(dir, { recursive: true, force: true });
  });

  async function writePolicy(policyYaml: string): Promise<void> {
    await writeFile(path.join(dir, '.baton', 'policy.yml'), policyYaml);
  }

  it('warns when cmd commands are allowed but sandbox is none outside CI', async () => {
    await writePolicy('baton_version: 1\nallowed_commands:\n  - "node *"\n');
    const { findings } = await doctor(dir);
    const w = findings.find(f => f.code === 'W_SANDBOX_NONE');
    expect(w).toBeDefined();
    expect(w?.message).toContain('worker-written code');
  });

  it('does not warn when allowed_commands is empty (cmd checks cannot run)', async () => {
    await writePolicy('baton_version: 1\nallowed_commands: []\n');
    const { findings } = await doctor(dir);
    expect(findings.find(f => f.code === 'W_SANDBOX_NONE')).toBeUndefined();
  });

  it('does not warn when sandbox is docker', async () => {
    await writePolicy('baton_version: 1\nallowed_commands:\n  - "node *"\nexecution:\n  sandbox: docker\n  docker_image: "node:20@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"\n');
    const { findings } = await doctor(dir);
    expect(findings.find(f => f.code === 'W_SANDBOX_NONE')).toBeUndefined();
  });

  it('does not warn inside CI', async () => {
    process.env.CI = '1';
    await writePolicy('baton_version: 1\nallowed_commands:\n  - "node *"\n');
    const { findings } = await doctor(dir);
    expect(findings.find(f => f.code === 'W_SANDBOX_NONE')).toBeUndefined();
  });
});
