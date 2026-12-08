import type { App } from 'obsidian';
import { Modal, SearchComponent, Setting, setIcon, setTooltip } from 'obsidian';

import {
  catalogModelSupportsLanguage,
  dictationLanguageLabel,
  formatCatalogLanguageLabel,
} from '../language/dictation-language';
import { formatBytes, formatVoiceLabel } from '../shared/format-utils';
import { t, tPlural } from '../shared/i18n';
import type { UserFeedback } from '../shared/user-feedback';
import { SidecarLifecycleConflictError } from '../sidecar/sidecar-lifecycle-gate';
import { ConfirmModal } from '../ui/confirm-modal';
import { styleDestructiveButton } from '../ui/destructive-button';
import { localizeFamilySummary, localizePickerGroupSummary } from './catalog-localization';
import { formatModelTagLabel } from './model-guidance';
import {
  isCancellingPhase,
  type ModelInstallManager,
  type ModelManagerState,
} from './model-install-manager';
import {
  createInstallProgressElement,
  type InstallProgressState,
  updateInstallProgressElement,
} from './model-install-progress';
import { openModelDetailsModal } from './model-management-modals';
import {
  type CatalogModelRecord,
  getTotalModelSize,
  type ModelFamilyId,
  matchesModelTriple,
  type RuntimeId,
} from './model-management-types';
import { resolveModelPresentationPolicy } from './model-presentation-policy';
import { deriveModelFamilyTabs, deriveModelRowStates, type ModelRowState } from './model-row-state';

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

export type ModelPickerTask = 'stt' | 'translation' | 'tts';
const MODEL_PICKER_TASKS: readonly ModelPickerTask[] = ['stt', 'tts', 'translation'];

export interface ModelPickerOptions {
  initialTask?: ModelPickerTask;
  requireBatchStt?: boolean;
  onChanged?: () => void;
  onClosed?: () => void;
}

export function resolveInitialModelPickerTask(options: ModelPickerOptions): ModelPickerTask {
  return options.initialTask ?? 'stt';
}

export function searchQueryAfterTaskSwitch(
  currentTask: ModelPickerTask,
  nextTask: ModelPickerTask,
  currentQuery: string,
): string {
  return currentTask === nextTask ? currentQuery : '';
}

function taskLabel(task: ModelPickerTask): string {
  switch (task) {
    case 'stt':
      return t('models.manage.dictationModels');
    case 'translation':
      return t('models.manage.translationModels');
    case 'tts':
      return t('models.manage.readAloudModels');
  }
}

export type ModelLanguageFilter = { kind: 'all' } | { kind: 'language'; tag: string };

export interface ModelLanguageOption {
  code: string | null;
  filter: ModelLanguageFilter;
  label: string;
}

export const ALL_MODEL_LANGUAGES: ModelLanguageFilter = { kind: 'all' };

const MODEL_LANGUAGE_ORDER = ['auto', 'en', 'fr', 'de', 'es', 'pt', 'it', 'nl', 'ja'] as const;

export function deriveModelLanguageOptions(
  models: readonly CatalogModelRecord[],
  task: ModelPickerTask,
): ModelLanguageOption[] {
  const languageTags = new Set(
    models.filter((model) => model.task === task).flatMap(modelLanguageTagsForDiscovery),
  );
  const knownTags = MODEL_LANGUAGE_ORDER.filter((tag) => languageTags.delete(tag));
  const remainingTags = [...languageTags].sort((left, right) => left.localeCompare(right));

  return [
    { code: null, filter: ALL_MODEL_LANGUAGES, label: t('models.manage.allLanguages') },
    ...[...knownTags, ...remainingTags].map((tag) => ({
      code: tag === 'auto' ? 'AUTO' : tag.toUpperCase(),
      filter: { kind: 'language' as const, tag },
      label: modelLanguageLabel(tag),
    })),
  ];
}

export function modelMatchesLanguageFilter(
  model: Pick<
    CatalogModelRecord,
    'languageTags' | 'supportsAutomaticLanguageDetection' | 'task' | 'translationSupport'
  >,
  filter: ModelLanguageFilter,
): boolean {
  if (filter.kind === 'all') return true;
  if (model.task === 'stt') {
    return filter.tag === 'auto'
      ? model.supportsAutomaticLanguageDetection
      : model.languageTags.includes(filter.tag);
  }
  if (model.task === 'translation') {
    const support = model.translationSupport;
    if (support?.kind === 'all_to_all') return support.languages.includes(filter.tag);
    if (support?.kind === 'pairs') {
      return support.pairs.some((pair) => pair.source === filter.tag || pair.target === filter.tag);
    }
    return false;
  }
  return model.languageTags.includes(filter.tag);
}

export function modelLanguageTagsForDiscovery(
  model: Pick<
    CatalogModelRecord,
    'languageTags' | 'supportsAutomaticLanguageDetection' | 'task' | 'translationSupport'
  >,
): string[] {
  if (model.task === 'translation') {
    const support = model.translationSupport;
    if (support?.kind === 'all_to_all') return support.languages;
    return (support?.pairs ?? []).flatMap((pair) => [pair.source, pair.target]);
  }
  return model.supportsAutomaticLanguageDetection && model.task === 'stt'
    ? [...model.languageTags, 'auto']
    : model.languageTags;
}

export interface TaskModelAvailability {
  compatibleDownloads: number;
  installed: number;
  task: ModelPickerTask;
}

export function deriveTaskModelAvailability(
  rows: readonly ModelRowState[],
  languageTag: string,
): TaskModelAvailability[] {
  const language = { kind: 'language', tag: languageTag } as const;
  return MODEL_PICKER_TASKS.map((task) => {
    const taskRows = rows.filter(
      (row) => row.model.task === task && modelMatchesLanguageFilter(row.model, language),
    );
    const installed = taskRows.filter((row) => row.installed).length;
    return {
      compatibleDownloads: taskRows.length - installed,
      installed,
      task,
    };
  });
}

interface ManageModelsModalDependencies {
  feedback: Pick<UserFeedback, 'show'>;
  initialTask?: ModelPickerTask;
  requireBatchStt?: boolean;
  manager: ModelInstallManager;
  onChanged: () => void;
  onClosed?: () => void;
  openModelStore?: (path: string) => Promise<void>;
  onRunSetup?: () => void;
}

