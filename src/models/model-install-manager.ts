import {
  catalogModelSupportsLanguage,
  type DictationLanguage,
  dictationLanguageLabel,
  languageSupportIncludes,
} from '../language/dictation-language';
import type { PluginSettings } from '../settings/plugin-settings';
import type { PluginLogger } from '../shared/plugin-logger';
import type {
  CompiledAdapterInfo,
  CompiledRuntimeInfo,
  ModelInstallUpdateEvent,
  ModelProbeResultEvent,
  SidecarEvent,
  SystemInfoEvent,
} from '../sidecar/protocol';
import type { SidecarConnection } from '../sidecar/sidecar-connection';
import { localizeSidecarEvent } from '../sidecar/sidecar-event-localization';
import {
  SidecarLifecycleConflictError,
  type SidecarLifecycleGate,
  type SidecarLifecycleLease,
} from '../sidecar/sidecar-lifecycle-gate';
import { resolveEngineCapabilities } from './capability-view';
import { validateExternalModelFilePath } from './external-model-file';
import {
  type CatalogModelSelection,
  type ExternalFileModelSelection,
  type InstalledModelRecord,
  type ModelCatalogRecord,
  type ModelFamilyId,
  type ModelInstallUpdateRecord,
  type ModelStoreRecord,
  type ModelTask,
  matchesModelTriple,
  type SelectedModel,
  type SelectedModelCapabilities,
  selectedModelEquals,
} from './model-management-types';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type InstallPhase = 'canceling' | 'cancelStuck' | 'installing';

export interface ActiveInstallInfo {
  installUpdate: ModelInstallUpdateRecord;
  lastError: string | null;
  phase: InstallPhase;
}

export interface FailedInstallInfo {
  artifactIds: string[] | null;
  failureId: string;
  /**
   * Why the install stopped, as reported by the sidecar or the throwing call.
   * `null` when nothing usable was reported. Surfaced verbatim so the user sees
   * "connection reset" instead of a generic retry prompt that says nothing.
   */
  message: string | null;
  selection: CatalogModelSelection;
}

export type ModelSelectionResult = ModelProbeResultEvent & {
  committed: boolean;
};

export class ModelInstallCancelledError extends Error {
  constructor() {
    super('The model download was cancelled.');
    this.name = 'ModelInstallCancelledError';
  }
}

type LoadStatus = 'error' | 'loading' | 'ready';

export interface ModelManagerState {
  activeInstall: ActiveInstallInfo | null;
  capabilityLoadError?: string | null;
  catalog: ModelCatalogRecord;
  compiledAdapters: CompiledAdapterInfo[];
  compiledRuntimes: CompiledRuntimeInfo[];
  failedInstall: FailedInstallInfo | null;
  installedModels: InstalledModelRecord[];
  installRequestPending: boolean;
  loadError: string | null;
  loadStatus: LoadStatus;
  modelStore: ModelStoreRecord;
  selectedModel: SelectedModel | null;
  selectedModelCapabilities: SelectedModelCapabilities;
  selectedTtsModel: SelectedModel | null;
  selectedTtsModelCapabilities: SelectedModelCapabilities;
  selectedTranslationModel?: SelectedModel | null;
}

