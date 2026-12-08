import { basename } from 'node:path';

import { t } from '../shared/i18n';
import type {
  ActiveInstallInfo,
  FailedInstallInfo,
  ModelManagerState,
} from './model-install-manager';
import {
  type CatalogModelRecord,
  getTotalModelSize,
  type InstalledModelRecord,
  type ModelCatalogRecord,
  type ModelFamilyId,
  type ModelTask,
  matchesModelTriple,
  type RuntimeId,
  type SelectedModel,
} from './model-management-types';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

type ModelRowAction =
  | 'install'
  | 'use'
  | 'selected'
  | 'cancel'
  | 'remove'
  | 'reinstall'
  | 'recover'
  | 'retry'
  | 'dismiss'
  | 'details';

export interface ModelRowState {
  model: CatalogModelRecord;
  installed: boolean;
  isSelected: boolean;
  isInstalling: boolean;
  isCanceling: boolean;
  /** The failed install for *this* model, so the row can report it in place. */
  failedInstall: FailedInstallInfo | null;
  allowedActions: ModelRowAction[];
}

export interface ModelFamilyTab {
  displayName: string;
  familyId: ModelFamilyId;
  runtimeId: RuntimeId;
  task: ModelTask;
}

export interface CurrentModelDisplay {
  displayName: string;
  engineLabel: string;
  detail: string;
  status: CurrentModelStatus;
  sourceLabel: string;
  sizeBytes: number | null;
  installLocation: string | null;
  resolvedPath: string | null;
}

export type CurrentModelStatus =
  | 'checking'
  | 'external_file'
  | 'external_validated'
  | 'installed'
  | 'not_installed'
  | 'not_selected'
  | 'unavailable';

export function deriveModelFamilyTabs(
  state: Pick<ModelManagerState, 'catalog' | 'compiledAdapters'>,
): ModelFamilyTab[] {
  return state.catalog.families.flatMap((family) => {
    const adapter = state.compiledAdapters.find(
      (candidate) =>
        candidate.runtimeId === family.runtimeId && candidate.familyId === family.familyId,
    );

    return adapter === undefined
      ? []
      : [
          {
            displayName: adapter.displayName,
            familyId: adapter.familyId,
            runtimeId: adapter.runtimeId,
            task: family.task,
          },
        ];
  });
}

// ---------------------------------------------------------------------------
// deriveModelRowStates
// ---------------------------------------------------------------------------

export function deriveModelRowStates(state: ModelManagerState): ModelRowState[] {
  const {
    catalog,
    installedModels,
    selectedModel,
    selectedTranslationModel,
    activeInstall,
    failedInstall,
  } = state;

  return [...catalog.models].sort(compareCatalogModels).map((model) => {
    return deriveRowState(
      model,
      installedModels,
      model.task === 'tts'
        ? state.selectedTtsModel
        : model.task === 'translation'
          ? (selectedTranslationModel ?? null)
          : selectedModel,
      activeInstall,
      failedInstall,
      state.installRequestPending,
    );
  });
}

function deriveRowState(
  model: CatalogModelRecord,
  installedModels: InstalledModelRecord[],
  selectedModel: SelectedModel | null,
  activeInstall: ActiveInstallInfo | null,
  failedInstall: FailedInstallInfo | null,
  installRequestPending: boolean,
): ModelRowState {
  const installed =
    installedModels.find((m) =>
      matchesModelTriple(m, model.runtimeId, model.familyId, model.modelId),
    ) !== undefined;

  const isSelected =
    selectedModel?.kind === 'catalog_model' &&
    matchesModelTriple(selectedModel, model.runtimeId, model.familyId, model.modelId);

  const thisInstall =
    activeInstall !== null &&
    matchesModelTriple(activeInstall.installUpdate, model.runtimeId, model.familyId, model.modelId)
      ? activeInstall
      : null;

  const isInstalling = thisInstall?.phase === 'installing';
  const isCanceling = thisInstall?.phase === 'canceling' || thisInstall?.phase === 'cancelStuck';

  const hasOtherActiveInstall = activeInstall !== null && thisInstall === null;

  const thisFailure =
    failedInstall !== null &&
    matchesModelTriple(failedInstall.selection, model.runtimeId, model.familyId, model.modelId)
      ? failedInstall
      : null;

  const hasFailed = thisFailure !== null;
  const allowedActions = deriveAllowedActions({
    installed,
    isSelected,
    isInstalling,
    isCanceling,
    hasFailed,
    hasOtherActiveInstall,
    canReinstall: model.task === 'stt' && !installRequestPending && !hasOtherActiveInstall,
    canRecover: installed && model.task === 'stt' && thisInstall?.phase === 'cancelStuck',
  });

  return {
    model,
    installed,
    isSelected,
    isInstalling,
    isCanceling,
    failedInstall: thisFailure,
    allowedActions,
  };
}