export function filterModelRowsForPicker(
  rows: readonly ModelRowState[],
  options: {
    activeFamily: ModelFamilyKey | null;
    language: ModelLanguageFilter;
    query: string;
    task: ModelPickerTask;
  },
): ModelRowState[] {
  const query = options.query.trim().toLocaleLowerCase();
  return rows.filter((row) => {
    if (row.model.task !== options.task) return false;
    if (
      options.activeFamily === null ||
      row.model.runtimeId !== options.activeFamily.runtimeId ||
      row.model.familyId !== options.activeFamily.familyId ||
      !modelMatchesLanguageFilter(row.model, options.language)
    ) {
      return false;
    }
    if (query.length === 0) return true;
    return [
      row.model.displayName,
      row.model.summary,
      ...row.model.languageTags,
      ...row.model.uxTags,
    ].some((value) => value.toLocaleLowerCase().includes(query));
  });
}

interface ModelFamilyKey {
  runtimeId: RuntimeId;
  familyId: ModelFamilyId;
}

interface PickerVendorGroupSpec {
  displayName: string;
  groupId: 'cohere' | 'nvidia';
  key: string;
}

const PICKER_VENDOR_GROUPS: Partial<Record<ModelFamilyId, PickerVendorGroupSpec>> = {
  cohere_transcribe: { displayName: 'Cohere', groupId: 'cohere', key: 'vendor:cohere' },
  cohere_transcribe_2: { displayName: 'Cohere', groupId: 'cohere', key: 'vendor:cohere' },
  nemotron_asr: { displayName: 'NVIDIA', groupId: 'nvidia', key: 'vendor:nvidia' },
  parakeet_unified: { displayName: 'NVIDIA', groupId: 'nvidia', key: 'vendor:nvidia' },
};

export interface ModelPickerGroup {
  displayName: string;
  families: ReturnType<typeof deriveModelFamilyTabs>;
  groupId: PickerVendorGroupSpec['groupId'] | null;
  key: string;
}

export function derivePickerFamilies(
  adapters: readonly ReturnType<typeof deriveModelFamilyTabs>[number][],
  rows: readonly ModelRowState[],
  options: { language: ModelLanguageFilter; task: ModelPickerTask },
): ReturnType<typeof deriveModelFamilyTabs> {
  return adapters.filter(
    (adapter) =>
      adapter.task === options.task &&
      rows.some(
        (row) =>
          row.model.task === options.task &&
          row.model.runtimeId === adapter.runtimeId &&
          row.model.familyId === adapter.familyId &&
          modelMatchesLanguageFilter(row.model, options.language),
      ),
  );
}

export function pickerGroupKey(key: ModelFamilyKey): string {
  return PICKER_VENDOR_GROUPS[key.familyId]?.key ?? modelFamilyKey(key);
}

export function derivePickerGroups(
  adapters: readonly ReturnType<typeof deriveModelFamilyTabs>[number][],
  rows: readonly ModelRowState[],
  options: { language: ModelLanguageFilter; task: ModelPickerTask },
): ModelPickerGroup[] {
  const families = derivePickerFamilies(adapters, rows, options);
  const groups: ModelPickerGroup[] = [];
  const byKey = new Map<string, ModelPickerGroup>();
  for (const adapter of families) {
    const vendor = PICKER_VENDOR_GROUPS[adapter.familyId];
    const key = vendor?.key ?? modelFamilyKey(adapter);
    const existing = byKey.get(key);
    if (existing !== undefined) {
      existing.families.push(adapter);
      continue;
    }
    const group: ModelPickerGroup = {
      displayName: vendor?.displayName ?? adapter.displayName,
      families: [adapter],
      groupId: vendor?.groupId ?? null,
      key,
    };
    byKey.set(key, group);
    groups.push(group);
  }
  return groups;
}

export function filterModelRowsForGroup(
  rows: readonly ModelRowState[],
  options: {
    group: ModelPickerGroup;
    language: ModelLanguageFilter;
    query: string;
    task: ModelPickerTask;
  },
): ModelRowState[] {
  const query = options.query.trim().toLocaleLowerCase();
  const groupMatches =
    query.length > 0 && options.group.displayName.toLocaleLowerCase().includes(query);
  return options.group.families.flatMap((family) => {
    const familyMatches =
      groupMatches || (query.length > 0 && family.displayName.toLocaleLowerCase().includes(query));
    return filterModelRowsForPicker(rows, {
      activeFamily: family,
      language: options.language,
      query: familyMatches ? '' : options.query,
      task: options.task,
    });
  });
}

function modelFamilyKey(key: ModelFamilyKey): string {
  return `${key.runtimeId}:${key.familyId}`;
}

// ---------------------------------------------------------------------------
// ManageModelsModal
// ---------------------------------------------------------------------------

export class ManageModelsModal extends Modal {
  private restoreOpener = true;
  private actionInProgress = false;
  private capabilityRetryPending = false;
  private readonly activeLanguages = new Map<ModelPickerTask, ModelLanguageFilter>();
  private readonly openFamilies = new Map<ModelPickerTask, Set<string>>();
  private activeTask: ModelPickerTask;
  private navigationEl: HTMLDivElement | null = null;
  private navigationSignature = '';
  private listContainer: HTMLDivElement | null = null;
  private readonly progressElements = new Map<string, HTMLDivElement>();
  private releaseSubscription: (() => void) | null = null;
  private search: SearchComponent | null = null;
  private searchQuery = '';
  private taskButtons = new Map<ModelPickerTask, HTMLButtonElement>();
  private renderedFailureId: string | null = null;

  constructor(
    app: App,
    private readonly deps: ManageModelsModalDependencies,
  ) {
    super(app);
    this.activeTask = resolveInitialModelPickerTask(deps);
  }

  override onOpen(): void {
    this.restoreOpener = true;
    this.modalEl.addClass('local-stt-manage-models');
    this.setTitle(t('models.manage.title'));
    this.renderContent();

    this.releaseSubscription = this.deps.manager.subscribe(() => {
      this.handleStateChange();
    });
  }

