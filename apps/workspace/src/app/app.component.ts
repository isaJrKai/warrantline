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

export type WorkspaceView =
  | 'overview'
  | 'projects'
  | 'work'
  | 'approvals'
  | 'evidence'
  | 'settings';

const VIEW_TITLES: Record<WorkspaceView, string> = {
  overview: 'Workspace',
  projects: 'Projects',
  work: 'Work',
  approvals: 'Approvals',
  evidence: 'Evidence',
  settings: 'Settings',
};

const VIEW_DESCRIPTIONS: Record<WorkspaceView, string> = {
  overview: 'Describe the outcome. Review the plan. Stay in control.',
  projects: 'Choose which repositories Warrantline is allowed to inspect.',
  work: 'Follow work from request to independently checked result.',
  approvals: 'Review each permission request before an operation can proceed.',
  evidence: 'See what actually happened and how each result was verified.',
  settings: 'Manage workspace preferences and connection boundaries.',
};

@Component({
  selector: 'wl-root',
  standalone: true,
  imports: [ReactiveFormsModule],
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