function deriveAllowedActions(flags: {
  installed: boolean;
  isSelected: boolean;
  isInstalling: boolean;
  isCanceling: boolean;
  hasFailed: boolean;
  hasOtherActiveInstall: boolean;
  canReinstall: boolean;
  canRecover: boolean;
}): ModelRowAction[] {
  const {
    installed,
    isSelected,
    isInstalling,
    isCanceling,
    hasFailed,
    hasOtherActiveInstall,
    canReinstall,
    canRecover,
  } = flags;

  if (isCanceling) {
    return canRecover ? ['recover', 'details'] : ['details'];
  }

  // Currently installing — cancel and details.
  if (isInstalling) {
    return ['cancel', 'details'];
  }

  // This model's last install failed. Recovery replaces the normal actions so
  // the row itself is the failure report — there is no banner elsewhere.
  if (hasFailed) {
    return ['retry', 'dismiss', 'details'];
  }

  // Not installing this model, and it is not installed.
  if (!installed) {
    // Another model is installing — block install.
    if (hasOtherActiveInstall) {
      return ['details'];
    }

    // No active install — offer install.
    return ['install', 'details'];
  }

  const actions: ModelRowAction[] = isSelected ? ['selected'] : ['use'];
  if (canReinstall) actions.push('reinstall');
  if (!isSelected) actions.push('remove');
  actions.push('details');
  return actions;
}

// ---------------------------------------------------------------------------
// deriveCurrentModelDisplay
// ---------------------------------------------------------------------------

function emptyCurrentModelDisplay(): CurrentModelDisplay {
  return {
    displayName: t('models.current.noneSelected'),
    engineLabel: '',
    detail: t('models.current.noneSelectedDesc'),
    status: 'not_selected',
    sourceLabel: '',
    sizeBytes: null,
    installLocation: null,
    resolvedPath: null,
  };
}

export function deriveCurrentModelDisplay(state: ModelManagerState): CurrentModelDisplay {
  const { selectedModel, catalog, installedModels } = state;

  if (selectedModel === null) {
    return emptyCurrentModelDisplay();
  }

  if (selectedModel.kind === 'external_file') {
    const capabilities = state.selectedModelCapabilities;
    const status = deriveExternalModelStatus(capabilities);
    return {
      displayName: basename(selectedModel.filePath),
      engineLabel: resolveFamilyDisplayName(
        catalog,
        selectedModel.runtimeId,
        selectedModel.familyId,
      ),
      detail: status.detail,
      status: status.status,
      sourceLabel: t('models.current.externalFile'),
      sizeBytes: null,
      installLocation: null,
      resolvedPath: selectedModel.filePath,
    };
  }

  // catalog_model
  const catalogEntry =
    catalog.models.find((m) =>
      matchesModelTriple(m, selectedModel.runtimeId, selectedModel.familyId, selectedModel.modelId),
    ) ?? null;

  const installedModel =
    installedModels.find((m) =>
      matchesModelTriple(m, selectedModel.runtimeId, selectedModel.familyId, selectedModel.modelId),
    ) ?? null;

  const displayName = catalogEntry?.displayName ?? selectedModel.modelId;
  const engineLabel = resolveFamilyDisplayName(
    catalog,
    selectedModel.runtimeId,
    selectedModel.familyId,
  );

  const sizeBytes =
    installedModel?.totalSizeBytes ??
    (catalogEntry !== null ? getTotalModelSize(catalogEntry) : null);

  return {
    displayName,
    engineLabel,
    detail: installedModel !== null ? '' : t('models.current.managedNotInstalled'),
    status: installedModel !== null ? 'installed' : 'not_installed',
    sourceLabel: t('models.current.managedDownload'),
    sizeBytes,
    installLocation: installedModel?.installPath ?? null,
    resolvedPath: installedModel?.runtimePath ?? null,
  };
}

function deriveExternalModelStatus(
  capabilities: ModelManagerState['selectedModelCapabilities'],
): Pick<CurrentModelDisplay, 'detail' | 'status'> {
  switch (capabilities.status) {
    case 'ready':
      return {
        detail: '',
        status: 'external_validated',
      };
    case 'pending':
      return {
        detail: '',
        status: 'checking',
      };
    case 'unavailable':
      return {
        detail: t('models.current.externalUnavailableDesc'),
        status: 'unavailable',
      };
    case 'none':
      return {
        detail: t('models.current.validateBeforeDictating'),
        status: 'external_file',
      };
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function resolveFamilyDisplayName(
  catalog: ModelCatalogRecord,
  runtimeId: RuntimeId,
  familyId: ModelFamilyId,
): string {
  const record = catalog.families.find((f) => f.runtimeId === runtimeId && f.familyId === familyId);
  if (record !== undefined) {
    return record.displayName;
  }
  switch (familyId) {
    case 'cohere_transcribe':
      return 'Cohere Transcribe';
    case 'cohere_transcribe_2':
      return 'Cohere Transcribe 2';
    case 'firefox_translations':
      return 'Firefox Translations';
    case 'tencent_hy_mt':
      return 'Tencent HY-MT 2';
    case 'qwen3_asr':
      return 'Qwen3 ASR';
    case 'moonshine':
      return 'Moonshine';
    case 'nemotron_asr':
      return 'NVIDIA Nemotron ASR';
    case 'parakeet_unified':
      return 'NVIDIA Parakeet Unified';
    case 'pocket_tts':
      return 'Pocket TTS';
    case 'supertonic':
      return 'Supertonic 3';
    case 'whisper':
      return 'Whisper';
  }
}

function compareCatalogModels(left: CatalogModelRecord, right: CatalogModelRecord): number {
  return getTotalModelSize(left) - getTotalModelSize(right);
}