  private renderContent(): void {
    this.contentEl.empty();
    this.progressElements.clear();
    this.navigationEl = null;
    this.navigationSignature = '';
    this.listContainer = null;
    this.search = null;
    this.taskButtons.clear();

    const state = this.deps.manager.getState();
    this.renderedFailureId = state.failedInstall?.failureId ?? null;
    // Reopening with a pending failure must land on the row that reports it,
    // which overrides the caller's preferred initial task.
    this.revealFailedModel(state);

    if (state.loadStatus === 'error' && this.deps.onRunSetup !== undefined) {
      this.renderLoadErrorPanel();
      return;
    }

    const toolbar = this.contentEl.createDiv({ cls: 'local-stt-toolbar' });
    if (state.modelStore.path.length > 0 && this.deps.openModelStore !== undefined) {
      const openModelStore = toolbar.createEl('button', {
        text: t('models.manage.openFolder'),
      });
      openModelStore.addEventListener('click', () => {
        void this.openModelStore(state.modelStore.path);
      });
    }
    const taskSwitcher = toolbar.createDiv({
      attr: { 'aria-label': t('models.manage.taskLabel'), role: 'tablist' },
      cls: 'local-stt-task-switcher',
    });
    for (const [index, task] of MODEL_PICKER_TASKS.entries()) {
      const button = taskSwitcher.createEl('button', {
        attr: {
          'aria-selected': String(task === this.activeTask),
          role: 'tab',
          tabindex: task === this.activeTask ? '0' : '-1',
          type: 'button',
        },
        cls: 'local-stt-task-switcher__button',
        text: taskLabel(task),
      });
      button.toggleClass('is-active', task === this.activeTask);
      button.addEventListener('click', () => this.switchTask(task));
      button.addEventListener('keydown', (event) => {
        const nextIndex = resolveTabNavigationIndex(index, event.key, MODEL_PICKER_TASKS.length);
        if (nextIndex === null) return;
        event.preventDefault();
        const nextTask = MODEL_PICKER_TASKS[nextIndex];
        if (nextTask === undefined) return;
        this.switchTask(nextTask);
        this.taskButtons.get(nextTask)?.focus();
      });
      this.taskButtons.set(task, button);
    }
    const searchLabel = t('models.manage.searchPlaceholder', {
      task: taskLabel(this.activeTask),
    });
    const controls = this.contentEl.createDiv({ cls: 'local-stt-model-controls' });
    const searchHost = controls.createDiv({ cls: 'local-stt-model-search' });
    this.search = new SearchComponent(searchHost)
      .setPlaceholder(searchLabel)
      .setValue(this.searchQuery)
      .onChange((value) => {
        this.searchQuery = value;
        this.renderModelList();
      });
    this.search.inputEl.setAttribute('aria-label', searchLabel);

    this.navigationEl = controls.createDiv({ cls: 'local-stt-model-language' });
    this.listContainer = this.contentEl.createDiv({ cls: 'local-stt-model-list' });
    this.renderNavigation();
    this.renderModelList();
  }

  private renderLoadErrorPanel(): void {
    const panel = this.contentEl.createDiv({ cls: 'local-stt-empty-panel' });
    const iconWrap = panel.createDiv({ cls: 'local-stt-empty-panel__icon' });
    setIcon(iconWrap, 'download-cloud');
    panel.createEl('h3', { text: t('models.manage.loadFailedTitle') });
    panel.createEl('p', {
      text: t('models.manage.loadFailedDesc'),
    });
    const actions = panel.createDiv({ cls: 'local-stt-empty-panel__actions' });
    actions
      .createEl('button', { cls: 'mod-cta', text: t('models.manage.runSetup') })
      .addEventListener('click', () => {
        this.restoreOpener = false;
        this.close();
        this.deps.onRunSetup?.();
      });
    actions.createEl('button', { text: t('common.tryAgain') }).addEventListener('click', () => {
      void this.deps.manager.init();
    });
  }

  override onClose(): void {
    this.releaseSubscription?.();
    this.releaseSubscription = null;
    this.actionInProgress = false;
    this.capabilityRetryPending = false;
    this.navigationEl = null;
    this.navigationSignature = '';
    this.listContainer = null;
    this.search = null;
    this.taskButtons.clear();
    this.progressElements.clear();
    this.renderedFailureId = null;
    this.contentEl.empty();
    if (this.restoreOpener && this.deps.onClosed !== undefined) queueMicrotask(this.deps.onClosed);
  }

  // -------------------------------------------------------------------------
  // Task and navigation controls
  // -------------------------------------------------------------------------

  private switchTask(task: ModelPickerTask): void {
    if (task === this.activeTask) return;
    this.setActiveTask(task);
    this.renderNavigation();
    this.renderModelList();
  }

  /**
   * Moves the browser to `task` without rendering, so callers that are about to
   * build the toolbar from scratch and callers reacting to a state change can
   * share one definition of what switching tasks means.
   */
  private setActiveTask(task: ModelPickerTask): void {
    if (task === this.activeTask) return;
    this.searchQuery = searchQueryAfterTaskSwitch(this.activeTask, task, this.searchQuery);
    this.activeTask = task;
    if (this.search !== null) {
      this.search.setValue('');
      const placeholder = t('models.manage.searchPlaceholder', { task: taskLabel(task) });
      this.search.setPlaceholder(placeholder);
      this.search.inputEl.setAttribute('aria-label', placeholder);
    }
    for (const [candidate, button] of this.taskButtons) {
      button.toggleClass('is-active', candidate === task);
      button.setAttribute('aria-selected', String(candidate === task));
      button.setAttribute('tabindex', candidate === task ? '0' : '-1');
    }
  }

  private renderNavigation(): void {
    if (this.navigationEl === null) return;
    const focused = this.navigationEl.ownerDocument.activeElement;
    const restoreFocus = focused !== null && this.navigationEl.contains(focused);
    this.navigationEl.empty();
    const options = deriveModelLanguageOptions(
      this.getRunnableRows().map((row) => row.model),
      this.activeTask,
    );
    const language = this.getActiveLanguage();
    const label = t('models.manage.languagesLabel');
    new Setting(this.navigationEl).setName(label).addDropdown((dropdown) => {
      dropdown.selectEl.setAttribute('aria-label', label);
      for (const option of options) {
        dropdown.addOption(option.filter.kind === 'all' ? '' : option.filter.tag, option.label);
      }
      if (
        language.kind === 'language' &&
        !options.some((option) => languageFiltersEqual(option.filter, language))
      ) {
        dropdown.addOption(language.tag, modelLanguageLabel(language.tag));
      }
      dropdown.setValue(language.kind === 'all' ? '' : language.tag);
      dropdown.onChange((value) => {
        this.activeLanguages.set(
          this.activeTask,
          value === '' ? ALL_MODEL_LANGUAGES : { kind: 'language', tag: value },
        );
        this.renderModelList();
      });
    });
    this.navigationSignature = this.buildNavigationSignature();
    if (restoreFocus) this.navigationEl.querySelector('select')?.focus();
  }

