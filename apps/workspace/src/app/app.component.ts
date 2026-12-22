import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  signal,
} from '@angular/core';
import {
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import {
  workRequestDraftSchema,
  type WorkRequestDraft,
} from './core/workspace.contracts';
import {
  RUNNER_BRANCHES,
  RUNNER_OPERATIONS,
  runnerBranchSchema,
  runnerExecutionResultSchema,
  runnerHealthSchema,
  runnerOperationSchema,
  runnerRequestSchema,
  type RunnerBranch,
  type RunnerExecutionResult,
  type RunnerOperationId,
} from './core/runner-contracts';

type ProviderType = 'nvidia' | 'openai' | 'compatible';

interface ProviderConnection {
  id: string;
  providerType: ProviderType;
  label: string;
  baseUrl: string;
  defaultModel: string;
  keyHint: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

interface CognitiveChannel {
  id: string;
  label: string;
  purpose: string;
}

interface ChannelAssignment {
  channelId: string;
  providerId: string;
  model: string;
  status: string;
}

interface CognitiveEventRecord {
  eventId: string;
  sessionId: string;
  sequence: number;
  occurredAt: string;
  agentId: string;
  kind: string;
  summary: string;
  evidenceRefs: string[];
  previousHash: string;
  hash: string;
}

interface CognitiveContribution {
  id: string;
  channelId: string;
  channelLabel: string;
  providerId: string;
  providerType: ProviderType;
  modelId: string;
  occurredAt: string;
  goal: string;
  evidenceRefs: string[];
  cognitiveEvents?: CognitiveEventRecord[];
  result: {
    summary: string;
    findings: string[];
    plan: string[];
    evidenceAssessment: string;
    confidence: number | null;
    suggestedMemories: string[];
  };
}

interface McpClient {
  id: string;
  label: string;
  scopes: string[];
  status: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

interface WorkspaceMemory {
  id: string;
  summary: string;
  sourceContributionId: string;
  memoryType: 'episodic' | 'semantic' | 'procedural';
  createdAt: string;
}

const PROVIDER_PRESETS: Record<ProviderType, { label: string; baseUrl: string }> = {
  nvidia: { label: 'NVIDIA NIM', baseUrl: 'https://integrate.api.nvidia.com/v1' },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  compatible: { label: 'OpenAI-compatible endpoint', baseUrl: '' },
};

const DEFAULT_COGNITIVE_CHANNELS: CognitiveChannel[] = [
  { id: 'research', label: 'Research', purpose: 'Gather and compare evidence; identify uncertainty and source gaps.' },
  { id: 'reasoning', label: 'Reasoning', purpose: 'Analyse a bounded question and produce evidence-grounded conclusions.' },
  { id: 'planning', label: 'Planning', purpose: 'Propose sequenced, dependency-aware plans with explicit risks and acceptance criteria.' },
  { id: 'implementation', label: 'Implementation', purpose: 'Propose technical implementation steps and bounded code changes; do not execute tools.' },
  { id: 'review', label: 'Review', purpose: 'Independently challenge a proposal, identify defects and test missing assumptions.' },
  { id: 'memory-curation', label: 'Memory curation', purpose: 'Identify durable lessons worth proposing for memory; never write memory automatically.' },
];

export type WorkspaceView =
  | 'overview'
  | 'projects'
  | 'work'
  | 'approvals'
  | 'evidence'
  | 'settings'
  | 'connections'
  | 'channels';

const VIEW_TITLES: Record<WorkspaceView, string> = {
  overview: 'Workspace',
  projects: 'Projects',
  work: 'Work',
  approvals: 'Approvals',
  evidence: 'Evidence',
  settings: 'Settings',
  connections: 'AI connections',
  channels: 'Cognitive channels',
};

const VIEW_DESCRIPTIONS: Record<WorkspaceView, string> = {
  overview: 'Describe the outcome. Review the plan. Stay in control.',
  projects: 'Choose which repositories Warrantline is allowed to inspect.',
  work: 'Follow work from request to independently checked result.',
  approvals: 'Review each permission request before an operation can proceed.',
  evidence: 'See what actually happened and how each result was verified.',
  settings: 'Manage workspace security and connection boundaries.',
  connections: 'Connect NVIDIA first, then any compatible provider. API keys are encrypted before storage.',
  channels: 'Assign models to cognitive roles and review every contribution before it becomes memory.',
};

@Component({
  selector: 'wl-root',
  standalone: true,
  imports: [ReactiveFormsModule, DatePipe],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppComponent {
  readonly activeView = signal<WorkspaceView>('overview');
  readonly connectDialogOpen = signal(false);
  readonly developerViewOpen = signal(false);
  readonly requestDraft = signal<WorkRequestDraft | null>(null);
  readonly requestFeedback = signal<string | null>(null);

  readonly workspaceConfigured = signal(false);
  readonly workspaceAuthChecking = signal(true);
  readonly workspaceAuthenticated = signal(false);
  readonly workspaceAuthBusy = signal(false);
  readonly workspaceAuthToken = signal('');
  readonly workspaceAuthError = signal<string | null>(null);

  readonly providers = signal<ProviderConnection[]>([]);
  readonly channels = signal<CognitiveChannel[]>(DEFAULT_COGNITIVE_CHANNELS);
  readonly assignments = signal<Record<string, ChannelAssignment>>({});
  readonly availableModels = signal<Record<string, string[]>>({});
  readonly memories = signal<WorkspaceMemory[]>([]);
  readonly mcpClients = signal<McpClient[]>([]);
  readonly mcpClientLabel = signal('');
  readonly newMcpToken = signal<string | null>(null);
  readonly mcpFeedback = signal<string | null>(null);
  readonly contributions = signal<CognitiveContribution[]>([]);

  readonly providerType = signal<ProviderType>('nvidia');
  readonly providerLabel = signal(PROVIDER_PRESETS.nvidia.label);
  readonly providerBaseUrl = signal(PROVIDER_PRESETS.nvidia.baseUrl);
  readonly providerApiKey = signal('');
  readonly providerDefaultModel = signal('');
  readonly providerBusy = signal(false);
  readonly providerFeedback = signal<string | null>(null);
  readonly editingProviderId = signal<string | null>(null);

  readonly channelProviderSelections = signal<Record<string, string>>({});
  readonly channelModelSelections = signal<Record<string, string>>({});
  readonly channelFeedback = signal<string | null>(null);
  readonly channelBusyId = signal<string | null>(null);

  readonly selectedChannel = signal('research');
  readonly contributionGoal = signal('');
  readonly contributionContext = signal('');
  readonly contributionEvidence = signal('');
  readonly contributionBusy = signal(false);
  readonly contributionError = signal<string | null>(null);
  readonly currentContribution = signal<CognitiveContribution | null>(null);
  readonly memoryBusyKey = signal<string | null>(null);
  readonly memoryFeedback = signal<string | null>(null);

  readonly selectedProvider = computed(() =>
    this.providers().find((provider) => provider.id === this.editingProviderId()) ?? null,
  );
  readonly selectedChannelDefinition = computed(() =>
    this.channels().find((channel) => channel.id === this.selectedChannel()) ?? this.channels()[0],
  );

  readonly runnerOperations = RUNNER_OPERATIONS;
  readonly runnerBranches = RUNNER_BRANCHES;
  readonly runnerAccessForm = new FormGroup({
    token: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.minLength(16), Validators.maxLength(256)],
    }),
  });
  readonly runnerToken = signal<string | null>(null);
  readonly runnerUnlocked = signal(false);
  readonly runnerHealthState = signal<'unknown' | 'checking' | 'available' | 'unavailable'>('unknown');
  readonly runnerOperation = signal<RunnerOperationId>('checks.typecheck');
  readonly runnerBranch = signal<RunnerBranch>('main');
  readonly runnerReviewOpen = signal(false);
  readonly runnerBusy = signal(false);
  readonly runnerMessage = signal<string | null>(null);
  readonly runnerResult = signal<RunnerExecutionResult | null>(null);

  constructor() {
    void this.checkWorkspaceSession();
  }

  readonly selectedRunnerOperation = computed(() =>
    RUNNER_OPERATIONS.find((item) => item.id === this.runnerOperation()) ?? RUNNER_OPERATIONS[0],
  );

  readonly pageTitle = computed(() => VIEW_TITLES[this.activeView()]);
  readonly pageDescription = computed(() => VIEW_DESCRIPTIONS[this.activeView()]);

  readonly navigation: ReadonlyArray<{ id: WorkspaceView; label: string }> = [
    { id: 'overview', label: 'Overview' },
    { id: 'projects', label: 'Projects' },
    { id: 'work', label: 'Work' },
    { id: 'approvals', label: 'Approvals' },
    { id: 'evidence', label: 'Evidence' },
    { id: 'connections', label: 'AI connections' },
    { id: 'channels', label: 'Cognitive channels' },
    { id: 'settings', label: 'Settings' },
  ];

  readonly requestForm = new FormGroup({
    summary: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.minLength(12),
        Validators.maxLength(2000),
      ],
    }),
    intent: new FormControl<'inspect' | 'propose_change'>('inspect', {
      nonNullable: true,
    }),
  });

  async checkWorkspaceSession(): Promise<void> {
    this.workspaceAuthChecking.set(true);
    try {
      const response = await fetch('/api/auth', { method: 'GET', cache: 'no-store', credentials: 'same-origin' });
      const body = await response.json() as { configured?: boolean; authenticated?: boolean };
      this.workspaceConfigured.set(response.ok && body.configured === true);
      this.workspaceAuthenticated.set(response.ok && body.authenticated === true);
      if (body.authenticated === true) await this.refreshWorkspace();
      if (body.configured === false) this.workspaceAuthError.set('Private workspace access is not configured on this deployment.');
    } catch {
      this.workspaceAuthError.set('The workspace authentication service could not be reached.');
    } finally {
      this.workspaceAuthChecking.set(false);
    }
  }

  async signInWorkspace(): Promise<void> {
    const token = this.workspaceAuthToken().trim();
    if (!token || this.workspaceAuthBusy()) {
      this.workspaceAuthError.set('Enter the private operator token.');
      return;
    }
    this.workspaceAuthBusy.set(true);
    this.workspaceAuthError.set(null);
    try {
      const response = await fetch('/api/auth', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string; authenticated?: boolean };
      this.workspaceAuthToken.set('');
      if (!response.ok || body.authenticated !== true) {
        this.workspaceAuthError.set(body.error ?? 'Workspace sign-in was rejected.');
        return;
      }
      this.workspaceAuthenticated.set(true);
      await this.refreshWorkspace();
    } catch {
      this.workspaceAuthError.set('The workspace sign-in request failed.');
    } finally {
      this.workspaceAuthBusy.set(false);
    }
  }

  async signOutWorkspace(): Promise<void> {
    try {
      await fetch('/api/auth', { method: 'DELETE', cache: 'no-store', credentials: 'same-origin' });
    } finally {
      this.workspaceAuthenticated.set(false);
      this.providers.set([]);
      this.assignments.set({});
      this.availableModels.set({});
      this.contributions.set([]);
      this.memories.set([]);
      this.currentContribution.set(null);
      this.lockRunner();
    }
  }

  private async apiRequest(path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
    const headers = new Headers(init.headers);
    if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
    const response = await fetch(path, {
      ...init,
      cache: 'no-store',
      credentials: 'same-origin',
      headers,
    });
    const body = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (response.status === 401) {
      this.workspaceAuthenticated.set(false);
      throw new Error('Workspace session expired. Sign in again.');
    }
    if (!response.ok) throw new Error(typeof body['error'] === 'string' ? body['error'] : 'The workspace request failed.');
    return body;
  }

  async refreshWorkspace(): Promise<void> {
    try {
      const [connectionBody, contributionBody, memoryBody, mcpBody] = await Promise.all([
        this.apiRequest('/api/connections'),
        this.apiRequest('/api/contributions'),
        this.apiRequest('/api/memories'),
        this.apiRequest('/api/mcp-credentials'),
      ]);
      const providers = Array.isArray(connectionBody['providers']) ? connectionBody['providers'] as ProviderConnection[] : [];
      const channels = Array.isArray(connectionBody['channels']) ? connectionBody['channels'] as CognitiveChannel[] : DEFAULT_COGNITIVE_CHANNELS;
      const assignments = connectionBody['assignments'] && typeof connectionBody['assignments'] === 'object'
        ? connectionBody['assignments'] as Record<string, ChannelAssignment>
        : {};
      this.providers.set(providers);
      this.channels.set(channels);
      this.assignments.set(assignments);
      this.contributions.set(Array.isArray(contributionBody['contributions']) ? contributionBody['contributions'] as CognitiveContribution[] : []);
      this.memories.set(Array.isArray(memoryBody['memories']) ? memoryBody['memories'] as WorkspaceMemory[] : []);
      this.mcpClients.set(Array.isArray(mcpBody['clients']) ? mcpBody['clients'] as McpClient[] : []);
    } catch (error) {
      this.providerFeedback.set(error instanceof Error ? error.message : 'Workspace data could not be loaded.');
    }
  }

  setMcpClientLabel(value: string): void {
    this.mcpClientLabel.set(value);
  }

  async createMcpClient(): Promise<void> {
    const label = this.mcpClientLabel().trim();
    if (!label) {
      this.mcpFeedback.set('Name the MCP client before creating a token.');
      return;
    }
    this.mcpFeedback.set(null);
    this.newMcpToken.set(null);
    try {
      const body = await this.apiRequest('/api/mcp-credentials', {
        method: 'POST',
        body: JSON.stringify({ label }),
      });
      const token = typeof body['token'] === 'string' ? body['token'] : '';
      if (!token) throw new Error('The new client token was not returned.');
      this.newMcpToken.set(token);
      this.mcpClientLabel.set('');
      const client = body['client'] as McpClient;
      if (client?.id) this.mcpClients.update((items) => [client, ...items]);
      this.mcpFeedback.set('Token created. Copy it now; it will not be shown again.');
    } catch (error) {
      this.mcpFeedback.set(error instanceof Error ? error.message : 'MCP token could not be created.');
    }
  }

  async copyMcpToken(): Promise<void> {
    const token = this.newMcpToken();
    if (!token) return;
    try {
      await globalThis.navigator.clipboard.writeText(token);
      this.mcpFeedback.set('MCP token copied. Store it securely in your MCP client.');
    } catch {
      this.mcpFeedback.set('Clipboard access was blocked. Select and copy the token manually.');
    }
  }

  async revokeMcpClient(client: McpClient): Promise<void> {
    if (client.status !== 'active') return;
    if (!globalThis.confirm('Revoke MCP access for ' + client.label + '? Connected clients will stop authenticating.')) return;
    try {
      await this.apiRequest('/api/mcp-credentials', {
        method: 'DELETE',
        body: JSON.stringify({ clientId: client.id }),
      });
      this.mcpClients.update((items) => items.map((item) => item.id === client.id
        ? { ...item, status: 'revoked', revokedAt: new Date().toISOString() }
        : item));
      this.mcpFeedback.set('MCP client access revoked.');
      if (this.newMcpToken()) this.newMcpToken.set(null);
    } catch (error) {
      this.mcpFeedback.set(error instanceof Error ? error.message : 'MCP client could not be revoked.');
    }
  }

  setWorkspaceAuthToken(value: string): void {
    this.workspaceAuthToken.set(value);
    this.workspaceAuthError.set(null);
  }

  setProviderType(value: string): void {
    if (value !== 'nvidia' && value !== 'openai' && value !== 'compatible') return;
    this.providerType.set(value);
    this.providerLabel.set(PROVIDER_PRESETS[value].label);
    this.providerBaseUrl.set(PROVIDER_PRESETS[value].baseUrl);
    this.providerDefaultModel.set('');
    this.providerFeedback.set(null);
  }

  setProviderLabel(value: string): void { this.providerLabel.set(value); }
  setProviderBaseUrl(value: string): void { this.providerBaseUrl.set(value); }
  setProviderApiKey(value: string): void { this.providerApiKey.set(value); }
  setProviderDefaultModel(value: string): void { this.providerDefaultModel.set(value); }

  editProvider(provider: ProviderConnection): void {
    this.editingProviderId.set(provider.id);
    this.providerType.set(provider.providerType);
    this.providerLabel.set(provider.label);
    this.providerBaseUrl.set(provider.baseUrl);
    this.providerDefaultModel.set(provider.defaultModel);
    this.providerApiKey.set('');
    this.providerFeedback.set('Leave the API key blank to keep the existing encrypted key.');
  }

  newProvider(): void {
    this.editingProviderId.set(null);
    this.setProviderType('nvidia');
    this.providerApiKey.set('');
    this.providerFeedback.set(null);
  }

  async saveProvider(): Promise<void> {
    if (this.providerBusy()) return;
    this.providerBusy.set(true);
    this.providerFeedback.set(null);
    try {
      const body = await this.apiRequest('/api/connections', {
        method: 'POST',
        body: JSON.stringify({
          action: 'save-provider',
          providerId: this.editingProviderId(),
          providerType: this.providerType(),
          label: this.providerLabel(),
          baseUrl: this.providerBaseUrl(),
          defaultModel: this.providerDefaultModel(),
          apiKey: this.providerApiKey(),
        }),
      });
      const provider = body['provider'] as ProviderConnection;
      if (!provider?.id) throw new Error('The saved provider response was incomplete.');
      this.providers.update((items) => [provider, ...items.filter((item) => item.id !== provider.id)]);
      this.editingProviderId.set(provider.id);
      this.providerApiKey.set('');
      this.providerFeedback.set('Connection saved. The API key is encrypted at rest and will not be shown again.');
    } catch (error) {
      this.providerFeedback.set(error instanceof Error ? error.message : 'Connection could not be saved.');
    } finally {
      this.providerBusy.set(false);
    }
  }

  async disconnectProvider(provider: ProviderConnection): Promise<void> {
    if (!globalThis.confirm('Disconnect ' + provider.label + '? Channel assignments using this provider will be cleared.')) return;
    this.providerBusy.set(true);
    this.providerFeedback.set(null);
    try {
      await this.apiRequest('/api/connections', {
        method: 'POST',
        body: JSON.stringify({ action: 'disconnect-provider', providerId: provider.id }),
      });
      this.providers.update((items) => items.filter((item) => item.id !== provider.id));
      const next = { ...this.assignments() };
      for (const [channelId, assignment] of Object.entries(next)) {
        if (assignment.providerId === provider.id) delete next[channelId];
      }
      this.assignments.set(next);
      this.providerFeedback.set('Provider disconnected. Its encrypted key has been removed from the active connection record.');
    } catch (error) {
      this.providerFeedback.set(error instanceof Error ? error.message : 'Provider could not be disconnected.');
    } finally {
      this.providerBusy.set(false);
    }
  }

  async discoverModels(provider: ProviderConnection): Promise<void> {
    this.providerFeedback.set('Checking provider and discovering available models…');
    try {
      const body = await this.apiRequest('/api/models', {
        method: 'POST',
        body: JSON.stringify({ providerId: provider.id }),
      });
      const models = Array.isArray(body['models']) ? body['models'] as string[] : [];
      this.availableModels.update((current) => ({ ...current, [provider.id]: models }));
      this.providerFeedback.set(models.length
        ? 'Provider responded. ' + models.length + ' model identifiers discovered.'
        : 'Provider responded, but did not return a model catalogue. Enter its model identifier manually.');
    } catch (error) {
      this.providerFeedback.set(error instanceof Error ? error.message : 'Provider model discovery failed.');
    }
  }

  channelProviderValue(channelId: string): string {
    return this.channelProviderSelections()[channelId] ??
      this.assignments()[channelId]?.providerId ??
      this.providers()[0]?.id ??
      '';
  }

  channelModelValue(channelId: string): string {
    return this.channelModelSelections()[channelId] ??
      this.assignments()[channelId]?.model ??
      this.providers().find((provider) => provider.id === this.channelProviderValue(channelId))?.defaultModel ??
      '';
  }

  setChannelProvider(channelId: string, providerId: string): void {
    this.channelProviderSelections.update((current) => ({ ...current, [channelId]: providerId }));
    const provider = this.providers().find((item) => item.id === providerId);
    if (provider) this.channelModelSelections.update((current) => ({ ...current, [channelId]: provider.defaultModel }));
  }

  setChannelModel(channelId: string, model: string): void {
    this.channelModelSelections.update((current) => ({ ...current, [channelId]: model }));
  }

  async assignChannel(channelId: string): Promise<void> {
    const providerId = this.channelProviderValue(channelId);
    const model = this.channelModelValue(channelId).trim();
    if (!providerId || !model || this.channelBusyId()) {
      this.channelFeedback.set('Choose a connected provider and enter a model identifier.');
      return;
    }
    this.channelBusyId.set(channelId);
    this.channelFeedback.set(null);
    try {
      const body = await this.apiRequest('/api/connections', {
        method: 'POST',
        body: JSON.stringify({ action: 'assign-channel', channelId, providerId, model }),
      });
      const assignment = {
        channelId,
        providerId,
        model,
        status: 'active',
      } as ChannelAssignment;
      this.assignments.update((current) => ({ ...current, [channelId]: assignment }));
      this.channelFeedback.set('Model assigned to ' + channelId + '. Contributions remain proposals until reviewed.');
      void body;
    } catch (error) {
      this.channelFeedback.set(error instanceof Error ? error.message : 'Channel assignment failed.');
    } finally {
      this.channelBusyId.set(null);
    }
  }

  async clearChannel(channelId: string): Promise<void> {
    this.channelBusyId.set(channelId);
    try {
      await this.apiRequest('/api/connections', {
        method: 'POST',
        body: JSON.stringify({ action: 'clear-channel', channelId }),
      });
      this.assignments.update((current) => {
        const next = { ...current };
        delete next[channelId];
        return next;
      });
      this.channelFeedback.set('Channel assignment cleared.');
    } catch (error) {
      this.channelFeedback.set(error instanceof Error ? error.message : 'Channel could not be cleared.');
    } finally {
      this.channelBusyId.set(null);
    }
  }

  setSelectedChannel(value: string): void {
    if (this.channels().some((channel) => channel.id === value)) this.selectedChannel.set(value);
    this.currentContribution.set(null);
    this.contributionError.set(null);
  }

  setContributionGoal(value: string): void { this.contributionGoal.set(value); }
  setContributionContext(value: string): void { this.contributionContext.set(value); }
  setContributionEvidence(value: string): void { this.contributionEvidence.set(value); }

  async runContribution(): Promise<void> {
    if (this.contributionBusy()) return;
    const goal = this.contributionGoal().trim();
    if (goal.length < 8) {
      this.contributionError.set('Describe the objective in at least 8 characters.');
      return;
    }
    this.contributionBusy.set(true);
    this.contributionError.set(null);
    this.currentContribution.set(null);
    try {
      const evidenceRefs = this.contributionEvidence().split(/\r?\n/).map((item) => item.trim()).filter(Boolean).slice(0, 20);
      const body = await this.apiRequest('/api/contribute', {
        method: 'POST',
        body: JSON.stringify({
          channelId: this.selectedChannel(),
          goal,
          context: this.contributionContext(),
          evidenceRefs,
        }),
      });
      const contribution = body['contribution'] as CognitiveContribution;
      if (!contribution?.id || !contribution.result?.summary) throw new Error('The model response was not a valid contribution.');
      this.currentContribution.set(contribution);
      this.contributions.update((items) => [contribution, ...items.filter((item) => item.id !== contribution.id)]);
      this.contributionError.set(null);
      this.contributionGoal.set('');
    } catch (error) {
      this.contributionError.set(error instanceof Error ? error.message : 'The model contribution failed.');
    } finally {
      this.contributionBusy.set(false);
    }
  }

  async saveMemorySuggestion(summary: string, sourceContributionId: string): Promise<void> {
    const key = sourceContributionId + ':' + summary;
    if (this.memoryBusyKey()) return;
    this.memoryBusyKey.set(key);
    this.memoryFeedback.set(null);
    try {
      const body = await this.apiRequest('/api/memories', {
        method: 'POST',
        body: JSON.stringify({
          summary,
          sourceContributionId,
          memoryType: 'semantic',
        }),
      });
      const memory = body['memory'] as WorkspaceMemory;
      if (memory?.id) this.memories.update((items) => [memory, ...items]);
      this.memoryFeedback.set('Memory proposal accepted and recorded.');
    } catch (error) {
      this.memoryFeedback.set(error instanceof Error ? error.message : 'Memory could not be saved.');
    } finally {
      this.memoryBusyKey.set(null);
    }
  }

  isMemoryAccepted(summary: string, sourceContributionId: string): boolean {
    return this.memories().some((memory) => memory.sourceContributionId === sourceContributionId && memory.summary === summary);
  }

  navigate(view: WorkspaceView): void {
    this.activeView.set(view);
    this.requestFeedback.set(null);
  }

  openConnectDialog(): void {
    this.connectDialogOpen.set(true);
  }

  closeConnectDialog(): void {
    this.connectDialogOpen.set(false);
  }

  toggleDeveloperView(): void {
    const nextOpen = !this.developerViewOpen();
    this.developerViewOpen.set(nextOpen);
    this.runnerMessage.set(null);
    if (nextOpen && this.runnerHealthState() === 'unknown') {
      void this.checkRunnerHealth();
    }
    if (!nextOpen) {
      this.lockRunner();
    }
  }

  async checkRunnerHealth(): Promise<void> {
    this.runnerHealthState.set('checking');
    try {
      const response = await fetch('/api/health', { method: 'GET', cache: 'no-store' });
      const body: unknown = await response.json();
      const parsed = runnerHealthSchema.safeParse(body);
      if (!response.ok || !parsed.success || !parsed.data.available) {
        this.runnerHealthState.set('unavailable');
        return;
      }
      this.runnerHealthState.set('available');
    } catch {
      this.runnerHealthState.set('unavailable');
    }
  }

  async unlockRunner(): Promise<void> {
    this.runnerAccessForm.markAllAsTouched();
    if (this.runnerAccessForm.invalid) {
      this.runnerMessage.set('Enter your private operator token. It will remain in this tab only.');
      return;
    }

    if (this.runnerHealthState() !== 'available') {
      await this.checkRunnerHealth();
    }
    if (this.runnerHealthState() !== 'available') {
      this.runnerMessage.set('The private runner is not available on this site right now.');
      return;
    }

    const token = this.runnerAccessForm.controls.token.value.trim();
    if (!token) {
      this.runnerMessage.set('Enter your private operator token.');
      return;
    }

    this.runnerToken.set(token);
    this.runnerAccessForm.reset({ token: '' });
    this.runnerUnlocked.set(true);
    this.runnerMessage.set('Private access is held in memory only. The token is checked when you run a check.');
  }

  lockRunner(): void {
    this.runnerToken.set(null);
    this.runnerUnlocked.set(false);
    this.runnerReviewOpen.set(false);
    this.runnerResult.set(null);
    this.runnerAccessForm.reset({ token: '' });
    this.runnerMessage.set(null);
  }

  setRunnerOperation(value: string): void {
    const parsed = runnerOperationSchema.safeParse(value);
    if (!parsed.success) {
      this.runnerMessage.set('Choose one of the listed checks.');
      return;
    }
    this.runnerOperation.set(parsed.data);
    this.runnerReviewOpen.set(false);
    this.runnerResult.set(null);
    this.runnerMessage.set(null);
  }

  setRunnerBranch(value: string): void {
    const parsed = runnerBranchSchema.safeParse(value);
    if (!parsed.success) {
      this.runnerMessage.set('Choose an available branch.');
      return;
    }
    this.runnerBranch.set(parsed.data);
    this.runnerReviewOpen.set(false);
    this.runnerResult.set(null);
    this.runnerMessage.set(null);
  }

  reviewRunnerOperation(): void {
    const parsed = runnerRequestSchema.safeParse({
      operation: this.runnerOperation(),
      branch: this.runnerBranch(),
    });
    if (!parsed.success) {
      this.runnerMessage.set('This check request did not pass validation.');
      return;
    }
    this.runnerMessage.set(null);
    this.runnerResult.set(null);
    this.runnerReviewOpen.set(true);
  }

  cancelRunnerReview(): void {
    this.runnerReviewOpen.set(false);
    this.runnerMessage.set(null);
  }

  async runApprovedCheck(): Promise<void> {
    const token = this.runnerToken();
    const request = runnerRequestSchema.safeParse({
      operation: this.runnerOperation(),
      branch: this.runnerBranch(),
    });
    if (!token || !request.success || this.runnerBusy()) {
      this.runnerMessage.set('Lock the runner and review a valid check before running it.');
      return;
    }

    this.runnerBusy.set(true);
    this.runnerMessage.set('Creating a fresh sandbox and installing dependencies…');
    this.runnerResult.set(null);

    try {
      const response = await fetch('/api/execute', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + token,
        },
        body: JSON.stringify(request.data),
      });

      const body: unknown = await response.json().catch(() => null);
      if (response.status === 401) {
        this.lockRunner();
        this.runnerMessage.set('Access was not recognised. Enter the private operator token again.');
        return;
      }

      if (!response.ok) {
        const message =
          typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
            ? body.error
            : 'The runner could not complete this request.';
        this.runnerMessage.set(message);
        this.runnerReviewOpen.set(false);
        return;
      }

      const parsed = runnerExecutionResultSchema.safeParse(body);
      if (!parsed.success) {
        this.runnerMessage.set('The runner returned an unexpected response. No successful result is being claimed.');
        this.runnerReviewOpen.set(false);
        return;
      }

      this.runnerResult.set(parsed.data);
      this.runnerReviewOpen.set(false);
      this.runnerMessage.set(
        parsed.data.networkDisabled && parsed.data.sandboxDisposed
          ? 'Check finished. Network lockdown and sandbox cleanup were confirmed.'
          : 'The check did not meet all isolation and cleanup requirements. Treat this result as incomplete.',
      );
    } catch {
      this.runnerMessage.set('The runner could not be reached. No successful result is being claimed.');
    } finally {
      this.runnerBusy.set(false);
    }
  }

  reviewRequest(): void {
    this.requestFeedback.set(null);
    this.requestForm.markAllAsTouched();

    if (this.requestForm.invalid) {
      this.requestFeedback.set(
        'Describe the outcome in at least 12 characters. Do not enter passwords or access tokens.',
      );
      return;
    }

    const parsed = workRequestDraftSchema.safeParse(this.requestForm.getRawValue());

    if (!parsed.success) {
      this.requestFeedback.set(
        'This request could not be validated. Review the description and try again.',
      );
      return;
    }

    this.requestDraft.set(parsed.data);
    this.requestFeedback.set(
      'Draft created in this tab only. It has not been sent to a worker or executed.',
    );
  }

  clearDraft(): void {
    this.requestDraft.set(null);
    this.requestFeedback.set(null);
    this.requestForm.reset({
      summary: '',
      intent: 'inspect',
    });
  }

  get summaryLength(): number {
    return this.requestForm.controls.summary.value.length;
  }
}