interface ModelInstallManagerDependencies {
  commitSettingsIf: (
    condition: (settings: Readonly<PluginSettings>) => boolean,
    createNextSettings: (settings: Readonly<PluginSettings>) => PluginSettings,
  ) => Promise<boolean>;
  getSettings: () => PluginSettings;
  logger?: PluginLogger;
  sidecarConnection: Pick<
    SidecarConnection,
    | 'cancelModelInstall'
    | 'getModelStore'
    | 'getSystemInfo'
    | 'installModel'
    | 'listInstalledModels'
    | 'listModelCatalog'
    | 'probeModelSelection'
    | 'removeModel'
    | 'shutdown'
    | 'subscribe'
    | 'subscribeProcessStop'
  >;
  sidecarLifecycleGate: Pick<SidecarLifecycleGate, 'acquireMutation' | 'runMutation'>;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

export function isTerminalInstallState(state: ModelInstallUpdateRecord['state']): boolean {
  return state === 'cancelled' || state === 'completed' || state === 'failed';
}

export function isCancellingPhase(phase: InstallPhase): boolean {
  return phase === 'canceling' || phase === 'cancelStuck';
}

export function createInstallLifecycleLogMessage(
  installUpdate: ModelInstallUpdateRecord,
): string | null {
  const installLabel = `${installUpdate.modelId} (${installUpdate.installId})`;

  switch (installUpdate.state) {
    case 'downloading':
      return `install ${installLabel}: download started`;
    case 'completed':
      return `install ${installLabel}: completed`;
    case 'cancelled':
      return `install ${installLabel}: cancelled`;
    case 'failed':
    case 'probing':
    case 'queued':
    case 'verifying':
      return null;
  }
}

export function createInstallId(): string {
  return `install-${Date.now()}-${Math.round(Math.random() * 1_000_000)}`;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

const CANCEL_STUCK_TIMEOUT_MS = 30_000;

type CapabilityTask = Exclude<ModelTask, 'translation'>;
type SelectionGenerations = Record<ModelTask, number>;

function createSelectionGenerations(): SelectionGenerations {
  return { stt: 0, translation: 0, tts: 0 };
}

const DEFAULT_MODEL_TASKS: Partial<Record<ModelFamilyId, ModelTask>> = {
  firefox_translations: 'translation',
  pocket_tts: 'tts',
  supertonic: 'tts',
  tencent_hy_mt: 'translation',
};

const EMPTY_CATALOG: ModelCatalogRecord = {
  catalogVersion: 0,
  collections: [],
  families: [],
  models: [],
};

const EMPTY_MODEL_STORE: ModelStoreRecord = {
  overridePath: null,
  path: '',
  usingDefaultPath: true,
};

function createModelStoreOverridePayload(modelStorePathOverride: string | undefined): {
  modelStorePathOverride?: string;
} {
  return modelStorePathOverride !== undefined && modelStorePathOverride.length > 0
    ? { modelStorePathOverride }
    : {};
}

function createProbeFailureMessage(probeResult: ModelProbeResultEvent): string {
  return probeResult.details
    ? `${probeResult.message} (${probeResult.details})`
    : probeResult.message;
}

function copyCatalogSelection(selection: CatalogModelSelection): CatalogModelSelection {
  return { ...selection };
}

function selectionFromInstallUpdate(update: ModelInstallUpdateRecord): CatalogModelSelection {
  return {
    familyId: update.familyId,
    kind: 'catalog_model',
    modelId: update.modelId,
    runtimeId: update.runtimeId,
  };
}

interface InstallRequest {
  artifactIds: string[] | null;
  installId: string;
  selection: CatalogModelSelection;
}

interface InstallWaiter extends InstallRequest {
  reject: (error: Error) => void;
  resolve: () => void;
}

interface ReplacementInstall {
  lease: SidecarLifecycleLease;
  lifecycleGeneration: number;
  phase: 'installing' | 'stopping' | 'unconfirmed' | 'reconciling';
  stopConfirmed: boolean;
  request: InstallRequest;
  unsubscribe: () => void;
}

interface InstallRefresh {
  completed: CatalogModelSelection | null;
  expectedInstallGeneration: number;
  expectedLifecycleGeneration: number;
  expectedSelectionGenerations: SelectionGenerations;
  reconcileFailure: FailedInstallInfo | null;
}

interface SelectionAttemptState {
  committed: boolean;
  detachedAuthoritativeSelection: boolean;
  probeGeneration: number;
  probeRejected: boolean;
  probeResultHandled: boolean;
  retriedAfterStaleInit: boolean;
}

function createFailedInstall(request: InstallRequest, message: unknown): FailedInstallInfo {
  return {
    artifactIds: request.artifactIds === null ? null : [...request.artifactIds],
    failureId: request.installId,
    message: normalizeFailureMessage(message),
    selection: copyCatalogSelection(request.selection),
  };
}

function normalizeFailureMessage(message: unknown): string | null {
  const text =
    message instanceof Error ? message.message : typeof message === 'string' ? message : '';
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function copyFailedInstall(failedInstall: FailedInstallInfo): FailedInstallInfo {
  return {
    artifactIds: failedInstall.artifactIds === null ? null : [...failedInstall.artifactIds],
    failureId: failedInstall.failureId,
    message: failedInstall.message,
    selection: copyCatalogSelection(failedInstall.selection),
  };
}

function restoreInstallRequest(failedInstall: FailedInstallInfo): InstallRequest {
  return {
    artifactIds: failedInstall.artifactIds === null ? null : [...failedInstall.artifactIds],
    installId: failedInstall.failureId,
    selection: copyCatalogSelection(failedInstall.selection),
  };
}

// ---------------------------------------------------------------------------
// ModelInstallManager
// ---------------------------------------------------------------------------

export class ModelInstallManager {
  private activeSelectionCounts: SelectionGenerations = createSelectionGenerations();
  private activeInstall: ActiveInstallInfo | null = null;
  private cancelStuckTimer: number | null = null;
  private capabilityLoadError: string | null = null;
  private catalog: ModelCatalogRecord = EMPTY_CATALOG;
  private compiledAdapters: CompiledAdapterInfo[] = [];
  private compiledRuntimes: CompiledRuntimeInfo[] = [];
  private currentInstallRequest: InstallRequest | null = null;
  private failedInstall: FailedInstallInfo | null = null;
  private initGeneration = 0;
  private initPromise: Promise<void> | null = null;
  private storeChangeInProgress = false;
  private installGeneration = 0;
  private readonly installWaiters = new Map<string, InstallWaiter>();
  private installedModels: InstalledModelRecord[] = [];
  private lastLoggedInstallStateKey: string | null = null;
  private lifecycleGeneration = 0;
  private readonly listeners = new Set<() => void>();
  private loadError: string | null = null;
  private loadStatus: LoadStatus = 'loading';
  private modelStore: ModelStoreRecord = EMPTY_MODEL_STORE;
  private probeGenerations: Record<CapabilityTask, number> = { stt: 0, tts: 0 };
  private releaseSidecarSubscription: (() => void) | null = null;
  private replacementInstall: ReplacementInstall | null = null;
  private selectedModelCapabilities: SelectedModelCapabilities = { status: 'none' };
  private selectionGenerations: SelectionGenerations = createSelectionGenerations();
  private selectedTtsModelCapabilities: SelectedModelCapabilities = { status: 'none' };

  constructor(private readonly deps: ModelInstallManagerDependencies) {}

  async changeModelStore(path: string): Promise<void> {
    const nextPath = path.trim();
    if (nextPath === this.deps.getSettings().modelStorePathOverride) return;

    await this.deps.sidecarLifecycleGate.runMutation(async () => {
      if (
        this.currentInstallRequest !== null ||
        this.activeInstall !== null ||
        this.replacementInstall !== null ||
        Object.values(this.activeSelectionCounts).some((count) => count > 0)
      ) {
        throw new SidecarLifecycleConflictError('mutation', 'use');
      }
      this.storeChangeInProgress = true;
      let retryOldStoreAt: number | null = null;
      try {
        const startLifecycle = this.lifecycleGeneration;
        const oldPath = this.deps.getSettings().modelStorePathOverride;
        const override = createModelStoreOverridePayload(nextPath).modelStorePathOverride;
        const [installed, modelStore] = await Promise.all([
          this.deps.sidecarConnection.listInstalledModels(override),
          this.deps.sidecarConnection.getModelStore(override),
        ]);
        if (this.lifecycleGeneration !== startLifecycle)
          throw new Error('The model manager closed before the store change completed.');

        const previous = {
          installedModels: this.installedModels,
          modelStore: this.modelStore,
          loadStatus: this.loadStatus,
          loadError: this.loadError,
          selectedModelCapabilities: this.selectedModelCapabilities,
          selectedTtsModelCapabilities: this.selectedTtsModelCapabilities,
        };

        this.initGeneration += 1;
        this.initPromise = null;
        this.lifecycleGeneration += 1;
        const switchLifecycle = this.lifecycleGeneration;
        this.installGeneration += 1;
        this.selectionGenerations.stt += 1;
        this.selectionGenerations.tts += 1;
        this.selectionGenerations.translation += 1;
        this.probeGenerations.stt += 1;
        this.probeGenerations.tts += 1;
        this.installedModels = [];
        this.loadStatus = 'loading';
        this.loadError = null;
        const current = this.deps.getSettings();
        if (current.selectedModel?.kind === 'catalog_model')
          this.selectedModelCapabilities = { selection: current.selectedModel, status: 'pending' };
        if (current.selectedTtsModel?.kind === 'catalog_model')
          this.selectedTtsModelCapabilities = {
            selection: current.selectedTtsModel,
            status: 'pending',
          };
        this.notify();

        try {
          const committed = await this.deps.commitSettingsIf(
            (settings) =>
              settings.modelStorePathOverride === oldPath &&
              this.lifecycleGeneration === switchLifecycle,
            (settings) => ({
              ...settings,
              modelStorePathOverride: nextPath,
              selectedModelCapabilitiesSnapshot:
                settings.selectedModel?.kind === 'catalog_model'
                  ? null
                  : settings.selectedModelCapabilitiesSnapshot,
              selectedTtsModelCapabilitiesSnapshot:
                settings.selectedTtsModel?.kind === 'catalog_model'
                  ? null
                  : settings.selectedTtsModelCapabilitiesSnapshot,
            }),
          );
          if (!committed)
            throw new Error('The model store changed while this operation was pending.');
        } catch (error) {
          if (this.lifecycleGeneration !== switchLifecycle) throw error;
          if (this.deps.getSettings().modelStorePathOverride === oldPath) {
            this.installedModels = previous.installedModels;
            this.modelStore = previous.modelStore;
            this.loadStatus = previous.loadStatus;
            this.loadError = previous.loadError;
            this.selectedModelCapabilities = previous.selectedModelCapabilities;
            this.selectedTtsModelCapabilities = previous.selectedTtsModelCapabilities;
            if (
              previous.loadStatus === 'loading' ||
              previous.selectedModelCapabilities.status === 'pending' ||
              previous.selectedTtsModelCapabilities.status === 'pending'
            ) {
              retryOldStoreAt = switchLifecycle;
            }
          } else {
            this.modelStore = {
              overridePath: this.deps.getSettings().modelStorePathOverride || null,
              path: this.deps.getSettings().modelStorePathOverride,
              usingDefaultPath: this.deps.getSettings().modelStorePathOverride.length === 0,
            };
            this.loadStatus = 'error';
            this.loadError = error instanceof Error ? error.message : String(error);
          }
          this.notify();
          throw error;
        }
        if (this.lifecycleGeneration !== switchLifecycle)
          throw new Error('The model manager closed before the store change completed.');
        this.installedModels = installed.models;
        this.modelStore = modelStore;
        this.loadStatus = 'ready';
        this.notify();
        if (this.lifecycleGeneration !== switchLifecycle)
          throw new Error('The model manager closed before the store change completed.');

        const selected = this.deps.getSettings();
        const switchInit = this.initGeneration;
        const switchSelections = { ...this.selectionGenerations };
        if (selected.selectedModel?.kind === 'catalog_model')
          await this.refreshSelectedCapabilities(
            selected.selectedModel,
            'stt',
            switchInit,
            switchSelections.stt,
          );
        if (this.lifecycleGeneration !== switchLifecycle || this.initGeneration !== switchInit)
          throw new Error('The model manager closed before the store change completed.');
        if (selected.selectedTtsModel?.kind === 'catalog_model')
          await this.refreshSelectedCapabilities(
            selected.selectedTtsModel,
            'tts',
            switchInit,
            switchSelections.tts,
          );
      } finally {
        this.storeChangeInProgress = false;
        if (retryOldStoreAt !== null && this.lifecycleGeneration === retryOldStoreAt)
          void this.init();
      }
    });
  }

  // -----------------------------------------------------------------------
  // Lifecycle
  // -----------------------------------------------------------------------

  init(): Promise<void> {
    if (this.storeChangeInProgress) return Promise.resolve();
    if (this.initPromise !== null) return this.initPromise;

    const generation = ++this.initGeneration;
    const wasLoading = this.loadStatus === 'loading';
    this.loadStatus = 'loading';
    this.loadError = null;
    this.capabilityLoadError = null;

    const promise = this.runInit(generation);
    this.initPromise = promise;
    if (!wasLoading) this.notify();
    void promise.then(
      () => {
        if (this.initPromise === promise) this.initPromise = null;
      },
      () => {
        if (this.initPromise === promise) this.initPromise = null;
      },
    );
    return promise;
  }

  private async runInit(generation: number): Promise<void> {
    const expectedSelectionGenerations = { ...this.selectionGenerations };
    // Wire up the sidecar event listener before fetching so we don't miss
    // install events that arrive during the init fetch.
    if (this.releaseSidecarSubscription === null) {
      this.releaseSidecarSubscription = this.deps.sidecarConnection.subscribe((event) => {
        this.handleSidecarEvent(event);
      });
    }

    try {
      const settings = this.deps.getSettings();
      const overridePayload = createModelStoreOverridePayload(settings.modelStorePathOverride);

      const [catalogEvent, installedEvent, modelStoreEvent, capabilityResult] = await Promise.all([
        this.deps.sidecarConnection.listModelCatalog(),
        this.deps.sidecarConnection.listInstalledModels(overridePayload.modelStorePathOverride),
        this.deps.sidecarConnection.getModelStore(overridePayload.modelStorePathOverride),
        this.fetchSystemInfo(),
      ]);

      if (generation !== this.initGeneration) return;
      this.catalog = catalogEvent;
      this.installedModels = installedEvent.models;
      this.modelStore = modelStoreEvent;
      this.compiledRuntimes = capabilityResult.systemInfo?.compiledRuntimes ?? [];
      this.compiledAdapters = capabilityResult.systemInfo?.compiledAdapters ?? [];
      this.capabilityLoadError = capabilityResult.error;
      this.loadStatus = 'ready';
      this.loadError = null;
    } catch (error) {
      if (generation !== this.initGeneration) return;
      this.loadStatus = 'error';
      this.loadError = error instanceof Error ? error.message : String(error);
      this.installedModels = [];
      const settings = this.deps.getSettings();
      if (
        settings.selectedModel?.kind === 'catalog_model' &&
        expectedSelectionGenerations.stt === this.selectionGenerations.stt
      ) {
        this.selectedModelCapabilities = {
          selection: settings.selectedModel,
          reason: 'probe_failed',
          status: 'unavailable',
        };
      }
      if (
        settings.selectedTtsModel?.kind === 'catalog_model' &&
        expectedSelectionGenerations.tts === this.selectionGenerations.tts
      ) {
        this.selectedTtsModelCapabilities = {
          selection: settings.selectedTtsModel,
          reason: 'probe_failed',
          status: 'unavailable',
        };
      }
      this.notify();
      return;
    }

    if (generation !== this.initGeneration) return;
    const persistedSelection = this.deps.getSettings().selectedModel;
    if (
      persistedSelection !== null &&
      expectedSelectionGenerations.stt === this.selectionGenerations.stt
    ) {
      const snapshot = this.deps.getSettings().selectedModelCapabilitiesSnapshot;
      if (
        snapshot !== null &&
        selectedModelEquals(snapshot.selection, persistedSelection) &&
        (persistedSelection.kind === 'external_file' ||
          snapshot.modelStorePathOverride === this.deps.getSettings().modelStorePathOverride)
      ) {
        // Trust the snapshot's successful probe instead of loading the model on
        // every startup (issue #195), but refresh its capability metadata from
        // the running sidecar. Adapter capabilities can evolve across releases
        // without making the already-probed model selection invalid.
        const currentCapabilities = resolveEngineCapabilities(
          this.compiledRuntimes,
          this.compiledAdapters,
          persistedSelection.runtimeId,
          persistedSelection.familyId,
        );
        const refreshedCapabilities =
          currentCapabilities === null
            ? snapshot.capabilities
            : {
                ...currentCapabilities,
                family: {
                  ...currentCapabilities.family,
                  supportedLanguages: snapshot.capabilities.family.supportedLanguages,
                  supportsLanguageSelection: snapshot.capabilities.family.supportsLanguageSelection,
                  supportsAutomaticLanguageDetection:
                    snapshot.capabilities.family.supportsAutomaticLanguageDetection,
                },
              };
        this.selectedModelCapabilities = {
          capabilities: refreshedCapabilities,
          selection: persistedSelection,
          status: 'ready',
        };
      } else {
        this.selectedModelCapabilities = { selection: persistedSelection, status: 'pending' };
        void this.refreshSelectedCapabilities(
          persistedSelection,
          'stt',
          generation,
          expectedSelectionGenerations.stt,
        );
      }
    }

    if (generation !== this.initGeneration) return;
    const persistedTtsSelection = this.deps.getSettings().selectedTtsModel;
    if (
      persistedTtsSelection !== null &&
      expectedSelectionGenerations.tts === this.selectionGenerations.tts
    ) {
      const snapshot = this.deps.getSettings().selectedTtsModelCapabilitiesSnapshot;
      if (
        snapshot !== null &&
        selectedModelEquals(snapshot.selection, persistedTtsSelection) &&
        (persistedTtsSelection.kind === 'external_file' ||
          snapshot.modelStorePathOverride === this.deps.getSettings().modelStorePathOverride)
      ) {
        this.selectedTtsModelCapabilities = {
          capabilities: snapshot.capabilities,
          selection: persistedTtsSelection,
          status: 'ready',
        };
      } else {
        this.selectedTtsModelCapabilities = {
          selection: persistedTtsSelection,
          status: 'pending',
        };
        void this.refreshSelectedCapabilities(
          persistedTtsSelection,
          'tts',
          generation,
          expectedSelectionGenerations.tts,
        );
      }
    }

    if (generation === this.initGeneration) this.notify();
  }

  dispose(): void {
    this.initGeneration += 1;
    this.initPromise = null;
    this.lifecycleGeneration += 1;
    this.selectionGenerations.stt += 1;
    this.selectionGenerations.translation += 1;
    this.selectionGenerations.tts += 1;
    this.probeGenerations.stt += 1;
    this.probeGenerations.tts += 1;
    if (this.cancelStuckTimer !== null) {
      window.clearTimeout(this.cancelStuckTimer);
      this.cancelStuckTimer = null;
    }

    if (this.releaseSidecarSubscription !== null) {
      this.releaseSidecarSubscription();
      this.releaseSidecarSubscription = null;
    }

    this.activeInstall = null;
    this.currentInstallRequest = null;
    this.failedInstall = null;
    for (const waiter of this.installWaiters.values()) {
      waiter.reject(new Error('The model manager closed before the download finished.'));
    }
    this.installWaiters.clear();
    this.listeners.clear();
  }

  // -----------------------------------------------------------------------
  // Subscriptions
  // -----------------------------------------------------------------------

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // -----------------------------------------------------------------------
  // State snapshot
  // -----------------------------------------------------------------------

  getState(): Readonly<ModelManagerState> {
    return {
      activeInstall: this.activeInstall,
      capabilityLoadError: this.capabilityLoadError,
      catalog: this.catalog,
      compiledAdapters: this.compiledAdapters,
      compiledRuntimes: this.compiledRuntimes,
      failedInstall: this.failedInstall === null ? null : copyFailedInstall(this.failedInstall),
      installedModels: this.installedModels,
      installRequestPending:
        this.currentInstallRequest !== null || this.replacementInstall !== null,
      loadError: this.loadError,
      loadStatus: this.loadStatus,
      modelStore: this.modelStore,
      selectedModel: this.deps.getSettings().selectedModel,
      selectedModelCapabilities: this.selectedModelCapabilities,
      selectedTtsModel: this.deps.getSettings().selectedTtsModel,
      selectedTtsModelCapabilities: this.selectedTtsModelCapabilities,
      selectedTranslationModel: this.deps.getSettings().selectedTranslationModel,
    };
  }

  getDictationLanguage(): DictationLanguage {
    return this.deps.getSettings().dictationLanguage;
  }

  // -----------------------------------------------------------------------
  // Install operations
  // -----------------------------------------------------------------------

  async install(
    selection: CatalogModelSelection,
    artifactIds?: string[],
  ): Promise<ModelInstallUpdateEvent> {
    return this.startInstall({
      artifactIds: artifactIds === undefined ? null : [...artifactIds],
      installId: createInstallId(),
      selection: copyCatalogSelection(selection),
    });
  }

  installAndWait(selection: CatalogModelSelection, artifactIds?: string[]): Promise<void> {
    const request: InstallRequest = {
      artifactIds: artifactIds === undefined ? null : [...artifactIds],
      installId: createInstallId(),
      selection: copyCatalogSelection(selection),
    };
    return new Promise((resolve, reject) => {
      this.installWaiters.set(request.installId, { ...request, reject, resolve });
      void this.startInstall(request).catch((error: unknown) => {
        this.installWaiters.delete(request.installId);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  async reinstall(selection: CatalogModelSelection): Promise<ModelInstallUpdateEvent> {
    const model = this.catalog.models.find((candidate) =>
      matchesModelTriple(candidate, selection.runtimeId, selection.familyId, selection.modelId),
    );
    const installed = this.installedModels.some((candidate) =>
      matchesModelTriple(candidate, selection.runtimeId, selection.familyId, selection.modelId),
    );
    if (model?.task !== 'stt' || !installed) {
      throw new Error('Only an installed speech-to-text model can be reinstalled.');
    }

    return this.install(selection);
  }

  private async startInstall(request: InstallRequest): Promise<ModelInstallUpdateEvent> {
    if (this.storeChangeInProgress) throw new Error('The model store is being changed.');
    if (
      this.activeInstall !== null ||
      this.currentInstallRequest !== null ||
      this.replacementInstall !== null
    ) {
      throw new Error('Another model is already being installed.');
    }
    const model = this.catalog.models.find((candidate) =>
      matchesModelTriple(
        candidate,
        request.selection.runtimeId,
        request.selection.familyId,
        request.selection.modelId,
      ),
    );
    const language = this.getDictationLanguage();
    if (model?.task === 'stt' && !catalogModelSupportsLanguage(model, language)) {
      throw incompatibleLanguageError(model.displayName, language);
    }
    let replacement: ReplacementInstall | null = null;
    if (
      model?.task === 'stt' &&
      this.installedModels.some((installed) =>
        matchesModelTriple(
          installed,
          request.selection.runtimeId,
          request.selection.familyId,
          request.selection.modelId,
        ),
      )
    ) {
      replacement = this.beginReplacementInstall(request);
    }

    this.installGeneration += 1;
    this.currentInstallRequest = request;
    this.failedInstall = null;
    this.notify();

    this.deps.logger?.debug(
      'model',
      `initiating install for ${request.selection.runtimeId}:${request.selection.familyId}:${request.selection.modelId}`,
    );
    try {
      return await this.deps.sidecarConnection.installModel({
        familyId: request.selection.familyId,
        installId: request.installId,
        ...(request.artifactIds === null ? {} : { artifactIds: [...request.artifactIds] }),
        modelId: request.selection.modelId,
        runtimeId: request.selection.runtimeId,
        ...createModelStoreOverridePayload(this.deps.getSettings().modelStorePathOverride),
      });
    } catch (error) {
      if (replacement !== null && replacement.phase !== 'reconciling') {
        await this.stopReplacementInstall(request.installId);
      }
      if (this.currentInstallRequest?.installId === request.installId) {
        this.currentInstallRequest = null;
        this.clearActiveInstall(request.installId);
        this.failedInstall = createFailedInstall(request, error);
        this.notify();
      }
      this.deps.logger?.warn(
        'model',
        `install ${request.selection.modelId} (${request.installId}) failed before progress`,
        error,
      );
      throw error;
    }
  }

  async retryFailedInstall(expectedFailureId: string): Promise<ModelInstallUpdateEvent | null> {
    const failure = this.failedInstall;
    if (failure === null || failure.failureId !== expectedFailureId) {
      return null;
    }

    return this.install(
      copyCatalogSelection(failure.selection),
      failure.artifactIds === null ? undefined : [...failure.artifactIds],
    );
  }

  dismissFailedInstall(expectedFailureId: string): void {
    if (this.failedInstall?.failureId !== expectedFailureId) {
      return;
    }

    this.failedInstall = null;
    this.notify();
  }

  async cancel(): Promise<void> {
    const current = this.activeInstall;

    if (current === null || current.phase !== 'installing') {
      return;
    }

    // Clear any lingering timer from a prior cancel attempt.
    if (this.cancelStuckTimer !== null) {
      window.clearTimeout(this.cancelStuckTimer);
      this.cancelStuckTimer = null;
    }

    this.activeInstall = { ...current, phase: 'canceling' };
    this.notify();

    try {
      this.deps.sidecarConnection.cancelModelInstall(current.installUpdate.installId);
    } catch (error) {
      // If the cancel command itself failed and we are still tracking the same
      // install, revert to 'installing' so the user can retry.
      if (
        this.activeInstall !== null &&
        this.activeInstall.installUpdate.installId === current.installUpdate.installId
      ) {
        this.activeInstall = {
          ...this.activeInstall,
          lastError: error instanceof Error ? error.message : String(error),
          phase: 'installing',
        };
        this.notify();
      }

      throw error;
    }

    // Start the cancel-stuck timeout.
    const cancelledInstallId = current.installUpdate.installId;
    this.cancelStuckTimer = window.setTimeout(() => {
      if (
        this.activeInstall !== null &&
        this.activeInstall.installUpdate.installId === cancelledInstallId &&
        this.activeInstall.phase === 'canceling'
      ) {
        this.deps.logger?.warn(
          'model',
          `cancel appears stuck for ${cancelledInstallId}, transitioning to cancelStuck`,
        );
        this.activeInstall = { ...this.activeInstall, phase: 'cancelStuck' };
        this.notify();
      }
    }, CANCEL_STUCK_TIMEOUT_MS);
  }

  async dismissCancelStuck(): Promise<void> {
    if (this.activeInstall === null || this.activeInstall.phase !== 'cancelStuck') {
      return;
    }
    const dismissedInstallId = this.activeInstall.installUpdate.installId;
    const replacing = this.replacementInstall?.request.installId === dismissedInstallId;
    if (replacing) {
      await this.stopReplacementInstall(dismissedInstallId);
      this.rejectInstallWaiter(dismissedInstallId, new ModelInstallCancelledError());
    } else {
      // A terminal event can be lost after the installer has promoted files.
      const overridePayload = createModelStoreOverridePayload(
        this.deps.getSettings().modelStorePathOverride,
      );
      const installedEvent = await this.deps.sidecarConnection.listInstalledModels(
        overridePayload.modelStorePathOverride,
      );
      this.installedModels = installedEvent.models;
    }

    // Clear the stuck timer if it is somehow still pending.
    if (this.cancelStuckTimer !== null) {
      window.clearTimeout(this.cancelStuckTimer);
      this.cancelStuckTimer = null;
    }

    this.activeInstall = null;
    if (this.currentInstallRequest?.installId === dismissedInstallId) {
      this.currentInstallRequest = null;
    }
    this.notify();
  }

  // -----------------------------------------------------------------------
  // Selection operations (independent of install state)
  // -----------------------------------------------------------------------

  async select(selection: SelectedModel): Promise<ModelSelectionResult> {
    if (this.storeChangeInProgress) throw new Error('The model store is being changed.');
    const task = this.selectionTask(selection);
    const expectedLifecycleGeneration = this.lifecycleGeneration;
    const expectedSelectionGeneration = ++this.selectionGenerations[task];
    const expectedInitGeneration = this.initGeneration;
    this.activeSelectionCounts[task] += 1;
    try {
      return await this.selectWithGuard(
        selection,
        task,
        expectedLifecycleGeneration,
        expectedInitGeneration,
        expectedSelectionGeneration,
        () =>
          this.lifecycleGeneration === expectedLifecycleGeneration &&
          this.selectionGenerations[task] === expectedSelectionGeneration,
      );
    } finally {
      this.activeSelectionCounts[task] -= 1;
    }
  }

  private async detachAuthoritativeCapabilitySnapshot(
    selection: SelectedModel,
    task: CapabilityTask,
    expectedSelectionGeneration: number,
    canCommit: (settings: Readonly<PluginSettings>) => boolean,
  ): Promise<boolean> {
    const settings = this.deps.getSettings();
    const current = task === 'tts' ? settings.selectedTtsModel : settings.selectedModel;
    if (current === null || !selectedModelEquals(current, selection)) return false;

    if (this.selectionGenerations[task] === expectedSelectionGeneration) {
      this.setCapabilities(task, { selection, status: 'pending' });
      this.notify();
    }
    await this.deps.commitSettingsIf(
      (currentSettings) => {
        const currentSelection =
          task === 'tts' ? currentSettings.selectedTtsModel : currentSettings.selectedModel;
        return (
          canCommit(currentSettings) &&
          currentSelection !== null &&
          selectedModelEquals(currentSelection, selection)
        );
      },
      (currentSettings) => ({
        ...currentSettings,
        ...(task === 'tts'
          ? { selectedTtsModelCapabilitiesSnapshot: null }
          : { selectedModelCapabilitiesSnapshot: null }),
      }),
    );
    return true;
  }

  private async selectWithGuard(
    selection: SelectedModel,
    task: ModelTask,
    expectedLifecycleGeneration: number,
    expectedInitGeneration: number,
    expectedSelectionGeneration: number,
    canCommit: (settings: Readonly<PluginSettings>) => boolean,
    canApplyCapabilities: (settings: Readonly<PluginSettings>) => boolean = canCommit,
  ): Promise<ModelSelectionResult> {
    const attemptState: SelectionAttemptState = {
      committed: false,
      detachedAuthoritativeSelection: false,
      probeGeneration: 0,
      probeRejected: false,
      probeResultHandled: false,
      retriedAfterStaleInit: false,
    };
    try {
      return await this.selectWithGuardAttempt(
        selection,
        task,
        expectedInitGeneration,
        expectedSelectionGeneration,
        canCommit,
        canApplyCapabilities,
        attemptState,
      );
    } catch (error) {
      if (!attemptState.committed && !attemptState.retriedAfterStaleInit) {
        if (attemptState.detachedAuthoritativeSelection) {
          if (attemptState.probeRejected) {
            await this.markDetachedSelectionUnavailable(
              selection,
              task,
              expectedLifecycleGeneration,
              expectedInitGeneration,
              expectedSelectionGeneration,
              attemptState.probeGeneration,
              canCommit,
            );
          } else if (!attemptState.probeResultHandled) {
            await this.rehydrateDetachedSelection(
              selection,
              task,
              expectedLifecycleGeneration,
              expectedSelectionGeneration,
              attemptState.probeGeneration,
              canCommit,
            );
          }
        } else {
          await this.recoverFailedSelection(
            selection,
            task,
            expectedLifecycleGeneration,
            expectedSelectionGeneration,
          );
        }
      }
      throw error;
    }
  }

  private async selectWithGuardAttempt(
    selection: SelectedModel,
    task: ModelTask,
    expectedInitGeneration: number,
    expectedSelectionGeneration: number,
    canCommit: (settings: Readonly<PluginSettings>) => boolean,
    canApplyCapabilities: (settings: Readonly<PluginSettings>) => boolean,
    attemptState: SelectionAttemptState,
  ): Promise<ModelSelectionResult> {
    if (task !== 'translation') {
      attemptState.detachedAuthoritativeSelection =
        await this.detachAuthoritativeCapabilitySnapshot(
          selection,
          task,
          expectedSelectionGeneration,
          canCommit,
        );
    }
    const probeGeneration = task === 'translation' ? 0 : ++this.probeGenerations[task];
    attemptState.probeGeneration = probeGeneration;
    let probeResult: ModelProbeResultEvent;
    try {
      probeResult = await this.deps.sidecarConnection.probeModelSelection({
        modelSelection: selection,
        ...createModelStoreOverridePayload(this.deps.getSettings().modelStorePathOverride),
      });
    } catch (error) {
      attemptState.probeRejected = true;
      throw error;
    }
    if (!canCommit(this.deps.getSettings())) return { ...probeResult, committed: false };

    if (!probeResult.available) {
      // The user explicitly (re-)probed this exact selection and it's
      // confirmed broken now — drop any cached "ready" snapshot for it so a
      // future startup doesn't trust stale, now-incorrect capabilities.
      if (task !== 'translation') {
        attemptState.retriedAfterStaleInit = await this.applyProbeResultToCapabilities(
          selection,
          probeResult,
          task,
          expectedInitGeneration,
          expectedSelectionGeneration,
          canCommit,
          true,
          probeGeneration,
        );
      }
      if (!canCommit(this.deps.getSettings())) return { ...probeResult, committed: false };
      if (task !== 'translation') {
        const currentSettings = this.deps.getSettings();
        const snapshot =
          task === 'tts'
            ? currentSettings.selectedTtsModelCapabilitiesSnapshot
            : currentSettings.selectedModelCapabilitiesSnapshot;
        const hadMatchingSnapshot =
          snapshot !== null && selectedModelEquals(snapshot.selection, selection);
        const invalidated = await this.invalidateCapabilitiesSnapshot(
          selection,
          task,
          expectedInitGeneration,
          expectedSelectionGeneration,
          canCommit,
          probeGeneration,
        );
        if (
          !attemptState.retriedAfterStaleInit &&
          probeGeneration === this.probeGenerations[task] &&
          hadMatchingSnapshot &&
          !invalidated &&
          expectedInitGeneration !== this.initGeneration
        ) {
          await this.refreshSelectedCapabilities(
            selection,
            task,
            this.initGeneration,
            this.selectionGenerations[task],
            false,
            true,
          );
        }
      }
      attemptState.probeResultHandled = true;
      throw new Error(createProbeFailureMessage(probeResult));
    }

    this.deps.logger?.debug(
      'model',
      `selected ${
        selection.kind === 'catalog_model'
          ? `${selection.runtimeId}:${selection.familyId}:${selection.modelId}`
          : selection.filePath
      }`,
    );
    const currentLanguage = this.deps.getSettings().dictationLanguage;
    const languageSupport = probeResult.mergedCapabilities?.family.supportedLanguages ?? {
      kind: 'unknown' as const,
    };
    if (
      task === 'stt' &&
      !languageSupportIncludes(
        languageSupport,
        currentLanguage,
        probeResult.mergedCapabilities?.family.supportsAutomaticLanguageDetection ?? false,
      )
    ) {
      const displayName =
        probeResult.displayName ??
        (selection.kind === 'catalog_model' ? selection.modelId : selection.filePath);
      throw incompatibleLanguageError(displayName, currentLanguage);
    }
    if (!canCommit(this.deps.getSettings())) return { ...probeResult, committed: false };
    const committed = await this.deps.commitSettingsIf(canCommit, (currentSettings) => {
      if (task === 'translation')
        return { ...currentSettings, selectedTranslationModel: selection };
      if (task === 'tts') {
        return {
          ...currentSettings,
          selectedTtsModel: selection,
          selectedTtsModelCapabilitiesSnapshot: null,
          selectedTtsVoice:
            selection.kind === 'catalog_model'
              ? (this.catalog.models.find((model) =>
                  matchesModelTriple(
                    model,
                    selection.runtimeId,
                    selection.familyId,
                    selection.modelId,
                  ),
                )?.defaultVoice ?? null)
              : null,
        };
      }
      return {
        ...currentSettings,
        selectedModel: selection,
        selectedModelCapabilitiesSnapshot: null,
      };
    });
    if (!committed) return { ...probeResult, committed: false };
    attemptState.committed = true;
    if (task === 'translation') {
      this.notify();
    } else {
      if (this.selectionGenerations[task] === expectedSelectionGeneration) {
        this.setCapabilities(task, { selection, status: 'pending' });
        this.notify();
      }
      await this.applyProbeResultToCapabilities(
        selection,
        probeResult,
        task,
        expectedInitGeneration,
        expectedSelectionGeneration,
        canApplyCapabilities,
        true,
        probeGeneration,
      );
    }
    return { ...probeResult, committed: true };
  }

  private async markDetachedSelectionUnavailable(
    attemptedSelection: SelectedModel,
    task: ModelTask,
    expectedLifecycleGeneration: number,
    expectedInitGeneration: number,
    expectedSelectionGeneration: number,
    expectedProbeGeneration: number,
    canCommit: (settings: Readonly<PluginSettings>) => boolean,
  ): Promise<void> {
    if (task === 'translation') return;
    if (
      this.lifecycleGeneration !== expectedLifecycleGeneration ||
      this.selectionGenerations[task] !== expectedSelectionGeneration ||
      expectedProbeGeneration !== this.probeGenerations[task]
    ) {
      return;
    }
    const settings = this.deps.getSettings();
    const current = task === 'tts' ? settings.selectedTtsModel : settings.selectedModel;
    if (
      current === null ||
      !selectedModelEquals(current, attemptedSelection) ||
      !canCommit(settings)
    ) {
      return;
    }
    if (expectedInitGeneration !== this.initGeneration) {
      await this.rehydrateDetachedSelection(
        attemptedSelection,
        task,
        expectedLifecycleGeneration,
        expectedSelectionGeneration,
        expectedProbeGeneration,
        canCommit,
      );
      return;
    }
    this.setCapabilities(task, {
      reason: 'probe_failed',
      selection: attemptedSelection,
      status: 'unavailable',
    });
    this.notify();
    await this.invalidateCapabilitiesSnapshot(
      attemptedSelection,
      task,
      expectedInitGeneration,
      expectedSelectionGeneration,
      canCommit,
      expectedProbeGeneration,
    );
  }

  private async rehydrateDetachedSelection(
    attemptedSelection: SelectedModel,
    task: ModelTask,
    expectedLifecycleGeneration: number,
    expectedSelectionGeneration: number,
    expectedProbeGeneration: number,
    canCommit: (settings: Readonly<PluginSettings>) => boolean,
  ): Promise<void> {
    if (task === 'translation') return;
    if (
      this.lifecycleGeneration !== expectedLifecycleGeneration ||
      this.selectionGenerations[task] !== expectedSelectionGeneration ||
      expectedProbeGeneration !== this.probeGenerations[task]
    ) {
      return;
    }
    const settings = this.deps.getSettings();
    const current = task === 'tts' ? settings.selectedTtsModel : settings.selectedModel;
    if (
      current === null ||
      !selectedModelEquals(current, attemptedSelection) ||
      !canCommit(settings)
    ) {
      return;
    }
    this.setCapabilities(task, { selection: attemptedSelection, status: 'pending' });
    this.notify();
    if (
      this.lifecycleGeneration !== expectedLifecycleGeneration ||
      this.selectionGenerations[task] !== expectedSelectionGeneration ||
      expectedProbeGeneration !== this.probeGenerations[task]
    ) {
      return;
    }
    await this.refreshSelectedCapabilities(
      attemptedSelection,
      task,
      this.initGeneration,
      this.selectionGenerations[task],
      false,
      true,
    );
  }

  private async recoverFailedSelection(
    attemptedSelection: SelectedModel,
    task: ModelTask,
    expectedLifecycleGeneration: number,
    expectedSelectionGeneration: number,
  ): Promise<void> {
    if (task === 'translation') return;
    if (
      this.lifecycleGeneration !== expectedLifecycleGeneration ||
      this.selectionGenerations[task] !== expectedSelectionGeneration
    ) {
      return;
    }
    const currentSelection = selectedModelForTask(this.deps.getSettings(), task);
    if (currentSelection === null || selectedModelEquals(currentSelection, attemptedSelection)) {
      return;
    }
    await this.refreshSelectedCapabilities(
      currentSelection,
      task,
      this.initGeneration,
      this.selectionGenerations[task],
      false,
      true,
    );
  }

  async remove(selection: CatalogModelSelection): Promise<void> {
    const settings = this.deps.getSettings();
    const currentSelections = [
      settings.selectedModel,
      settings.selectedTtsModel,
      settings.selectedTranslationModel,
    ];

    if (
      currentSelections.some(
        (currentSelection) =>
          currentSelection?.kind === 'catalog_model' &&
          matchesModelTriple(
            currentSelection,
            selection.runtimeId,
            selection.familyId,
            selection.modelId,
          ),
      )
    ) {
      throw new Error('Cannot remove the currently selected model. Clear the selection first.');
    }

    const activeInstallSelection =
      this.currentInstallRequest?.selection ?? this.activeInstall?.installUpdate ?? null;
    if (
      activeInstallSelection !== null &&
      matchesModelTriple(
        activeInstallSelection,
        selection.runtimeId,
        selection.familyId,
        selection.modelId,
      )
    ) {
      throw new Error('This model is currently being installed and cannot be removed.');
    }

    this.deps.logger?.debug(
      'model',
      `removing ${selection.runtimeId}:${selection.familyId}:${selection.modelId}`,
    );
    // Deleting model files out from under a running engine is a mutation like
    // any other sidecar maintenance: native synthesis keeps ONNX sessions open
    // and rereads voice artifacts between chunks, and on Windows an open handle
    // can block the delete outright. The removal itself is fast, so holding the
    // gate here costs a live session nothing — unlike an install, which would
    // block dictation for the whole download and is left ungated on purpose.
    const event = await this.deps.sidecarLifecycleGate.runMutation(async () =>
      this.deps.sidecarConnection.removeModel({
        familyId: selection.familyId,
        modelId: selection.modelId,
        runtimeId: selection.runtimeId,
        ...createModelStoreOverridePayload(this.deps.getSettings().modelStorePathOverride),
      }),
    );

    if (event.removed) {
      this.installedModels = this.installedModels.filter(
        (m) => !matchesModelTriple(m, selection.runtimeId, selection.familyId, selection.modelId),
      );
      this.notify();
    }
  }

  async clearSelection(): Promise<void> {
    if (this.storeChangeInProgress) throw new Error('The model store is being changed.');
    const expectedLifecycleGeneration = this.lifecycleGeneration;
    const expectedSelectionGeneration = ++this.selectionGenerations.stt;
    this.deps.logger?.debug('model', 'cleared selected model');
    const committed = await this.deps.commitSettingsIf(
      () =>
        this.lifecycleGeneration === expectedLifecycleGeneration &&
        this.selectionGenerations.stt === expectedSelectionGeneration,
      (currentSettings) => ({
        ...currentSettings,
        selectedModel: null,
        selectedModelCapabilitiesSnapshot: null,
      }),
    );
    if (!committed) return;
    this.selectedModelCapabilities = { status: 'none' };
    this.notify();
  }

  async clearTtsSelection(): Promise<void> {
    const expectedLifecycleGeneration = this.lifecycleGeneration;
    const expectedSelectionGeneration = ++this.selectionGenerations.tts;
    this.deps.logger?.debug('model', 'cleared selected read-aloud model');
    const committed = await this.deps.commitSettingsIf(
      () =>
        this.lifecycleGeneration === expectedLifecycleGeneration &&
        this.selectionGenerations.tts === expectedSelectionGeneration,
      (currentSettings) => ({
        ...currentSettings,
        selectedTtsModel: null,
        selectedTtsModelCapabilitiesSnapshot: null,
        selectedTtsVoice: null,
      }),
    );
    if (!committed) return;
    this.selectedTtsModelCapabilities = { status: 'none' };
    this.notify();
  }

  async validateAndSelectExternalFile(
    filePath: string,
    engine: Pick<ExternalFileModelSelection, 'familyId' | 'runtimeId'> = {
      familyId: 'whisper',
      runtimeId: 'whisper_cpp',
    },
  ): Promise<ModelSelectionResult> {
    const validatedPath = await validateExternalModelFilePath(filePath, engine);
    const selection: SelectedModel = {
      familyId: engine.familyId,
      filePath: validatedPath,
      kind: 'external_file',
      runtimeId: engine.runtimeId,
    };
    return this.select(selection);
  }

  // -----------------------------------------------------------------------
  // Private
  // -----------------------------------------------------------------------

  private clearActiveInstall(installId: string): void {
    if (this.activeInstall?.installUpdate.installId === installId) {
      this.activeInstall = null;
    }
  }

  private beginReplacementInstall(request: InstallRequest): ReplacementInstall {
    const operation: ReplacementInstall = {
      lease: this.deps.sidecarLifecycleGate.acquireMutation(),
      lifecycleGeneration: this.lifecycleGeneration,
      phase: 'installing',
      stopConfirmed: false,
      request,
      unsubscribe: () => {},
    };
    this.replacementInstall = operation;
    const unsubscribeEvents = this.deps.sidecarConnection.subscribe((event) => {
      if (
        operation.lifecycleGeneration !== this.lifecycleGeneration &&
        event.type === 'model_install_update' &&
        event.installId === request.installId &&
        isTerminalInstallState(event.state)
      ) {
        this.releaseReplacementInstall(request.installId, 'terminal');
      }
    });
    const unsubscribeStop = this.deps.sidecarConnection.subscribeProcessStop(() => {
      operation.stopConfirmed = true;
      if (operation.phase === 'stopping' || operation.phase === 'reconciling') return;
      if (
        operation.lifecycleGeneration === this.lifecycleGeneration &&
        (this.currentInstallRequest?.installId === request.installId ||
          this.failedInstall?.failureId === request.installId)
      ) {
        const error = new Error('The sidecar stopped before the model reinstall completed.');
        this.currentInstallRequest = null;
        this.clearActiveInstall(request.installId);
        this.failedInstall = createFailedInstall(request, error);
        this.rejectInstallWaiter(request.installId, error);
        this.notify();
      }
      void this.refreshStoppedReplacement(operation);
    });
    operation.unsubscribe = () => {
      unsubscribeEvents();
      unsubscribeStop();
    };
    return operation;
  }

  private releaseReplacementInstall(installId: string, proof: 'terminal' | 'process-stop'): void {
    const operation = this.replacementInstall;
    if (
      operation?.request.installId !== installId ||
      (operation.phase !== 'installing' && proof === 'terminal')
    ) {
      return;
    }
    this.replacementInstall = null;
    operation.unsubscribe();
    operation.lease.release();
  }

  private async stopReplacementInstall(installId: string): Promise<void> {
    const operation = this.replacementInstall;
    if (operation?.request.installId !== installId) return;
    operation.phase = 'stopping';
    try {
      await this.deps.sidecarConnection.shutdown();
    } catch (error) {
      if (operation.stopConfirmed) {
        await this.refreshStoppedReplacement(operation);
        return;
      }
      operation.phase = 'unconfirmed';
      this.currentInstallRequest = null;
      this.clearActiveInstall(installId);
      const message =
        'Could not confirm that model reinstallation stopped. Restart Obsidian before starting speech work.';
      this.failedInstall = createFailedInstall(operation.request, message);
      this.rejectInstallWaiter(installId, new Error(message));
      this.notify();
      throw error;
    }
    await this.refreshStoppedReplacement(operation);
  }

  private async refreshStoppedReplacement(operation: ReplacementInstall): Promise<void> {
    if (operation.lifecycleGeneration !== this.lifecycleGeneration) {
      this.releaseReplacementInstall(operation.request.installId, 'process-stop');
      return;
    }
    operation.phase = 'reconciling';
    await this.completeInstallRefresh(
      operation.request.installId,
      {
        completed: null,
        expectedInstallGeneration: this.installGeneration,
        expectedLifecycleGeneration: operation.lifecycleGeneration,
        expectedSelectionGenerations: { ...this.selectionGenerations },
        reconcileFailure: null,
      },
      'process-stop',
    );
  }

  private async refreshSelectedCapabilities(
    selection: SelectedModel,
    task: CapabilityTask = 'stt',
    expectedInitGeneration: number = this.initGeneration,
    expectedSelectionGeneration: number = this.selectionGenerations[task],
    retryOnStaleInit: boolean = false,
    invalidateSnapshotOnUnavailable: boolean = false,
  ): Promise<void> {
    const probeGeneration = ++this.probeGenerations[task];
    try {
      const probeResult = await this.deps.sidecarConnection.probeModelSelection({
        modelSelection: selection,
        ...createModelStoreOverridePayload(this.deps.getSettings().modelStorePathOverride),
      });
      if (
        expectedInitGeneration !== this.initGeneration ||
        expectedSelectionGeneration !== this.selectionGenerations[task] ||
        probeGeneration !== this.probeGenerations[task]
      ) {
        return;
      }
      await this.applyProbeResultToCapabilities(
        selection,
        probeResult,
        task,
        expectedInitGeneration,
        expectedSelectionGeneration,
        undefined,
        retryOnStaleInit,
        probeGeneration,
      );
      if (
        invalidateSnapshotOnUnavailable &&
        (!probeResult.available || probeResult.mergedCapabilities === null)
      ) {
        await this.invalidateCapabilitiesSnapshot(
          selection,
          task,
          expectedInitGeneration,
          expectedSelectionGeneration,
          undefined,
          probeGeneration,
        );
      }
    } catch (error) {
      if (
        expectedInitGeneration !== this.initGeneration ||
        expectedSelectionGeneration !== this.selectionGenerations[task] ||
        probeGeneration !== this.probeGenerations[task]
      ) {
        return;
      }
      this.deps.logger?.warn(
        'model',
        `failed to probe selected model capabilities: ${error instanceof Error ? error.message : String(error)}`,
      );
      const current =
        task === 'tts'
          ? this.deps.getSettings().selectedTtsModel
          : this.deps.getSettings().selectedModel;
      if (current !== null && selectedModelEquals(current, selection)) {
        this.setCapabilities(task, {
          reason: 'probe_failed',
          selection,
          status: 'unavailable',
        });
        this.notify();
        if (invalidateSnapshotOnUnavailable) {
          await this.invalidateCapabilitiesSnapshot(
            selection,
            task,
            expectedInitGeneration,
            expectedSelectionGeneration,
            undefined,
            probeGeneration,
          );
        }
      }
    }
  }

  private async applyProbeResultToCapabilities(
    selection: SelectedModel,
    probeResult: ModelProbeResultEvent,
    task: CapabilityTask = 'stt',
    expectedInitGeneration: number = this.initGeneration,
    expectedSelectionGeneration: number = this.selectionGenerations[task],
    canCommit: (settings: Readonly<PluginSettings>) => boolean = () => true,
    retryOnStaleInit: boolean = false,
    expectedProbeGeneration: number = this.probeGenerations[task],
  ): Promise<boolean> {
    const canApply = (settings: Readonly<PluginSettings>): boolean => {
      const current = task === 'tts' ? settings.selectedTtsModel : settings.selectedModel;
      return (
        expectedInitGeneration === this.initGeneration &&
        expectedSelectionGeneration === this.selectionGenerations[task] &&
        expectedProbeGeneration === this.probeGenerations[task] &&
        canCommit(settings) &&
        current !== null &&
        selectedModelEquals(current, selection)
      );
    };

    const settings = this.deps.getSettings();
    if (!canApply(settings)) {
      const current = task === 'tts' ? settings.selectedTtsModel : settings.selectedModel;
      if (
        retryOnStaleInit &&
        expectedInitGeneration !== this.initGeneration &&
        expectedSelectionGeneration === this.selectionGenerations[task] &&
        expectedProbeGeneration === this.probeGenerations[task] &&
        canCommit(settings) &&
        current !== null &&
        selectedModelEquals(current, selection)
      ) {
        await this.refreshSelectedCapabilities(
          selection,
          task,
          this.initGeneration,
          this.selectionGenerations[task],
          false,
          true,
        );
        return true;
      }
      return false;
    }

    if (probeResult.status === 'ready' && probeResult.mergedCapabilities !== null) {
      const capabilities = probeResult.mergedCapabilities;
      // Cache the result with a conditional mutation of the latest serialized
      // settings. Never enqueue a complete settings object captured by an older
      // probe: a newer selection or init generation must win this write.
      const committed = await this.deps.commitSettingsIf(canApply, (currentSettings) => ({
        ...currentSettings,
        ...(task === 'tts'
          ? {
              selectedTtsModelCapabilitiesSnapshot: {
                capabilities,
                selection,
                modelStorePathOverride: currentSettings.modelStorePathOverride,
              },
            }
          : {
              selectedModelCapabilitiesSnapshot: {
                capabilities,
                selection,
                modelStorePathOverride: currentSettings.modelStorePathOverride,
              },
            }),
      }));
      if (!committed || !canApply(this.deps.getSettings())) return false;
      this.setCapabilities(task, {
        capabilities,
        selection,
        status: 'ready',
      });
    } else if (probeResult.status === 'missing' || probeResult.status === 'invalid') {
      const details = createProbeFailureMessage(probeResult);
      this.deps.logger?.warn(
        'model',
        `selected model probe reported ${probeResult.status}`,
        details,
      );
      this.setCapabilities(task, {
        details,
        reason: probeResult.status,
        selection,
        status: 'unavailable',
      });
    } else {
      this.setCapabilities(task, {
        reason: 'probe_failed',
        selection,
        status: 'unavailable',
      });
    }

    if (canApply(this.deps.getSettings())) this.notify();
    return false;
  }

  private async invalidateCapabilitiesSnapshot(
    selection: SelectedModel,
    task: CapabilityTask = 'stt',
    expectedInitGeneration: number = this.initGeneration,
    expectedSelectionGeneration: number = this.selectionGenerations[task],
    canCommit: (settings: Readonly<PluginSettings>) => boolean = () => true,
    expectedProbeGeneration: number = this.probeGenerations[task],
  ): Promise<boolean> {
    const settings = this.deps.getSettings();
    const snapshot =
      task === 'tts'
        ? settings.selectedTtsModelCapabilitiesSnapshot
        : settings.selectedModelCapabilitiesSnapshot;
    if (snapshot !== null && selectedModelEquals(snapshot.selection, selection)) {
      return this.deps.commitSettingsIf(
        (currentSettings) => {
          const current =
            task === 'tts' ? currentSettings.selectedTtsModel : currentSettings.selectedModel;
          return (
            expectedInitGeneration === this.initGeneration &&
            expectedSelectionGeneration === this.selectionGenerations[task] &&
            expectedProbeGeneration === this.probeGenerations[task] &&
            canCommit(currentSettings) &&
            current !== null &&
            selectedModelEquals(current, selection)
          );
        },
        (currentSettings) => ({
          ...currentSettings,
          ...(task === 'tts'
            ? { selectedTtsModelCapabilitiesSnapshot: null }
            : { selectedModelCapabilitiesSnapshot: null }),
        }),
      );
    }
    return false;
  }

  private handleSidecarEvent(event: SidecarEvent): void {
    if (event.type === 'error' && event.code === 'sidecar_exited') {
      this.handleUnexpectedSidecarExit(event);
      return;
    }
    if (event.type !== 'model_install_update') {
      return;
    }
    if (
      this.replacementInstall?.request.installId === event.installId &&
      this.replacementInstall.phase !== 'installing'
    ) {
      return;
    }

    if (event.state === 'failed') {
      this.rejectInstallWaiter(
        event.installId,
        new Error(event.message ?? 'The model download failed.'),
      );
    } else if (event.state === 'cancelled') {
      this.rejectInstallWaiter(event.installId, new ModelInstallCancelledError());
    }

    const activeBeforeEvent = this.activeInstall;
    const matchedCurrentRequest =
      this.currentInstallRequest?.installId === event.installId ? this.currentInstallRequest : null;
    const matchedFailedRequest =
      this.currentInstallRequest === null && this.failedInstall?.failureId === event.installId
        ? restoreInstallRequest(this.failedInstall)
        : null;
    const matchedRequest = matchedCurrentRequest ?? matchedFailedRequest;
    const acceptsLifecycleEvent =
      matchedRequest !== null ||
      (this.currentInstallRequest === null && this.failedInstall === null);
    if (!acceptsLifecycleEvent) {
      if (event.state === 'completed') {
        const completed = selectionFromInstallUpdate(event);
        const reconcileFailure =
          this.failedInstall !== null &&
          selectedModelEquals(this.failedInstall.selection, completed)
            ? copyFailedInstall(this.failedInstall)
            : null;
        void this.completeInstallRefresh(event.installId, {
          completed: reconcileFailure === null ? null : completed,
          expectedInstallGeneration: this.installGeneration,
          expectedLifecycleGeneration: this.lifecycleGeneration,
          expectedSelectionGenerations: { ...this.selectionGenerations },
          reconcileFailure,
        });
      }
      return;
    }

    if (matchedFailedRequest !== null && !isTerminalInstallState(event.state)) {
      this.currentInstallRequest = matchedFailedRequest;
      this.failedInstall = null;
    }
    this.activeInstall = this.resolveNextInstallState(this.activeInstall, event);
    if (matchedRequest !== null && isTerminalInstallState(event.state)) {
      if (matchedCurrentRequest !== null) {
        this.currentInstallRequest = null;
      }
      this.failedInstall =
        event.state === 'failed' ? createFailedInstall(matchedRequest, event.message) : null;
    }
    const installStateKey = `${event.installId}:${event.state}`;

    if (installStateKey !== this.lastLoggedInstallStateKey) {
      const logMessage = createInstallLifecycleLogMessage(event);
      if (logMessage !== null) {
        this.deps.logger?.debug('model', logMessage);
      }
    }

    this.lastLoggedInstallStateKey = isTerminalInstallState(event.state) ? null : installStateKey;

    // Clear cancel-stuck timer on any terminal event.
    if (
      isTerminalInstallState(event.state) &&
      activeBeforeEvent?.installUpdate.installId === event.installId &&
      this.cancelStuckTimer !== null
    ) {
      window.clearTimeout(this.cancelStuckTimer);
      this.cancelStuckTimer = null;
    }

    // On completed installs, refresh the installed models list so the UI
    // reflects the new model without requiring a restart.
    if (event.state === 'completed') {
      if (matchedFailedRequest !== null) {
        this.notify();
      }
      void this.completeInstallRefresh(event.installId, {
        completed: selectionFromInstallUpdate(event),
        expectedInstallGeneration: this.installGeneration,
        expectedLifecycleGeneration: this.lifecycleGeneration,
        expectedSelectionGenerations: { ...this.selectionGenerations },
        reconcileFailure: null,
      });
      return;
    }

    if (isTerminalInstallState(event.state)) {
      this.releaseReplacementInstall(event.installId, 'terminal');
    }
    this.notify();
  }

  private handleUnexpectedSidecarExit(event: Extract<SidecarEvent, { type: 'error' }>): void {
    if (this.replacementInstall !== null) {
      return;
    }
    const active = this.activeInstall;
    const current = this.currentInstallRequest;
    if (active === null && current === null) {
      return;
    }

    if (this.cancelStuckTimer !== null) {
      window.clearTimeout(this.cancelStuckTimer);
      this.cancelStuckTimer = null;
    }

    const installId = active?.installUpdate.installId ?? current?.installId ?? null;
    const request: InstallRequest | null =
      current ??
      (active === null
        ? null
        : {
            artifactIds: null,
            installId: active.installUpdate.installId,
            selection: selectionFromInstallUpdate(active.installUpdate),
          });
    const localized = localizeSidecarEvent(event).trim();
    const message =
      localized.length > 0
        ? localized
        : 'The sidecar process exited unexpectedly during model installation.';

    this.activeInstall = null;
    this.currentInstallRequest = null;
    this.lastLoggedInstallStateKey = null;
    if (request !== null) {
      this.failedInstall = createFailedInstall(request, message);
    }
    if (installId !== null) {
      this.rejectInstallWaiter(installId, new Error(message));
    }
    this.deps.logger?.warn('model', `active install aborted after sidecar exit: ${message}`);
    this.notify();
  }

  private async completeInstallRefresh(
    installId: string,
    refresh: InstallRefresh,
    proof: 'terminal' | 'process-stop' = 'terminal',
  ): Promise<void> {
    const expectedInitGeneration = this.initGeneration;
    try {
      const replacing = this.replacementInstall?.request.installId === installId;
      const refreshed = await this.refreshAfterInstall(
        replacing ? { ...refresh, completed: null } : refresh,
      );
      const replacement = this.replacementInstall;
      const selected = this.deps.getSettings().selectedModel;
      if (
        replacement?.request.installId === installId &&
        replacement.lifecycleGeneration === refresh.expectedLifecycleGeneration &&
        this.lifecycleGeneration === refresh.expectedLifecycleGeneration &&
        this.initGeneration === expectedInitGeneration &&
        this.selectionGenerations.stt === refresh.expectedSelectionGenerations.stt &&
        selected !== null &&
        selectedModelEquals(selected, replacement.request.selection)
      ) {
        await this.refreshSelectedCapabilities(
          selected,
          'stt',
          expectedInitGeneration,
          refresh.expectedSelectionGenerations.stt,
          false,
          true,
        );
      }
      this.resolveCompletedInstallWaiter(installId, refreshed);
    } finally {
      this.releaseReplacementInstall(installId, proof);
      if (this.lifecycleGeneration === refresh.expectedLifecycleGeneration) this.notify();
    }
  }

  private async refreshAfterInstall(refresh: InstallRefresh): Promise<boolean> {
    let refreshed = false;
    try {
      const overridePayload = createModelStoreOverridePayload(
        this.deps.getSettings().modelStorePathOverride,
      );
      const installedEvent = await this.deps.sidecarConnection.listInstalledModels(
        overridePayload.modelStorePathOverride,
      );
      if (this.lifecycleGeneration !== refresh.expectedLifecycleGeneration) return false;
      this.installedModels = installedEvent.models;
      refreshed = true;
    } catch (error) {
      this.deps.logger?.warn(
        'model',
        `failed to refresh installed models after install: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    let reconciledFailure = false;
    if (
      refreshed &&
      refresh.reconcileFailure !== null &&
      this.failedInstall?.failureId === refresh.reconcileFailure.failureId &&
      this.isFailedInstallSatisfied(refresh.reconcileFailure)
    ) {
      this.failedInstall = null;
      reconciledFailure = true;
    }

    // A first install should be immediately usable for every model-backed
    // task. Keep an existing selection (including one made while the install
    // was in flight) authoritative; only the empty slot is eligible.
    const canAutoSelectReconciledFailure = refresh.reconcileFailure === null || reconciledFailure;
    if (refresh.completed !== null && canAutoSelectReconciledFailure) {
      const completed = refresh.completed;
      const completedTask = this.selectionTask(completed);
      const expectedInitGeneration = this.initGeneration;
      const expectedSelectionGeneration = refresh.expectedSelectionGenerations[completedTask];
      const canCommitAutoSelection = (settings: Readonly<PluginSettings>): boolean => {
        const selectedForTask = selectedModelForTask(settings, completedTask);
        return (
          this.lifecycleGeneration === refresh.expectedLifecycleGeneration &&
          this.installGeneration === refresh.expectedInstallGeneration &&
          this.selectionGenerations[completedTask] === expectedSelectionGeneration &&
          this.activeSelectionCounts[completedTask] === 0 &&
          this.currentInstallRequest === null &&
          selectedForTask === null
        );
      };
      const canApplyAutoSelection = (settings: Readonly<PluginSettings>): boolean => {
        const selectedForTask = selectedModelForTask(settings, completedTask);
        return (
          this.lifecycleGeneration === refresh.expectedLifecycleGeneration &&
          this.installGeneration === refresh.expectedInstallGeneration &&
          this.selectionGenerations[completedTask] === expectedSelectionGeneration &&
          this.activeSelectionCounts[completedTask] === 0 &&
          this.currentInstallRequest === null &&
          selectedForTask !== null &&
          selectedModelEquals(selectedForTask, completed)
        );
      };
      try {
        if (canCommitAutoSelection(this.deps.getSettings())) {
          await this.selectWithGuard(
            completed,
            completedTask,
            refresh.expectedLifecycleGeneration,
            expectedInitGeneration,
            expectedSelectionGeneration,
            canCommitAutoSelection,
            canApplyAutoSelection,
          );
        }
      } catch (error) {
        this.deps.logger?.warn(
          'model',
          `auto-select after install failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (this.lifecycleGeneration === refresh.expectedLifecycleGeneration) {
      this.notify();
    }
    return refreshed;
  }

  private resolveCompletedInstallWaiter(installId: string, refreshed: boolean): void {
    const waiter = this.installWaiters.get(installId);
    if (waiter === undefined) return;
    if (!refreshed || !this.installRequestIsSatisfied(waiter)) {
      this.rejectInstallWaiter(
        installId,
        new Error('The download completed, but the installed model could not be refreshed.'),
      );
      return;
    }
    this.installWaiters.delete(installId);
    waiter.resolve();
  }

  private rejectInstallWaiter(installId: string, error: Error): void {
    const waiter = this.installWaiters.get(installId);
    if (waiter === undefined) return;
    this.installWaiters.delete(installId);
    waiter.reject(error);
  }

  private installRequestIsSatisfied(request: InstallRequest): boolean {
    const installed = this.installedModels.find((candidate) =>
      matchesModelTriple(
        candidate,
        request.selection.runtimeId,
        request.selection.familyId,
        request.selection.modelId,
      ),
    );
    if (installed === undefined) return false;
    return (
      request.artifactIds === null ||
      request.artifactIds.every((artifactId) => installed.installedArtifactIds.includes(artifactId))
    );
  }

  private isFailedInstallSatisfied(failure: FailedInstallInfo): boolean {
    const installed = this.installedModels.find((candidate) =>
      matchesModelTriple(
        candidate,
        failure.selection.runtimeId,
        failure.selection.familyId,
        failure.selection.modelId,
      ),
    );
    if (installed === undefined) return false;
    if (failure.artifactIds === null) return true;

    const catalogModel = this.catalog.models.find((candidate) =>
      matchesModelTriple(
        candidate,
        failure.selection.runtimeId,
        failure.selection.familyId,
        failure.selection.modelId,
      ),
    );
    if (catalogModel === undefined) return false;

    return failure.artifactIds.every(
      (artifactId) =>
        catalogModel.artifacts.some((candidate) => candidate.artifactId === artifactId) &&
        installed.installedArtifactIds.includes(artifactId),
    );
  }

  private resolveNextInstallState(
    current: ActiveInstallInfo | null,
    installUpdate: ModelInstallUpdateEvent,
  ): ActiveInstallInfo | null {
    if (isTerminalInstallState(installUpdate.state)) {
      return current !== null && current.installUpdate.installId !== installUpdate.installId
        ? current
        : null;
    }

    // Preserve the current phase if the incoming event belongs to the same
    // install (keeps 'canceling' / 'cancelStuck' across progress ticks).
    const preservedPhase =
      current !== null && current.installUpdate.installId === installUpdate.installId
        ? current.phase
        : 'installing';

    return {
      installUpdate,
      lastError: null,
      phase: preservedPhase,
    };
  }

  private selectionTask(selection: SelectedModel): ModelTask {
    if (selection.kind === 'external_file') return 'stt';
    const task = this.catalog.models.find((model) =>
      matchesModelTriple(model, selection.runtimeId, selection.familyId, selection.modelId),
    )?.task;
    return task ?? DEFAULT_MODEL_TASKS[selection.familyId] ?? 'stt';
  }

  private setCapabilities(task: 'stt' | 'tts', capabilities: SelectedModelCapabilities): void {
    if (task === 'tts') {
      this.selectedTtsModelCapabilities = capabilities;
    } else {
      this.selectedModelCapabilities = capabilities;
    }
  }

  private async fetchSystemInfo(): Promise<{
    error: string | null;
    systemInfo: SystemInfoEvent | null;
  }> {
    try {
      return { error: null, systemInfo: await this.deps.sidecarConnection.getSystemInfo() };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error),
        systemInfo: null,
      };
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

function incompatibleLanguageError(modelName: string, language: DictationLanguage): Error {
  return new Error(
    `${modelName} does not support ${dictationLanguageLabel(language)}. Change Dictation language before installing or selecting this model.`,
  );
}

function selectedModelForTask(
  settings: Readonly<PluginSettings>,
  task: ModelTask,
): SelectedModel | null {
  switch (task) {
    case 'translation':
      return settings.selectedTranslationModel;
    case 'tts':
      return settings.selectedTtsModel;
    case 'stt':
      return settings.selectedModel;
  }
}