  private getOpenFamilies(
    groups: readonly ModelPickerGroup[],
    state: Readonly<ModelManagerState>,
  ): Set<string> {
    let open = this.openFamilies.get(this.activeTask);
    if (open !== undefined) return open;
    open = new Set();
    const selected =
      this.activeTask === 'stt'
        ? state.selectedModel
        : this.activeTask === 'tts'
          ? state.selectedTtsModel
          : state.selectedTranslationModel;
    const selectedIsEligible =
      selected?.kind === 'catalog_model' &&
      this.getRunnableRows().some(
        (row) =>
          row.model.task === this.activeTask &&
          matchesModelTriple(row.model, selected.runtimeId, selected.familyId, selected.modelId) &&
          modelMatchesLanguageFilter(row.model, this.getActiveLanguage()),
      );
    const initial =
      selected?.kind === 'catalog_model' && selectedIsEligible
        ? groups.find((group) =>
            group.families.some(
              (adapter) =>
                adapter.runtimeId === selected.runtimeId && adapter.familyId === selected.familyId,
            ),
          )
        : undefined;
    const first = initial ?? groups[0];
    if (first === undefined) return open;
    open.add(first.key);
    this.openFamilies.set(this.activeTask, open);
    return open;
  }

  // -------------------------------------------------------------------------
  // Model list
  // -------------------------------------------------------------------------

  private renderLanguageAvailability(): void {
    const activeLanguage = this.getActiveLanguage();
    if (this.listContainer === null || activeLanguage.kind === 'all') return;
    const panel = this.listContainer.createDiv({ cls: 'local-stt-language-availability' });
    panel.createEl('h3', {
      text: t('models.manage.languageAvailabilityTitle', {
        language: modelLanguageLabel(activeLanguage.tag),
      }),
    });
    for (const availability of deriveTaskModelAvailability(
      this.getRunnableRows(),
      activeLanguage.tag,
    )) {
      panel.createEl('p', {
        text: `${taskLabel(availability.task)}: ${formatTaskModelAvailability(availability)}`,
      });
    }
  }

  private renderModelList(): void {
    if (this.listContainer === null) {
      return;
    }

    const active = this.listContainer.ownerDocument.activeElement;
    const focused = active !== null && this.listContainer.contains(active) ? active : null;
    const family = focused?.closest('.local-stt-model-family');
    const row = focused?.closest('[data-model-key]');
    const familyKey = family?.getAttribute('data-family-key');
    const modelKey = row?.getAttribute('data-model-key');
    const action = focused?.getAttribute('data-model-action');
    this.renderModelListContent();
    if (familyKey === null || familyKey === undefined) return;
    const families = [
      ...this.listContainer.querySelectorAll<HTMLElement>('.local-stt-model-family'),
    ];
    const failure = this.deps.manager.getState().failedInstall;
    const nextFamily =
      families.find((candidate) => candidate.getAttribute('data-family-key') === familyKey) ??
      (failure === null
        ? undefined
        : families.find(
            (candidate) =>
              candidate.getAttribute('data-family-key') === pickerGroupKey(failure.selection),
          ));
    if (nextFamily === undefined) return;
    const nextRow =
      modelKey == null
        ? undefined
        : [...nextFamily.querySelectorAll<HTMLElement>('[data-model-key]')].find(
            (candidate) => candidate.getAttribute('data-model-key') === modelKey,
          );
    const button =
      action == null
        ? undefined
        : [...(nextRow?.querySelectorAll<HTMLElement>('[data-model-action]') ?? [])].find(
            (candidate) => candidate.getAttribute('data-model-action') === action,
          );
    if (button !== undefined && !button.hasAttribute('disabled')) button.focus();
    else nextFamily.querySelector<HTMLElement>('summary')?.focus();
  }

  private renderModelListContent(): void {
    if (this.listContainer === null) return;

    this.listContainer.empty();
    this.progressElements.clear();

    const state = this.deps.manager.getState();

    if (state.capabilityLoadError != null || this.capabilityRetryPending) {
      this.renderCapabilityErrorPanel(state.capabilityLoadError ?? '');
      return;
    }

    if (state.loadStatus === 'loading') {
      this.listContainer.createEl('p', { text: t('models.manage.loadingCatalog') });
      return;
    }

    if (state.loadStatus === 'error') {
      this.listContainer.createEl('p', {
        text: t('models.manage.loadCatalogFailed'),
      });
      return;
    }

    if (this.deps.requireBatchStt === true && this.activeTask === 'stt') {
      this.listContainer.createEl('p', {
        cls: 'setting-item-description',
        text: t('settings.speakerLabels.batchPickerGuidance'),
      });
    }
    this.renderLanguageAvailability();
    const rows = this.getRunnableRows();
    const groups = derivePickerGroups(deriveModelFamilyTabs(state), rows, {
      language: this.getActiveLanguage(),
      task: this.activeTask,
    });
    const open = this.getOpenFamilies(groups, state);
    const searching = this.searchQuery.trim().length > 0;
    let shown = 0;
    for (const group of groups) {
      const groupRows = filterModelRowsForGroup(rows, {
        group,
        language: this.getActiveLanguage(),
        query: this.searchQuery,
        task: this.activeTask,
      });
      if (groupRows.length === 0) continue;
      shown += 1;
      const key = group.key;
      const details = this.listContainer.createEl('details', { cls: 'local-stt-model-family' });
      details.setAttribute('data-family-key', key);
      details.open = searching || open.has(key);
      const summary = details.createEl('summary', { text: group.displayName });
      summary.addEventListener('click', () => {
        if (this.searchQuery.trim().length > 0) return;
        if (details.open) open.delete(key);
        else open.add(key);
      });
      const summaryText = this.resolvePickerGroupSummary(group, groupRows, state);
      if (summaryText.length > 0) {
        details.createEl('p', {
          cls: 'local-stt-family-summary',
          text: summaryText,
        });
      }
      for (const row of groupRows) {
        const container = details.createDiv({ cls: 'local-stt-model-row-container' });
        container.setAttribute('data-model-key', getRowKey(row));
        this.renderRow(row, container);
      }
    }
    if (shown === 0) {
      this.listContainer.createEl('p', {
        cls: 'local-stt-empty-state',
        text: t(
          searching
            ? 'models.manage.noSearchResults'
            : this.getActiveLanguage().kind === 'all'
              ? 'models.manage.noneAvailable'
              : 'models.manage.noneForLanguage',
        ),
      });
    }
  }

  private renderCapabilityErrorPanel(message: string): void {
    if (this.listContainer === null) return;
    const panel = this.listContainer.createDiv({ cls: 'local-stt-empty-panel' });
    panel.createEl('h3', { text: t('models.manage.capabilitiesUnavailableTitle') });
    panel.createEl('p', { text: t('models.manage.capabilitiesUnavailableDesc') });
    const actions = panel.createDiv({ cls: 'local-stt-empty-panel__actions' });
    const pending =
      this.capabilityRetryPending || this.deps.manager.getState().loadStatus === 'loading';
    const retry = actions.createEl('button', {
      cls: 'mod-cta',
      text: t(pending ? 'models.manage.capabilitiesChecking' : 'models.manage.capabilitiesRetry'),
    });
    retry.disabled = pending;
    retry.addEventListener('click', () => {
      if (pending) return;
      this.capabilityRetryPending = true;
      this.renderModelList();
      void this.deps.manager.init();
    });
    if (message.length > 0) {
      panel.createEl('p', { cls: 'local-stt-model-warning', text: message });
    }
  }

  private renderRow(row: ModelRowState, container: HTMLDivElement): void {
    container.empty();

    const setting = new Setting(container);
    setting.setClass('local-stt-model-row');
    setting.setName(row.model.displayName);
    const selectedLanguage = this.deps.manager.getDictationLanguage();
    const supportsSelectedLanguage =
      row.model.task !== 'stt' || catalogModelSupportsLanguage(row.model, selectedLanguage);

    // Description: install progress when installing/canceling, the same bar in
    // its failed state when the last install for this model failed, tags + size
    // otherwise.
    if (row.isInstalling || row.isCanceling) {
      const progressState = this.buildProgressState(row);
      if (progressState !== null) {
        const progressEl = createInstallProgressElement(progressState);
        this.progressElements.set(getRowKey(row), progressEl);
        const fragment = createFragment();
        fragment.append(progressEl);
        setting.setDesc(fragment);
      }
    } else if (row.failedInstall !== null) {
      // Deliberately not registered in `progressElements`: a failure is a
      // settled state with nothing left to tick.
      const fragment = createFragment();
      fragment.append(
        createInstallProgressElement({
          details: null,
          downloadedBytes: null,
          isCancelling: false,
          message: row.failedInstall.message,
          state: 'failed',
          totalBytes: null,
        }),
      );
      setting.setDesc(fragment);
    } else {
      const tags = this.buildTagsFragment(row.model, row.installed);
      if (!supportsSelectedLanguage) {
        tags.createDiv({
          cls: 'local-stt-model-warning',
          text: t('models.manage.unsupportedLanguage', {
            language: dictationLanguageLabel(selectedLanguage),
          }),
        });
      }
      setting.setDesc(tags);
    }
    if (
      row.installed &&
      row.model.task === 'stt' &&
      (row.isInstalling || row.isCanceling || row.failedInstall !== null)
    ) {
      setting.descEl.createDiv({ text: t('models.manage.reinstallDesc') });
    }

    // Action buttons based on allowedActions.
    for (const action of row.allowedActions) {
      switch (action) {
        case 'install':
          setting.addButton((button) => {
            button.buttonEl.setAttribute('data-model-action', action);
            button
              .setCta()
              .setButtonText(t('common.install'))
              .setDisabled(this.actionInProgress || !supportsSelectedLanguage)
              .onClick(() => {
                this.requestModelInstall(row.model);
              });
          });
          break;

        case 'use':
          setting.addButton((button) => {
            button.buttonEl.setAttribute('data-model-action', action);
            button
              .setCta()
              .setButtonText(t('models.manage.use'))
              .setDisabled(this.actionInProgress || !supportsSelectedLanguage)
              .onClick(() => {
                void this.runAction(
                  async () => {
                    const result = await this.deps.manager.select({
                      familyId: row.model.familyId,
                      kind: 'catalog_model',
                      modelId: row.model.modelId,
                      runtimeId: row.model.runtimeId,
                    });
                    if (!result.committed) return false;
                    this.close();
                    return true;
                  },
                  {
                    failureMessage: t('models.manage.selectFailed'),
                    successMessage: t('models.manage.selectedNotice'),
                  },
                );
              });
          });
          break;

        case 'selected':
          setting.addButton((button) => {
            button.buttonEl.setAttribute('data-model-action', action);
            button.setButtonText(t('models.manage.selected')).setDisabled(true);
          });
          break;

        case 'reinstall':
          setting.addButton((button) => {
            button.buttonEl.setAttribute('data-model-action', action);
            setTooltip(button.buttonEl, t('models.manage.reinstallDesc'));
            button
              .setButtonText(t('models.manage.reinstall'))
              .setDisabled(this.actionInProgress || !supportsSelectedLanguage)
              .onClick(() => this.requestModelInstall(row.model));
          });
          break;

        case 'cancel':
          setting.addButton((button) => {
            button.buttonEl.setAttribute('data-model-action', action);
            if (row.isCanceling) {
              button.setButtonText(t('models.manage.cancelling')).setDisabled(true);
            } else {
              button
                .setCta()
                .setButtonText(t('common.cancel'))
                .setDisabled(this.actionInProgress)
                .onClick(() => {
                  void this.runAction(async () => {
                    await this.deps.manager.cancel();
                  });
                });
            }
          });
          break;

        case 'remove':
          setting.addButton((button) => {
            button.buttonEl.setAttribute('data-model-action', action);
            styleDestructiveButton(button)
              .setButtonText(t('common.remove'))
              .setDisabled(this.actionInProgress)
              .onClick(() => {
                void this.runAction(
                  async () => {
                    await this.deps.manager.remove({
                      familyId: row.model.familyId,
                      kind: 'catalog_model',
                      modelId: row.model.modelId,
                      runtimeId: row.model.runtimeId,
                    });
                  },
                  {
                    failureMessage: t('models.manage.removeFailed'),
                    successMessage: t('models.manage.removedNotice'),
                  },
                );
              });
          });
          break;

        case 'recover':
          setting.descEl.createDiv({ text: t('models.manage.reinstallRecoveryDesc') });
          setting.addButton((button) => {
            button.buttonEl.setAttribute('data-model-action', action);
            button
              .setButtonText(t('models.manage.reinstallRecover'))
              .setDisabled(this.actionInProgress)
              .onClick(() => {
                void this.runAction(async () => this.deps.manager.dismissCancelStuck(), {
                  failureMessage: t('models.manage.reinstallRecoveryFailed'),
                });
              });
          });
          break;

        case 'retry':
          setting.addButton((button) => {
            button.buttonEl.setAttribute('data-model-action', action);
            const failureId = row.failedInstall?.failureId ?? null;
            button
              .setCta()
              .setButtonText(t('models.manage.retryInstall'))
              .setDisabled(
                this.actionInProgress ||
                  failureId === null ||
                  this.deps.manager.getState().activeInstall !== null ||
                  this.deps.manager.getState().installRequestPending,
              )
              .onClick(() => {
                if (failureId === null) return;
                void this.runAction(
                  async () => {
                    await this.deps.manager.retryFailedInstall(failureId);
                  },
                  { failureMessage: t('models.manage.installStartFailed') },
                );
              });
          });
          break;

        case 'dismiss':
          setting.addButton((button) => {
            button.buttonEl.setAttribute('data-model-action', action);
            const failureId = row.failedInstall?.failureId ?? null;
            button
              .setButtonText(t('models.manage.dismissInstallFailure'))
              .setDisabled(
                this.actionInProgress ||
                  failureId === null ||
                  this.deps.manager.getState().installRequestPending,
              )
              .onClick(() => {
                if (failureId === null) return;
                this.deps.manager.dismissFailedInstall(failureId);
              });
          });
          break;

        case 'details':
          setting.addExtraButton((button) => {
            button.extraSettingsEl.setAttribute('data-model-action', action);
            button
              .setIcon('info')
              .setTooltip(t('models.manage.details'))
              .onClick(() => {
                const state = this.deps.manager.getState();
                openModelDetailsModal(this.app, state, {
                  familyId: row.model.familyId,
                  kind: 'catalog_model',
                  modelId: row.model.modelId,
                  runtimeId: row.model.runtimeId,
                });
              });
          });
          break;
      }
    }

    if (row.installed && row.model.task === 'tts') {
      this.renderVoiceManagement(row, container);
    }
  }

  private renderVoiceManagement(row: ModelRowState, container: HTMLDivElement): void {
    const optionalVoices = row.model.artifacts.filter(
      (candidate) => candidate.role === 'voice' && !candidate.required,
    );
    if (optionalVoices.length === 0) return;
    const details = container.createEl('details', { cls: 'local-stt-voice-management' });
    details.createEl('summary', { text: t('models.manage.manageVoices') });
    const installed = this.deps.manager
      .getState()
      .installedModels.find((model) =>
        matchesModelTriple(model, row.model.runtimeId, row.model.familyId, row.model.modelId),
      );
    const missingOptionalVoices = optionalVoices.filter(
      (artifact) =>
        artifact.voiceId !== undefined &&
        !(installed?.installedVoiceIds.includes(artifact.voiceId) ?? false),
    );
    if (missingOptionalVoices.length > 1) {
      new Setting(details)
        .setName(t('models.manage.installAllVoices'))
        .setDesc(t('models.manage.installAllVoicesDesc', { count: missingOptionalVoices.length }))
        .addButton((button) => {
          button
            .setButtonText(t('common.install'))
            .setCta()
            .setDisabled(this.actionInProgress)
            .onClick(() => {
              void this.runAction(
                async () => {
                  await this.deps.manager.install(
                    {
                      familyId: row.model.familyId,
                      kind: 'catalog_model',
                      modelId: row.model.modelId,
                      runtimeId: row.model.runtimeId,
                    },
                    missingOptionalVoices.map((artifact) => artifact.artifactId),
                  );
                },
                { failureMessage: t('models.manage.installStartFailed') },
              );
            });
        });
    }
    for (const artifact of optionalVoices) {
      const voiceId = artifact.voiceId;
      if (voiceId === undefined) continue;
      const voiceSetting = new Setting(details)
        .setName(formatVoiceLabel(voiceId))
        .setDesc(t('models.manage.optionalVoice'));
      voiceSetting.setClass('local-stt-voice-row');
      if (installed?.installedVoiceIds.includes(voiceId) ?? false) {
        voiceSetting.addButton((button) => {
          button.setButtonText(t('models.manage.voiceInstalled')).setDisabled(true);
        });
      } else {
        voiceSetting.addButton((button) => {
          button
            .setButtonText(t('common.install'))
            .setDisabled(this.actionInProgress)
            .onClick(() => {
              void this.runAction(
                async () => {
                  await this.deps.manager.install(
                    {
                      familyId: row.model.familyId,
                      kind: 'catalog_model',
                      modelId: row.model.modelId,
                      runtimeId: row.model.runtimeId,
                    },
                    [artifact.artifactId],
                  );
                },
                { failureMessage: t('models.manage.installStartFailed') },
              );
            });
        });
      }
    }
  }

  private requestModelInstall(model: CatalogModelRecord): void {
    const confirmation = resolveModelPresentationPolicy(model).installConfirmation;
    const reinstalling =
      model.task === 'stt' &&
      this.deps.manager
        .getState()
        .installedModels.some((installed) =>
          matchesModelTriple(installed, model.runtimeId, model.familyId, model.modelId),
        );
    const install = async (): Promise<void> => {
      await this.runAction(
        async () => {
          const selection = {
            familyId: model.familyId,
            kind: 'catalog_model' as const,
            modelId: model.modelId,
            runtimeId: model.runtimeId,
          };
          if (reinstalling) await this.deps.manager.reinstall(selection);
          else await this.deps.manager.install(selection);
        },
        {
          failureMessage: t(
            reinstalling
              ? 'models.manage.reinstallStartFailed'
              : 'models.manage.installStartFailed',
          ),
        },
      );
    };
    if (confirmation === null) {
      void install();
      return;
    }
    new ConfirmModal(this.app, {
      confirmLabel: confirmation.confirmLabel,
      ...(confirmation.link === null ? {} : { link: confirmation.link }),
      message: confirmation.message,
      onConfirm: install,
      title: confirmation.title,
    }).open();
  }

  // -------------------------------------------------------------------------
  // State change handler
  // -------------------------------------------------------------------------

  private handleStateChange(): void {
    const state = this.deps.manager.getState();
    if (state.loadStatus !== 'loading') this.capabilityRetryPending = false;

    // If we're currently in the sidecar-required panel (listContainer === null)
    // or the state has just transitioned into error mode, do a full re-render
    // so the layout matches the load status.
    if (
      this.listContainer === null ||
      (state.loadStatus === 'error' && this.deps.onRunSetup !== undefined)
    ) {
      this.renderContent();
      return;
    }

    const priorFailureId = this.renderedFailureId;
    const nextFailureId = state.failedInstall?.failureId ?? null;
    if (priorFailureId !== nextFailureId) {
      this.renderedFailureId = nextFailureId;
      // The failure is reported on the model's own row, so that row has to be
      // reachable — otherwise an active tab, language, or search filter would
      // swallow the only report the user gets.
      this.revealFailedModel(state);
      this.renderNavigation();
      this.renderModelList();
      return;
    }

    if (this.navigationSignature !== this.buildNavigationSignature()) {
      this.renderNavigation();
      this.renderModelList();
      return;
    }

    const { activeInstall } = state;

    // Fast path: if an install is active for a visible row, try in-place
    // progress update instead of full re-render.
    if (activeInstall !== null) {
      const key = installTripleKey(activeInstall.installUpdate);
      const existingProgressEl = this.progressElements.get(key);

      if (
        existingProgressEl !== null &&
        existingProgressEl !== undefined &&
        activeInstall.phase !== 'cancelStuck'
      ) {
        updateInstallProgressElement(existingProgressEl, {
          ...activeInstall.installUpdate,
          isCancelling: isCancellingPhase(activeInstall.phase),
        });
        return;
      }

      // Hidden models do not affect the displayed rows, including when a
      // search excludes them. Keep open controls and focus intact.
      const visible = [
        ...this.listContainer.querySelectorAll('.local-stt-model-row-container'),
      ].some((row) => row.getAttribute('data-model-key') === key);
      if (!visible) {
        return;
      }
    }

    this.renderModelList();
  }

  // -------------------------------------------------------------------------
  // Action runner
  // -------------------------------------------------------------------------

  private async runAction(
    action: () => Promise<unknown>,
    messages: { failureMessage?: string; successMessage?: string } = {},
  ): Promise<void> {
    if (this.actionInProgress) {
      return;
    }

    this.actionInProgress = true;
    this.renderModelList();

    try {
      const committed = await action();
      if (committed === false) return;
      if (messages.successMessage !== undefined) {
        this.deps.feedback.show({ intent: 'success', message: messages.successMessage });
      }
      this.deps.onChanged();
    } catch (error) {
      // A busy engine is not a failed action: the model is untouched and the
      // same click works once playback stops. Saying "could not remove" here
      // would send the user looking for a problem with the model.
      if (error instanceof SidecarLifecycleConflictError) {
        this.deps.feedback.show({
          intent: 'warning',
          message:
            error.activeKind === 'mutation'
              ? t('settings.sidecar.operationInProgress')
              : t('models.manage.stopSpeechFirst'),
        });
      } else if (messages.failureMessage !== undefined) {
        this.deps.feedback.show({
          cause: error,
          intent: 'error',
          message: messages.failureMessage,
        });
      }
    } finally {
      this.actionInProgress = false;
      this.renderModelList();
    }
  }

  private async openModelStore(path: string): Promise<void> {
    try {
      await this.deps.openModelStore?.(path);
    } catch (error) {
      this.deps.feedback.show({
        cause: error,
        intent: 'error',
        message: t('models.manage.openFolderFailed'),
      });
    }
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  /**
   * Points the browser at the model whose install just failed. Silent when
   * there is no failure or the model left the catalog.
   */
  private revealFailedModel(state: Readonly<ModelManagerState>): void {
    const failure = state.failedInstall;
    if (failure === null) return;

    const model = state.catalog.models.find((candidate) =>
      matchesModelTriple(
        candidate,
        failure.selection.runtimeId,
        failure.selection.familyId,
        failure.selection.modelId,
      ),
    );
    if (model === undefined) return;
    if (
      this.deps.requireBatchStt === true &&
      model.task === 'stt' &&
      !this.getRunnableRows().some((row) =>
        matchesModelTriple(row.model, model.runtimeId, model.familyId, model.modelId),
      )
    )
      return;

    this.setActiveTask(model.task);
    const open = this.openFamilies.get(model.task) ?? new Set<string>();
    open.add(pickerGroupKey(model));
    this.openFamilies.set(model.task, open);
    if (!modelMatchesLanguageFilter(model, this.getActiveLanguage())) {
      this.activeLanguages.set(this.activeTask, ALL_MODEL_LANGUAGES);
    }
    if (this.searchQuery.trim().length > 0) {
      this.searchQuery = '';
      this.search?.setValue('');
    }
  }

  private resolvePickerGroupSummary(
    group: ModelPickerGroup,
    groupRows: readonly ModelRowState[],
    state: Readonly<ModelManagerState>,
  ): string {
    const visibleFamilies = group.families.filter((member) =>
      groupRows.some(
        (row) => row.model.runtimeId === member.runtimeId && row.model.familyId === member.familyId,
      ),
    );
    if (group.groupId !== null && visibleFamilies.length > 1) {
      return localizePickerGroupSummary(group.groupId, '');
    }
    const single = visibleFamilies[0] ?? group.families[0];
    if (single === undefined) return '';
    const family = state.catalog.families.find(
      (candidate) =>
        candidate.task === this.activeTask &&
        candidate.runtimeId === single.runtimeId &&
        candidate.familyId === single.familyId,
    );
    if (family === undefined || family.summary.length === 0) return '';
    return localizeFamilySummary(family.familyId, family.summary);
  }

  private getActiveLanguage(): ModelLanguageFilter {
    return this.activeLanguages.get(this.activeTask) ?? ALL_MODEL_LANGUAGES;
  }

  private buildNavigationSignature(): string {
    return buildModelNavigationSignature(this.deps.manager.getState());
  }

  private getRunnableRows(): ModelRowState[] {
    const state = this.deps.manager.getState();
    return deriveModelRowStates(state).filter((row) =>
      state.compiledAdapters.some(
        (adapter) =>
          adapter.runtimeId === row.model.runtimeId &&
          adapter.familyId === row.model.familyId &&
          (this.deps.requireBatchStt !== true ||
            row.model.task !== 'stt' ||
            adapter.familyCapabilities?.supportsStreaming === false),
      ),
    );
  }

  private buildProgressState(row: ModelRowState): InstallProgressState | null {
    const state = this.deps.manager.getState();
    const { activeInstall } = state;

    if (activeInstall === null) {
      return null;
    }

    if (
      activeInstall.installUpdate.runtimeId !== row.model.runtimeId ||
      activeInstall.installUpdate.familyId !== row.model.familyId ||
      activeInstall.installUpdate.modelId !== row.model.modelId
    ) {
      return null;
    }

    return {
      ...activeInstall.installUpdate,
      isCancelling: isCancellingPhase(activeInstall.phase),
    };
  }

  private buildTagsFragment(model: CatalogModelRecord, installed: boolean): DocumentFragment {
    const frag = createFragment();
    const tagsContainer = frag.createSpan({ cls: 'local-stt-tags' });
    tagsContainer.createSpan({
      text: t(installed ? 'models.manage.installed' : 'models.manage.downloadable'),
    });
    const activeLanguage = this.getActiveLanguage();
    if (activeLanguage.kind !== 'all') {
      tagsContainer.createSpan({
        text: t('models.manage.compatibleLanguage', {
          language: modelLanguageLabel(activeLanguage.tag),
        }),
      });
    }
    const policy = resolveModelPresentationPolicy(model);

    for (const tag of model.uxTags) {
      const policyBadge = policy.badges.find((badge) => badge.tag === tag);
      tagsContainer.createSpan({
        cls:
          policyBadge?.tone === 'warning'
            ? 'local-stt-tag local-stt-tag--warning'
            : 'local-stt-tag',
        text: policyBadge?.label ?? formatModelTagLabel(tag),
      });
    }

    const totalSize = getTotalModelSize(model);
    if (totalSize > 0) {
      tagsContainer.createSpan({
        cls: 'local-stt-tag local-stt-tag--size',
        text: formatBytes(totalSize),
      });
    }

    if (policy.warning !== null) {
      frag.createDiv({ cls: 'local-stt-model-warning', text: policy.warning });
    }

    return frag;
  }
}

export function buildModelNavigationSignature(state: Readonly<ModelManagerState>): string {
  const runnableRows = deriveModelRowStates(state).filter((row) =>
    state.compiledAdapters.some(
      (adapter) =>
        adapter.runtimeId === row.model.runtimeId && adapter.familyId === row.model.familyId,
    ),
  );
  return JSON.stringify({
    adapters: state.compiledAdapters.map((adapter) => {
      const family = state.catalog.families.find(
        (candidate) =>
          candidate.runtimeId === adapter.runtimeId && candidate.familyId === adapter.familyId,
      );
      return [
        adapter.runtimeId,
        adapter.familyId,
        adapter.familyCapabilities?.task ?? family?.task ?? null,
        adapter.familyCapabilities?.supportsStreaming ?? false,
      ];
    }),
    catalogVersion: state.catalog.catalogVersion,
    models: runnableRows.map((row) => [
      row.model.runtimeId,
      row.model.familyId,
      row.model.modelId,
      row.model.task,
      modelLanguageTagsForDiscovery(row.model),
    ]),
  });
}

function formatTaskModelAvailability(availability: TaskModelAvailability): string {
  if (availability.installed + availability.compatibleDownloads === 0) {
    return t('models.manage.languageAvailability_none');
  }
  const installed = tPlural(
    availability.installed,
    {
      one: 'models.manage.languageAvailability_installed_one',
      other: 'models.manage.languageAvailability_installed_other',
    },
    { count: availability.installed },
  );
  if (availability.compatibleDownloads === 0) return installed;
  const downloads = tPlural(
    availability.compatibleDownloads,
    {
      one: 'models.manage.languageAvailability_downloads_one',
      other: 'models.manage.languageAvailability_downloads_other',
    },
    { count: availability.compatibleDownloads },
  );
  return `${installed} · ${downloads}`;
}

export function resolveTabNavigationIndex(
  currentIndex: number,
  key: string,
  optionCount: number,
): number | null {
  if (optionCount <= 0) return null;
  const last = optionCount - 1;
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      return currentIndex === last ? 0 : currentIndex + 1;
    case 'ArrowUp':
    case 'ArrowLeft':
      return currentIndex === 0 ? last : currentIndex - 1;
    case 'Home':
      return 0;
    case 'End':
      return last;
    default:
      return null;
  }
}

function languageFiltersEqual(left: ModelLanguageFilter, right: ModelLanguageFilter): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'all') return true;
  return right.kind === 'language' && left.tag === right.tag;
}

function modelLanguageLabel(tag: string): string {
  return tag === 'auto'
    ? t('settings.dictationLanguage.autoDetect')
    : formatCatalogLanguageLabel(tag);
}

function getRowKey(row: ModelRowState): string {
  return `${row.model.runtimeId}:${row.model.familyId}:${row.model.modelId}`;
}

function installTripleKey(update: {
  runtimeId: RuntimeId;
  familyId: ModelFamilyId;
  modelId: string;
}): string {
  return `${update.runtimeId}:${update.familyId}:${update.modelId}`;
}
