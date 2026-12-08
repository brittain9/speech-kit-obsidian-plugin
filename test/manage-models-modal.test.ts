import { describe, expect, it, vi } from 'vitest';

import {
  ALL_MODEL_LANGUAGES,
  buildModelNavigationSignature,
  deriveModelLanguageOptions,
  derivePickerFamilies,
  derivePickerGroups,
  deriveTaskModelAvailability,
  filterModelRowsForGroup,
  filterModelRowsForPicker,
  ManageModelsModal,
  modelMatchesLanguageFilter,
  resolveInitialModelPickerTask,
  resolveTabNavigationIndex,
  searchQueryAfterTaskSwitch,
} from '../src/models/manage-models-modal';
import type { ModelInstallManager, ModelManagerState } from '../src/models/model-install-manager';
import { ExternalModelFileModal, ModelDetailsModal } from '../src/models/model-management-modals';
import type {
  CatalogModelRecord,
  ModelFamilyId,
  ModelTask,
} from '../src/models/model-management-types';
import { resolveModelPresentationPolicy } from '../src/models/model-presentation-policy';
import type { ModelRowState } from '../src/models/model-row-state';
import { SettingsTabLifecycle } from '../src/settings/settings-tab-lifecycle';
import { Setting, TestElement } from './__mocks__/obsidian';

function ttsModel(
  modelId: string,
  language: string,
  uxTags: string[] = [],
  sizeBytes = 100,
): CatalogModelRecord {
  return {
    artifacts: [
      {
        artifactId: 'synthesis',
        downloadUrl: 'https://example.com/model.onnx',
        filename: 'model.onnx',
        required: true,
        role: 'synthesis_model',
        sha256: '0'.repeat(64),
        sizeBytes,
      },
    ],
    collectionId: 'pocket_tts_read_aloud',
    defaultVoice: 'alba',
    displayName: `Pocket TTS ${language}`,
    familyId: 'pocket_tts',
    languageTags: [language],
    supportsAutomaticLanguageDetection: false,
    licenseLabel: 'CC-BY-4.0',
    licenseUrl: 'https://example.com/license',
    modelCardUrl: 'https://example.com/model-card',
    modelId,
    notes: [],
    runtimeId: 'onnx_runtime',
    sourceUrl: 'https://example.com/source',
    summary: `Local ${language} synthesis`,
    task: 'tts',
    uxTags,
  };
}

function sttModel(
  modelId: string,
  familyId: ModelFamilyId,
  languageTags: string[],
): CatalogModelRecord {
  return {
    artifacts: [],
    collectionId: familyId,
    displayName: modelId,
    familyId,
    languageTags,
    supportsAutomaticLanguageDetection: languageTags.length > 1,
    licenseLabel: 'MIT',
    licenseUrl: 'https://example.com/license',
    modelCardUrl: null,
    modelId,
    notes: [],
    runtimeId: familyId === 'whisper' ? 'whisper_cpp' : 'onnx_runtime',
    sourceUrl: 'https://example.com/source',
    summary: `${familyId} ${languageTags.join(',')}`,
    task: 'stt',
    uxTags: [],
  };
}

function translationModel(
  modelId: string,
  languageTags: string[],
  translationLanguages: string[],
): CatalogModelRecord {
  return {
    artifacts: [],
    collectionId: 'translation',
    displayName: modelId,
    familyId: 'tencent_hy_mt',
    languageTags,
    supportsAutomaticLanguageDetection: false,
    licenseLabel: 'Apache-2.0',
    licenseUrl: 'https://example.com/license',
    modelCardUrl: null,
    modelId,
    notes: [],
    runtimeId: 'llama_cpp',
    sourceUrl: 'https://example.com/source',
    summary: 'Translation model',
    task: 'translation',
    translationSupport: { kind: 'all_to_all', languages: translationLanguages },
    uxTags: [],
  };
}

function translationModelWithSupport({
  familyId,
  languageTags,
  modelId,
  runtimeId,
  translationSupport,
}: {
  familyId: 'firefox_translations' | 'tencent_hy_mt';
  languageTags: string[];
  modelId: string;
  runtimeId: 'bergamot_wasm' | 'llama_cpp';
  translationSupport: NonNullable<CatalogModelRecord['translationSupport']>;
}): CatalogModelRecord {
  return {
    ...translationModel(modelId, languageTags, []),
    familyId,
    runtimeId,
    translationSupport,
  };
}

function row(model: CatalogModelRecord): ModelRowState {
  return {
    allowedActions: ['install'],
    failedInstall: null,
    installed: false,
    isCanceling: false,
    isInstalling: false,
    isSelected: false,
    model,
  };
}

describe('external model file modal', () => {
  it('keeps external-model input updates on Obsidian components', async () => {
    Setting.reset();
    const validateAndSelectExternalFile = vi.fn(async () => {});
    const onChanged = vi.fn(async () => {});
    const onClosed = vi.fn();
    const modal = new ExternalModelFileModal({} as never, '/models/old.gguf', {
      feedback: { show: vi.fn() },
      manager: {
        getState: () => ({ selectedModel: null }),
        validateAndSelectExternalFile,
      } as unknown as ModelInstallManager,
      onChanged,
      onClosed,
    });

    modal.onOpen();
    const family = Setting.instances.find((setting) => setting.dropdownComponents.length === 1);
    const path = Setting.instances.find((setting) => setting.textComponents.length === 1);
    const pathInput = path?.onlyText();
    expect(pathInput?.getValue()).toBe('/models/old.gguf');

    family?.onlyDropdown().change('onnx_runtime:moonshine');
    expect(pathInput?.inputEl.placeholder).toContain('frontend.ort');
    pathInput?.change('  /models/frontend.ort  ');

    const action = Setting.instances.flatMap((setting) => setting.buttonComponents).at(-1);
    await action?.click();

    expect(validateAndSelectExternalFile).toHaveBeenCalledExactlyOnceWith('/models/frontend.ort', {
      familyId: 'moonshine',
      runtimeId: 'onnx_runtime',
    });
    expect(onChanged).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
  });
});

describe('model browser', () => {
  it('opens only compatible batch choices from the speaker-label entry without changing selection', () => {
    vi.stubGlobal('createFragment', () => new TestElement());
    const streaming = sttModel('Streaming Moonshine', 'moonshine', ['en']);
    const batch = sttModel('Batch Whisper', 'whisper', ['en']);
    const state = {
      activeInstall: null,
      failedInstall: null,
      installRequestPending: false,
      catalog: {
        catalogVersion: 1,
        collections: [],
        models: [streaming, batch],
        families: [streaming, batch].map((model) => ({ ...model, displayName: model.familyId })),
      },
      compiledAdapters: [streaming, batch].map((model) => ({
        ...model,
        familyCapabilities: {
          task: 'stt',
          supportsStreaming: model === streaming,
          supportedLanguages: { kind: 'all' },
        },
      })),
      compiledRuntimes: [],
      installedModels: [],
      loadStatus: 'ready',
      loadError: null,
      modelStore: { path: '/models', overridePath: null, usingDefaultPath: true },
      selectedModel: {
        kind: 'catalog_model',
        runtimeId: streaming.runtimeId,
        familyId: streaming.familyId,
        modelId: streaming.modelId,
      },
      selectedModelCapabilities: { status: 'none' },
      selectedTtsModel: null,
      selectedTtsModelCapabilities: { status: 'none' },
      selectedTranslationModel: null,
    } as unknown as ModelManagerState;
    const select = vi.fn();
    const modal = new ManageModelsModal({} as never, {
      feedback: { show: vi.fn() },
      requireBatchStt: true,
      manager: {
        getState: () => state,
        getDictationLanguage: () => 'en',
        subscribe: () => () => {},
        select,
      } as unknown as ModelInstallManager,
      onChanged: vi.fn(),
    });
    modal.open();
    const families = (modal.contentEl as unknown as TestElement).querySelectorAll('details');
    expect(families).toHaveLength(1);
    expect(families[0]?.getAttribute('data-family-key')).toBe('whisper_cpp:whisper');
    expect((families[0] as unknown as HTMLDetailsElement).open).toBe(true);
    expect(
      (modal.contentEl as unknown as TestElement).querySelectorAll(
        '.local-stt-model-row-container',
      ),
    ).toHaveLength(1);
    expect(state.selectedModel).toMatchObject({ modelId: 'Streaming Moonshine' });
    expect(select).not.toHaveBeenCalled();
    modal.close();

    const ordinaryPicker = new ManageModelsModal({} as never, {
      feedback: { show: vi.fn() },
      manager: {
        getState: () => state,
        getDictationLanguage: () => 'en',
        subscribe: () => () => {},
        select,
      } as unknown as ModelInstallManager,
      onChanged: vi.fn(),
    });
    ordinaryPicker.open();
    const ordinaryFamilies = (ordinaryPicker.contentEl as unknown as TestElement).querySelectorAll(
      'details',
    );
    expect(ordinaryFamilies).toHaveLength(2);
    const selectedFamily = ordinaryFamilies.find(
      (family) => family.getAttribute('data-family-key') === 'onnx_runtime:moonshine',
    );
    expect((selectedFamily as unknown as HTMLDetailsElement).open).toBe(true);
    ordinaryPicker.close();
  });

  it('does not return focus to Settings when the picker opens setup', async () => {
    const onClosed = vi.fn();
    const onRunSetup = vi.fn();
    const modal = new ManageModelsModal({} as never, {
      feedback: { show: vi.fn() },
      manager: {
        getState: () => ({ failedInstall: null, loadStatus: 'error' }),
        subscribe: () => () => {},
      } as unknown as ModelInstallManager,
      onChanged: vi.fn(),
      onClosed,
      onRunSetup,
    });
    modal.open();
    const button = (modal.contentEl as unknown as TestElement).querySelectorAll('button')[0];
    await button?.click();
    await Promise.resolve();
    expect(onRunSetup).toHaveBeenCalledOnce();
    expect(onClosed).not.toHaveBeenCalled();
  });
  it('returns focus to the rebuilt settings row after selecting a model', async () => {
    vi.stubGlobal('createFragment', () => new TestElement());
    const tiny = sttModel('Tiny', 'moonshine', ['en']);
    const small = sttModel('Small', 'moonshine', ['en']);
    const installed = [tiny, small].map((model) => ({
      catalogVersion: 1,
      familyId: model.familyId,
      modelId: model.modelId,
      runtimeId: model.runtimeId,
      installPath: '/models/test',
      installedArtifactIds: [],
      installedAtUnixMs: 1,
      installedVoiceIds: [],
      runtimePath: null,
      totalSizeBytes: 1,
    }));
    const state = {
      activeInstall: null,
      failedInstall: null,
      installRequestPending: false,
      catalog: {
        catalogVersion: 1,
        collections: [],
        families: [
          {
            displayName: 'Moonshine',
            familyId: 'moonshine',
            runtimeId: 'onnx_runtime',
            summary: '',
            task: 'stt',
          },
        ],
        models: [tiny, small],
      },
      compiledAdapters: [
        {
          displayName: 'Moonshine',
          familyId: 'moonshine',
          runtimeId: 'onnx_runtime',
          familyCapabilities: { supportedLanguages: { kind: 'all' }, task: 'stt' },
        },
      ],
      compiledRuntimes: [],
      installedModels: installed,
      loadStatus: 'ready',
      loadError: null,
      modelStore: { overridePath: null, path: '/models', usingDefaultPath: true },
      selectedModel: {
        kind: 'catalog_model',
        familyId: 'moonshine',
        runtimeId: 'onnx_runtime',
        modelId: 'Tiny',
      },
      selectedModelCapabilities: { status: 'none' },
      selectedTtsModel: null,
      selectedTtsModelCapabilities: { status: 'none' },
    } as unknown as ModelManagerState;
    const settings = new TestElement();
    Object.defineProperty(settings, 'isConnected', { value: true });
    const renderSettings = () => {
      settings.empty();
      const row = settings.createDiv({ cls: 'setting-item' });
      row.createDiv({ cls: 'setting-item-name', text: 'Speech to text' });
      row.createEl('button');
    };
    const lifecycle = new SettingsTabLifecycle({
      containerEl: settings as unknown as HTMLElement,
      display: renderSettings,
    });
    lifecycle.markVisible();
    renderSettings();
    settings.querySelector('button')?.focus();
    const onClosed = lifecycle.focusAfterDialog({ settingName: 'Speech to text', controlIndex: 0 });
    settings.ownerDocument.activeElement = null;
    const manager = {
      getState: () => state,
      getDictationLanguage: () => 'en',
      subscribe: () => () => {},
      select: vi.fn(async () => {
        renderSettings();
        return { committed: true };
      }),
    } as unknown as ModelInstallManager;
    const onChanged = vi.fn(() => lifecycle.refresh());
    const modal = new ManageModelsModal({} as never, {
      feedback: { show: vi.fn() },
      manager,
      onChanged,
      onClosed,
    });
    modal.open();
    const use = Setting.named('Small').buttonComponents.find((button) => button.text === 'Use');
    expect(use).toBeDefined();
    await use?.click();
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(settings.ownerDocument.activeElement).toBe(settings.querySelector('button')),
    );
    const afterEscape = lifecycle.focusAfterDialog({
      settingName: 'Speech to text',
      controlIndex: 0,
    });
    settings.ownerDocument.activeElement = null;
    const reopened = new ManageModelsModal({} as never, {
      feedback: { show: vi.fn() },
      manager,
      onChanged: vi.fn(),
      onClosed: afterEscape,
    });
    reopened.open();
    renderSettings();
    reopened.close();
    await vi.waitFor(() =>
      expect(settings.ownerDocument.activeElement).toBe(settings.querySelector('button')),
    );
    vi.unstubAllGlobals();
  });
  it('deep-links to the requested task and defaults setup entry points to dictation', () => {
    expect(resolveInitialModelPickerTask({ initialTask: 'tts' })).toBe('tts');
    expect(resolveInitialModelPickerTask({ initialTask: 'translation' })).toBe('translation');
    expect(resolveInitialModelPickerTask({})).toBe('stt');
  });

  it('clears search only when switching tasks', () => {
    expect(searchQueryAfterTaskSwitch('stt', 'tts', 'moonshine')).toBe('');
    expect(searchQueryAfterTaskSwitch('tts', 'tts', 'french')).toBe('french');
  });

  it('derives an All-first language rail for the active task in stable native-label order', () => {
    const models = [
      sttModel('english', 'moonshine', ['en']),
      sttModel('multilingual', 'nemotron_asr', ['ja', 'nl', 'es']),
      ttsModel('french', 'fr'),
      ttsModel('german', 'de'),
      ttsModel('portuguese', 'pt'),
      ttsModel('italian', 'it'),
      ttsModel('swedish', 'sv'),
    ];

    expect(
      deriveModelLanguageOptions(models, 'stt').map(({ code, label }) => ({ code, label })),
    ).toEqual([
      { code: null, label: 'All languages' },
      { code: 'AUTO', label: 'Auto detect' },
      { code: 'EN', label: 'English' },
      { code: 'ES', label: 'Español' },
      { code: 'NL', label: 'Nederlands' },
      { code: 'JA', label: '日本語' },
    ]);
  });

  it('uses task-aware discovery projections in the navigation signature', () => {
    const autoModel = {
      ...sttModel('auto', 'moonshine', ['en']),
      supportsAutomaticLanguageDetection: true,
    };
    const translation = translationModel('translation', ['raw'], ['tl']);
    const state = {
      activeInstall: null,
      installRequestPending: false,
      catalog: {
        catalogVersion: 1,
        collections: [],
        families: [],
        models: [autoModel, translation],
      },
      compiledAdapters: [
        {
          displayName: 'Moonshine',
          familyCapabilities: {
            availableVoices: [],
            maxAudioDurationSecs: null,
            outputSampleRate: null,
            producesPunctuation: true,
            supportsHardwareAcceleration: false,
            supportedLanguages: { kind: 'list', tags: ['en'] },
            supportsAutomaticLanguageDetection: true,
            supportsInitialPrompt: false,
            supportsLanguageSelection: true,
            supportsSegmentTimestamps: false,
            supportsSpeedControl: false,
            supportsStreaming: true,
            supportsWordTimestamps: false,
            task: 'stt',
          },
          familyId: 'moonshine',
          runtimeId: 'onnx_runtime',
        },
        {
          displayName: 'Translation',
          familyCapabilities: {
            availableVoices: [],
            maxAudioDurationSecs: null,
            outputSampleRate: null,
            producesPunctuation: false,
            supportsHardwareAcceleration: false,
            supportedLanguages: { kind: 'list', tags: ['tl'] },
            supportsAutomaticLanguageDetection: false,
            supportsInitialPrompt: true,
            supportsLanguageSelection: true,
            supportsSegmentTimestamps: false,
            supportsSpeedControl: false,
            supportsStreaming: false,
            supportsWordTimestamps: false,
            task: 'translation',
          },
          familyId: 'tencent_hy_mt',
          runtimeId: 'llama_cpp',
        },
      ],
      compiledRuntimes: [],
      failedInstall: null,
      installedModels: [],
      loadError: null,
      loadStatus: 'ready',
      modelStore: { overridePath: null, path: '', usingDefaultPath: true },
      selectedModel: null,
      selectedModelCapabilities: { status: 'none' },
      selectedTtsModel: null,
      selectedTtsModelCapabilities: { status: 'none' },
    } satisfies ModelManagerState;
    const baseSignature = buildModelNavigationSignature(state);
    const rawTagOnly = {
      ...state,
      catalog: {
        ...state.catalog,
        models: [autoModel, { ...translation, languageTags: ['different'] }],
      },
    };
    const autoChanged = {
      ...state,
      catalog: {
        ...state.catalog,
        models: [{ ...autoModel, supportsAutomaticLanguageDetection: false }, translation],
      },
    };
    const translationChanged = {
      ...state,
      catalog: {
        ...state.catalog,
        models: [
          autoModel,
          {
            ...translation,
            translationSupport: { kind: 'all_to_all' as const, languages: ['es'] },
          },
        ],
      },
    };

    expect(buildModelNavigationSignature(rawTagOnly)).toBe(baseSignature);
    expect(buildModelNavigationSignature(autoChanged)).not.toBe(baseSignature);
    expect(buildModelNavigationSignature(translationChanged)).not.toBe(baseSignature);
  });

  it('derives task availability for a translation-only language from the same catalog', () => {
    const english = row(sttModel('whisper-en', 'whisper', ['en']));
    const frenchVoice = row(ttsModel('pocket-fr', 'fr'));
    const natural = {
      ...row(translationModel('hy-mt-natural', ['xx'], ['en', 'tl'])),
      installed: true,
    };
    const literal = row(translationModel('hy-mt-literal', ['yy'], ['en', 'tl']));

    const options = deriveModelLanguageOptions(
      [english.model, frenchVoice.model, natural.model, literal.model],
      'translation',
    ).map(({ code }) => code);
    expect(options).toContain('TL');
    expect(options).not.toContain('XX');
    expect(options).not.toContain('YY');
    expect(deriveTaskModelAvailability([english, frenchVoice, natural, literal], 'tl')).toEqual([
      { compatibleDownloads: 0, installed: 0, task: 'stt' },
      { compatibleDownloads: 0, installed: 0, task: 'tts' },
      { compatibleDownloads: 1, installed: 1, task: 'translation' },
    ]);
  });

  it('shows capability discovery failure with a disabled pending retry', async () => {
    let state: ModelManagerState = {
      activeInstall: null,
      installRequestPending: false,
      capabilityLoadError: 'system info unavailable',
      catalog: { catalogVersion: 1, collections: [], families: [], models: [] },
      compiledAdapters: [],
      compiledRuntimes: [],
      failedInstall: null,
      installedModels: [],
      loadError: null,
      loadStatus: 'ready',
      modelStore: { overridePath: null, path: '', usingDefaultPath: true },
      selectedModel: null,
      selectedModelCapabilities: { status: 'none' },
      selectedTtsModel: null,
      selectedTtsModelCapabilities: { status: 'none' },
    };
    let notify: (() => void) | undefined;
    let resolveRetry: (() => void) | undefined;
    const retry = new Promise<void>((resolve) => {
      resolveRetry = resolve;
    });
    const init = vi.fn(() => {
      state = { ...state, capabilityLoadError: null, loadStatus: 'loading' };
      notify?.();
      return retry;
    });
    const manager = {
      getState: () => state,
      init,
      subscribe: (listener: () => void) => {
        notify = listener;
        return () => {};
      },
    } as unknown as ModelInstallManager;
    const modal = new ManageModelsModal({} as never, {
      feedback: { show: vi.fn() },
      manager,
      onChanged: vi.fn(),
    });

    modal.open();
    const content = modal.contentEl as unknown as TestElement;
    expect(texts(content)).toEqual(
      expect.arrayContaining(['Model capabilities unavailable', 'Retry capabilities']),
    );
    expect(texts(content)).not.toContain('No models available');

    const retryButton = content
      .querySelectorAll('button')
      .find((candidate) => candidate.textContent === 'Retry capabilities');
    await retryButton?.click();
    const checkingButton = content
      .querySelectorAll('button')
      .find((candidate) => candidate.textContent === 'Checking capabilities…');
    expect(checkingButton?.disabled).toBe(true);
    await checkingButton?.click();
    expect(init).toHaveBeenCalledOnce();

    state = { ...state, capabilityLoadError: 'still unavailable', loadStatus: 'ready' };
    resolveRetry?.();
    await retry;
    notify?.();
    expect(texts(content)).toContain('Retry capabilities');
    modal.close();
  });
  it('shows installed and compatible-download counts for every task when a language is selected', async () => {
    vi.stubGlobal('createFragment', () => new TestElement());
    const naturalModel = translationModel('hy-mt-natural', ['en', 'tl'], ['en', 'tl']);
    const literalModel = translationModel('hy-mt-literal', ['en', 'tl'], ['en', 'tl']);
    const state = {
      activeInstall: null,
      installRequestPending: false,
      catalog: {
        catalogVersion: 1,
        collections: [],
        families: [
          {
            displayName: 'Tencent HY-MT 2',
            familyId: 'tencent_hy_mt' as const,
            runtimeId: 'llama_cpp' as const,
            summary: '',
            task: 'translation' as const,
          },
        ],
        models: [naturalModel, literalModel],
      },
      compiledAdapters: [
        {
          displayName: 'Tencent HY-MT 2',
          familyCapabilities: {
            availableVoices: [],
            maxAudioDurationSecs: null,
            outputSampleRate: null,
            producesPunctuation: false,
            supportsHardwareAcceleration: false,
            supportedLanguages: { kind: 'list' as const, tags: ['en', 'tl'] },
            supportsAutomaticLanguageDetection: false,
            supportsInitialPrompt: true,
            supportsLanguageSelection: true,
            supportsSegmentTimestamps: false,
            supportsSpeedControl: false,
            supportsStreaming: false,
            supportsWordTimestamps: false,
            task: 'translation' as const,
          },
          familyId: 'tencent_hy_mt' as const,
          runtimeId: 'llama_cpp' as const,
        },
      ],
      compiledRuntimes: [],
      failedInstall: null,
      installedModels: [
        {
          catalogVersion: 1,
          familyId: 'tencent_hy_mt' as const,
          installPath: '/models/hy-mt-natural',
          installedArtifactIds: ['model'],
          installedAtUnixMs: 1,
          installedVoiceIds: [],
          modelId: 'hy-mt-natural',
          runtimeId: 'llama_cpp' as const,
          runtimePath: null,
          totalSizeBytes: 100,
        },
      ],
      loadError: null,
      loadStatus: 'ready' as const,
      modelStore: { overridePath: null, path: '/models', usingDefaultPath: true },
      selectedModel: null,
      selectedModelCapabilities: { status: 'none' as const },
      selectedTtsModel: null,
      selectedTtsModelCapabilities: { status: 'none' as const },
    } satisfies ModelManagerState;
    const manager = {
      getDictationLanguage: () => 'en',
      getState: () => state,
      subscribe: () => () => {},
    } as unknown as ModelInstallManager;
    const modal = new ManageModelsModal({} as never, {
      feedback: { show: vi.fn() },
      initialTask: 'translation',
      manager,
      onChanged: vi.fn(),
    });
    modal.open();
    const content = modal.contentEl as unknown as TestElement;
    await selectLanguage(modal, 'Filipino');

    expect(texts(content)).toEqual(
      expect.arrayContaining([
        'Filipino availability',
        'Speech to text: No compatible model',
        'Text to speech: No compatible model',
        'Translation: 1 installed · 1 compatible download',
      ]),
    );
    modal.close();
    vi.unstubAllGlobals();
  });

  it('derives text-to-speech language options from languageTags for the active task', () => {
    const models = [
      sttModel('english', 'moonshine', ['en']),
      ttsModel('german', 'de'),
      ttsModel('french', 'fr'),
    ];

    expect(
      deriveModelLanguageOptions(models, 'tts').map(({ code, label }) => ({ code, label })),
    ).toEqual([
      { code: null, label: 'All languages' },
      { code: 'FR', label: 'Français' },
      { code: 'DE', label: 'Deutsch' },
    ]);
    expect(
      modelMatchesLanguageFilter(ttsModel('german', 'de'), { kind: 'language', tag: 'de' }),
    ).toBe(true);
  });

  it('derives exactly the 38 HY-MT 2 languages from all-to-all translation support', () => {
    const hyMtLanguages = [
      'zh',
      'en',
      'fr',
      'pt',
      'es',
      'ja',
      'tr',
      'ru',
      'ar',
      'ko',
      'th',
      'it',
      'de',
      'vi',
      'ms',
      'id',
      'tl',
      'hi',
      'zh-Hant',
      'pl',
      'cs',
      'nl',
      'km',
      'my',
      'fa',
      'gu',
      'ur',
      'te',
      'mr',
      'he',
      'bn',
      'ta',
      'uk',
      'bo',
      'kk',
      'mn',
      'ug',
      'yue',
    ];
    const model = translationModelWithSupport({
      familyId: 'tencent_hy_mt',
      languageTags: ['en'],
      modelId: 'hy-mt-2-1.8b',
      runtimeId: 'llama_cpp',
      translationSupport: { kind: 'all_to_all', languages: hyMtLanguages },
    });

    expect(deriveModelLanguageOptions([model], 'translation')).toHaveLength(39);
    const languageTags = deriveModelLanguageOptions([model], 'translation').flatMap(({ filter }) =>
      filter.kind === 'language' ? [filter.tag] : [],
    );
    expect(new Set(languageTags)).toEqual(new Set(hyMtLanguages));
    expect(modelMatchesLanguageFilter(model, { kind: 'language', tag: 'yue' })).toBe(true);
    expect(modelMatchesLanguageFilter(model, { kind: 'language', tag: 'sv' })).toBe(false);
  });

  it('derives Firefox translation languages only from exact directed-pair endpoints', () => {
    const firefox = translationModelWithSupport({
      familyId: 'firefox_translations',
      languageTags: ['de', 'en', 'fr', 'xx'],
      modelId: 'firefox',
      runtimeId: 'bergamot_wasm',
      translationSupport: {
        kind: 'pairs',
        pairs: [
          { source: 'fr', target: 'en' },
          { source: 'en', target: 'de' },
        ],
      },
    });

    expect(
      deriveModelLanguageOptions([firefox], 'translation').map(({ code, filter }) => ({
        code,
        tag: filter.kind === 'language' ? filter.tag : null,
      })),
    ).toEqual([
      { code: null, tag: null },
      { code: 'EN', tag: 'en' },
      { code: 'FR', tag: 'fr' },
      { code: 'DE', tag: 'de' },
    ]);
    expect(modelMatchesLanguageFilter(firefox, { kind: 'language', tag: 'de' })).toBe(true);
    expect(modelMatchesLanguageFilter(firefox, { kind: 'language', tag: 'fr' })).toBe(true);
    expect(modelMatchesLanguageFilter(firefox, { kind: 'language', tag: 'xx' })).toBe(false);
  });

  it('scopes rows and search to the active task, family, and language', () => {
    const english = row(sttModel('Whisper Small', 'whisper', ['en']));
    const multilingual = row(
      sttModel('Whisper Large V3 Turbo', 'whisper', ['en', 'es', 'de', 'fr']),
    );
    const cohere = row(sttModel('Cohere Transcribe', 'cohere_transcribe', ['en']));
    expect(
      filterModelRowsForPicker([english, multilingual, cohere], {
        activeFamily: { familyId: 'whisper', runtimeId: 'whisper_cpp' },
        language: { kind: 'language', tag: 'es' },
        query: 'large',
        task: 'stt',
      }),
    ).toEqual([multilingual]);
    expect(
      filterModelRowsForPicker([english, multilingual, cohere], {
        activeFamily: { familyId: 'whisper', runtimeId: 'whisper_cpp' },
        language: ALL_MODEL_LANGUAGES,
        query: '',
        task: 'stt',
      }),
    ).toEqual([english, multilingual]);
  });

  it('filters available families by task and language', () => {
    const rows = [
      row(sttModel('Whisper English', 'whisper', ['en'])),
      row(sttModel('Whisper Multilingual', 'whisper', ['en', 'es'])),
      row(sttModel('Cohere', 'cohere_transcribe', ['en'])),
      row(sttModel('Moonshine', 'moonshine', ['en'])),
      row(sttModel('Nemotron', 'nemotron_asr', ['en', 'es'])),
      row(ttsModel('Pocket Spanish', 'es')),
    ];
    const adapter = (familyId: ModelFamilyId, task: ModelTask) => ({
      displayName: familyId,
      familyId,
      runtimeId: familyId === 'whisper' ? ('whisper_cpp' as const) : ('onnx_runtime' as const),
      task,
    });
    const adapters = [
      adapter('whisper', 'stt'),
      adapter('cohere_transcribe', 'stt'),
      adapter('moonshine', 'stt'),
      adapter('nemotron_asr', 'stt'),
      adapter('pocket_tts', 'tts'),
    ];

    expect(
      derivePickerFamilies(adapters, rows, {
        language: { kind: 'language', tag: 'es' },
        task: 'stt',
      }).map((family) => family.familyId),
    ).toEqual(['whisper', 'nemotron_asr']);
    expect(
      derivePickerFamilies(adapters, rows, {
        language: { kind: 'language', tag: 'en' },
        task: 'stt',
      }).map((family) => family.familyId),
    ).toEqual(['whisper', 'cohere_transcribe', 'moonshine', 'nemotron_asr']);
    expect(
      derivePickerFamilies(adapters, rows, {
        language: { kind: 'language', tag: 'es' },
        task: 'tts',
      }).map((family) => family.familyId),
    ).toEqual(['pocket_tts']);
    expect(
      modelMatchesLanguageFilter(sttModel('Any language', 'whisper', ['en']), ALL_MODEL_LANGUAGES),
    ).toBe(true);
  });

  it('groups Cohere and NVIDIA families together while preserving language and search filtering', () => {
    const cohere2 = row(sttModel('Cohere Transcribe 2 Nano', 'cohere_transcribe_2', ['en', 'ar']));
    const cohere1 = row(sttModel('Cohere Transcribe', 'cohere_transcribe', ['en']));
    const nemotron = row(sttModel('Nemotron 3.5', 'nemotron_asr', ['en', 'fr']));
    const parakeet = row(sttModel('Parakeet Unified', 'parakeet_unified', ['en']));
    const whisper = row(sttModel('Whisper', 'whisper', ['en', 'fr']));
    const rows = [whisper, cohere2, cohere1, nemotron, parakeet];
    const adapters = [
      {
        displayName: 'Whisper',
        familyId: 'whisper' as const,
        runtimeId: 'whisper_cpp' as const,
        task: 'stt' as const,
      },
      {
        displayName: 'Cohere Transcribe 2',
        familyId: 'cohere_transcribe_2' as const,
        runtimeId: 'onnx_runtime' as const,
        task: 'stt' as const,
      },
      {
        displayName: 'Cohere Transcribe',
        familyId: 'cohere_transcribe' as const,
        runtimeId: 'onnx_runtime' as const,
        task: 'stt' as const,
      },
      {
        displayName: 'NVIDIA Nemotron ASR',
        familyId: 'nemotron_asr' as const,
        runtimeId: 'onnx_runtime' as const,
        task: 'stt' as const,
      },
      {
        displayName: 'NVIDIA Parakeet Unified',
        familyId: 'parakeet_unified' as const,
        runtimeId: 'onnx_runtime' as const,
        task: 'stt' as const,
      },
    ];

    const allGroups = derivePickerGroups(adapters, rows, {
      language: ALL_MODEL_LANGUAGES,
      task: 'stt',
    });
    expect(allGroups.map((group) => group.displayName)).toEqual(['Whisper', 'Cohere', 'NVIDIA']);
    const cohereGroup = allGroups[1];
    const nvidiaGroup = allGroups[2];
    if (cohereGroup === undefined || nvidiaGroup === undefined) {
      throw new Error('Expected Cohere and NVIDIA groups');
    }

    expect(
      filterModelRowsForGroup(rows, {
        group: cohereGroup,
        language: ALL_MODEL_LANGUAGES,
        query: '',
        task: 'stt',
      }),
    ).toEqual([cohere2, cohere1]);
    expect(
      filterModelRowsForGroup(rows, {
        group: cohereGroup,
        language: { kind: 'language', tag: 'ar' },
        query: '',
        task: 'stt',
      }),
    ).toEqual([cohere2]);
    expect(
      filterModelRowsForGroup(rows, {
        group: cohereGroup,
        language: ALL_MODEL_LANGUAGES,
        query: 'Transcribe 2',
        task: 'stt',
      }),
    ).toEqual([cohere2]);

    expect(
      filterModelRowsForGroup(rows, {
        group: nvidiaGroup,
        language: ALL_MODEL_LANGUAGES,
        query: 'NVIDIA',
        task: 'stt',
      }),
    ).toEqual([nemotron, parakeet]);
    expect(
      filterModelRowsForGroup(rows, {
        group: nvidiaGroup,
        language: ALL_MODEL_LANGUAGES,
        query: 'Nemotron',
        task: 'stt',
      }),
    ).toEqual([nemotron]);
    expect(
      filterModelRowsForGroup(rows, {
        group: nvidiaGroup,
        language: { kind: 'language', tag: 'fr' },
        query: '',
        task: 'stt',
      }),
    ).toEqual([nemotron]);

    const arabicGroups = derivePickerGroups(adapters, rows, {
      language: { kind: 'language', tag: 'ar' },
      task: 'stt',
    });
    expect(arabicGroups.map((group) => group.displayName)).toEqual(['Cohere']);
  });

  it('wraps keyboard navigation and supports Home and End', () => {
    expect(resolveTabNavigationIndex(0, 'ArrowLeft', 9)).toBe(8);
    expect(resolveTabNavigationIndex(8, 'ArrowRight', 9)).toBe(0);
    expect(resolveTabNavigationIndex(3, 'Home', 9)).toBe(0);
    expect(resolveTabNavigationIndex(2, 'End', 9)).toBe(8);
    expect(resolveTabNavigationIndex(2, 'Enter', 9)).toBeNull();
    expect(resolveTabNavigationIndex(0, 'ArrowRight', 0)).toBeNull();
  });

  it('moves roving focus across task tabs with Arrow, Home, and End keys', () => {
    const state = {
      activeInstall: null,
      catalog: { catalogVersion: 1, collections: [], families: [], models: [] },
      compiledAdapters: [],
      compiledRuntimes: [],
      failedInstall: null,
      installedModels: [],
      installRequestPending: false,
      loadError: null,
      loadStatus: 'loading',
      modelStore: { overridePath: null, path: '/models', usingDefaultPath: true },
      selectedModel: null,
      selectedModelCapabilities: { status: 'none' },
      selectedTtsModel: null,
      selectedTtsModelCapabilities: { status: 'none' },
    } satisfies ModelManagerState;
    const modal = new ManageModelsModal({} as never, {
      feedback: { show: vi.fn() },
      manager: {
        getState: () => state,
        subscribe: () => () => {},
      } as unknown as ModelInstallManager,
      onChanged: vi.fn(),
    });
    modal.open();

    const content = modal.contentEl as unknown as TestElement;
    const tabs = content.querySelectorAll('.local-stt-task-switcher__button');
    const [dictation, readAloud, translation] = tabs;
    const preventDefault = vi.fn();

    expect(tabs.map((tab) => tab.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);

    dictation?.dispatchEvent({ key: 'ArrowLeft', preventDefault, type: 'keydown' });
    expect(translation?.getAttribute('aria-selected')).toBe('true');
    expect(translation?.ownerDocument.activeElement).toBe(translation);

    translation?.dispatchEvent({ key: 'Home', preventDefault, type: 'keydown' });
    expect(dictation?.ownerDocument.activeElement).toBe(dictation);

    dictation?.dispatchEvent({ key: 'End', preventDefault, type: 'keydown' });
    expect(translation?.ownerDocument.activeElement).toBe(translation);

    translation?.dispatchEvent({ key: 'ArrowRight', preventDefault, type: 'keydown' });
    expect(dictation?.ownerDocument.activeElement).toBe(dictation);
    expect(tabs.map((tab) => tab.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    expect(readAloud?.getAttribute('aria-selected')).toBe('false');
    expect(preventDefault).toHaveBeenCalledTimes(4);

    modal.close();
  });

  it('restores each task’s own language filter after task switches', async () => {
    const english = sttModel('english', 'moonshine', ['en', 'fr']);
    const french = sttModel('french', 'nemotron_asr', ['fr']);
    const german = ttsModel('german', 'de');
    const translation = translationModelWithSupport({
      familyId: 'tencent_hy_mt',
      languageTags: ['en', 'ja'],
      modelId: 'hy-mt-2-1.8b',
      runtimeId: 'llama_cpp',
      translationSupport: { kind: 'all_to_all', languages: ['en', 'ja'] },
    });
    const state = {
      activeInstall: null,
      catalog: {
        catalogVersion: 1,
        collections: [],
        families: [
          {
            displayName: 'Moonshine',
            familyId: 'moonshine',
            runtimeId: 'onnx_runtime',
            summary: '',
            task: 'stt',
          },
          {
            displayName: 'Nemotron',
            familyId: 'nemotron_asr',
            runtimeId: 'onnx_runtime',
            summary: '',
            task: 'stt',
          },
          {
            displayName: 'Pocket TTS',
            familyId: 'pocket_tts',
            runtimeId: 'onnx_runtime',
            summary: '',
            task: 'tts',
          },
          {
            displayName: 'Tencent HY-MT 2',
            familyId: 'tencent_hy_mt',
            runtimeId: 'llama_cpp',
            summary: '',
            task: 'translation',
          },
        ],
        models: [english, french, german, translation],
      },
      compiledAdapters: [
        { displayName: 'Moonshine', familyId: 'moonshine', runtimeId: 'onnx_runtime' },
        { displayName: 'Nemotron', familyId: 'nemotron_asr', runtimeId: 'onnx_runtime' },
        { displayName: 'Pocket TTS', familyId: 'pocket_tts', runtimeId: 'onnx_runtime' },
        { displayName: 'Tencent HY-MT 2', familyId: 'tencent_hy_mt', runtimeId: 'llama_cpp' },
      ] as unknown as ModelManagerState['compiledAdapters'],
      compiledRuntimes: [],
      failedInstall: null,
      installedModels: [],
      installRequestPending: false,
      loadError: null,
      loadStatus: 'ready',
      modelStore: { overridePath: null, path: '/models', usingDefaultPath: true },
      selectedModel: {
        kind: 'catalog_model',
        runtimeId: 'onnx_runtime',
        familyId: 'nemotron_asr',
        modelId: 'french',
      },
      selectedModelCapabilities: { status: 'none' },
      selectedTtsModel: null,
      selectedTtsModelCapabilities: { status: 'none' },
      selectedTranslationModel: null,
    } satisfies ModelManagerState;
    const modal = new ManageModelsModal({} as never, {
      feedback: { show: vi.fn() },
      manager: {
        getDictationLanguage: () => 'en',
        getState: () => state,
        subscribe: () => () => {},
      } as unknown as ModelInstallManager,
      onChanged: vi.fn(),
    });

    const originalCreateFragment = globalThis.createFragment;
    globalThis.createFragment = () => new TestElement() as unknown as DocumentFragment;
    try {
      modal.open();
      const familyGroups = () =>
        (modal.contentEl as unknown as TestElement).querySelectorAll('.local-stt-model-family');
      const familyNames = () =>
        familyGroups().map((group) => group.querySelector('summary')?.textContent);
      const openFamily = () =>
        familyGroups()
          .find((group) => (group as unknown as HTMLDetailsElement).open)
          ?.querySelector('summary')?.textContent;
      expect(openFamily()).toBe('NVIDIA');
      await selectLanguage(modal, 'English');
      expect(familyNames()).toEqual(['Moonshine']);
      await selectLanguage(modal, 'All languages');
      expect(openFamily()).toBe('NVIDIA');
      await selectLanguage(modal, 'Français');
      expect(activeLanguage(modal)).toBe('Français');

      await selectTask(modal, 'Text to speech');
      expect(activeLanguage(modal)).toBe('All languages');
      await selectLanguage(modal, 'Deutsch');

      await selectTask(modal, 'Translation');
      expect(activeLanguage(modal)).toBe('All languages');
      await selectLanguage(modal, '日本語');

      await selectTask(modal, 'Speech to text');
      expect(activeLanguage(modal)).toBe('Français');
      expect(openFamily()).toBe('NVIDIA');
      await selectTask(modal, 'Text to speech');
      expect(activeLanguage(modal)).toBe('Deutsch');
      await selectTask(modal, 'Translation');
      expect(activeLanguage(modal)).toBe('日本語');
    } finally {
      modal.close();
      globalThis.createFragment = originalCreateFragment;
    }
  });

  it('opens the resolved model folder from the model manager', async () => {
    const state = {
      activeInstall: null,
      catalog: { catalogVersion: 1, collections: [], families: [], models: [] },
      compiledAdapters: [],
      compiledRuntimes: [],
      failedInstall: null,
      installedModels: [],
      installRequestPending: false,
      loadError: null,
      loadStatus: 'loading',
      modelStore: { overridePath: null, path: '/models', usingDefaultPath: true },
      selectedModel: null,
      selectedModelCapabilities: { status: 'none' },
      selectedTtsModel: null,
      selectedTtsModelCapabilities: { status: 'none' },
    } satisfies ModelManagerState;
    const openModelStore = vi.fn(async () => {});
    const modal = new ManageModelsModal({} as never, {
      feedback: { show: vi.fn() },
      manager: {
        getState: () => state,
        subscribe: () => () => {},
      } as unknown as ModelInstallManager,
      onChanged: vi.fn(),
      openModelStore,
    });

    modal.open();
    const button = (modal.contentEl as unknown as TestElement)
      .querySelectorAll('button')
      .find((element) => element.textContent === 'Open model folder');
    await button?.click();

    expect(openModelStore).toHaveBeenCalledExactlyOnceWith('/models');
    modal.close();
  });

  it('turns French performance tags into warnings and install confirmation', () => {
    const policy = resolveModelPresentationPolicy(
      ttsModel('pocket_tts_french_24l_int8', 'fr', ['high-cpu', 'may-buffer'], 504_324_300),
    );
    expect(policy.badges.map((badge) => badge.label)).toEqual(['High CPU', 'May buffer']);
    expect(policy.warning).toContain('buffer');
    expect(policy.installConfirmation?.message).toContain('481.0 MiB');
  });

  it('requires a review of model terms before downloading a restricted model', () => {
    const policy = resolveModelPresentationPolicy(
      ttsModel('restricted-model', 'en', ['requires-terms-review'], 1_133_080_512),
    );

    expect(policy.badges).toEqual([]);
    expect(policy.installConfirmation).toMatchObject({
      confirmLabel: 'I confirm and install',
      link: { href: 'https://example.com/license', text: 'Open model license' },
      title: 'Review model terms',
    });
    expect(policy.installConfirmation?.message).toContain('1.06 GiB');
    expect(policy.installConfirmation?.message).toContain('CC-BY-4.0');
    expect(policy.installConfirmation?.message).toContain('European Union');
    expect(policy.installConfirmation?.message).toContain('United Kingdom');
    expect(policy.installConfirmation?.message).toContain('South Korea');
  });

  it('presents Heavy as a warning-only resource badge', () => {
    const policy = resolveModelPresentationPolicy(
      ttsModel('heavy-model', 'en', ['heavy'], 4_624_648_896),
    );

    expect(policy.badges).toEqual([{ label: 'Heavy', tag: 'heavy', tone: 'warning' }]);
    expect(policy.warning).toContain('4.62 GB');
    expect(policy.installConfirmation?.message).toContain('4.31 GiB');
    expect(policy.installConfirmation?.link).toBeNull();
  });

  it('opens task-aware TTS details when the rendered row details button is clicked', async () => {
    const model = {
      ...ttsModel('pocket-current', 'en'),
      artifacts: [
        ...ttsModel('pocket-current', 'en').artifacts,
        {
          artifactId: 'voice-alba',
          downloadUrl: 'https://example.com/alba.onnx',
          filename: 'alba.onnx',
          required: true,
          role: 'voice' as const,
          sha256: '2'.repeat(64),
          sizeBytes: 10,
          voiceId: 'alba',
        },
      ],
    };
    const currentState = {
      activeInstall: null,
      catalog: {
        catalogVersion: 1,
        collections: [],
        families: [
          {
            displayName: 'Pocket TTS',
            familyId: 'pocket_tts' as const,
            runtimeId: 'onnx_runtime' as const,
            summary: 'Local synthesis',
            task: 'tts' as const,
          },
        ],
        models: [model],
      },
      compiledAdapters: [
        {
          displayName: 'Pocket TTS',
          familyCapabilities: {
            availableVoices: [],
            maxAudioDurationSecs: null,
            outputSampleRate: 24_000,
            producesPunctuation: false,
            supportsHardwareAcceleration: false,
            supportedLanguages: { kind: 'all' as const },
            supportsAutomaticLanguageDetection: false,
            supportsInitialPrompt: false,
            supportsLanguageSelection: false,
            supportsSegmentTimestamps: false,
            supportsSpeedControl: true,
            supportsStreaming: false,
            supportsWordTimestamps: false,
            task: 'tts' as const,
          },
          familyId: 'pocket_tts' as const,
          runtimeId: 'onnx_runtime' as const,
        },
      ],
      compiledRuntimes: [
        {
          displayName: 'ONNX Runtime',
          runtimeCapabilities: {
            acceleratorDetails: { cpu: { available: true, unavailableReason: null } },
            availableAccelerators: ['cpu' as const],
            supportedModelFormats: ['onnx' as const],
          },
          runtimeId: 'onnx_runtime' as const,
        },
      ],
      failedInstall: null,
      installedModels: [
        {
          catalogVersion: 1,
          familyId: 'pocket_tts' as const,
          installPath: '/models/pocket-current',
          installedArtifactIds: [],
          installedAtUnixMs: 1,
          installedVoiceIds: ['alba'],
          modelId: 'pocket-current',
          runtimeId: 'onnx_runtime' as const,
          runtimePath: null,
          totalSizeBytes: 110,
        },
      ],
      installRequestPending: false,
      loadError: null,
      loadStatus: 'ready' as const,
      modelStore: { overridePath: null, path: '/models', usingDefaultPath: true },
      selectedModel: null,
      selectedModelCapabilities: { status: 'none' as const },
      selectedTtsModel: {
        familyId: 'pocket_tts' as const,
        kind: 'catalog_model' as const,
        modelId: 'pocket-current',
        runtimeId: 'onnx_runtime' as const,
      },
      selectedTtsModelCapabilities: { status: 'none' as const },
    } satisfies ModelManagerState;
    const manager = {
      getDictationLanguage: () => 'en',
      getState: () => currentState,
      subscribe: () => () => {},
    } as unknown as ModelInstallManager;
    const capture: { opened: ModelDetailsModal | null } = { opened: null };
    const open = vi.spyOn(ModelDetailsModal.prototype, 'open').mockImplementation(function (
      this: ModelDetailsModal,
    ) {
      capture.opened = this;
    });
    const originalCreateFragment = globalThis.createFragment;
    globalThis.createFragment = () => new TestElement() as unknown as DocumentFragment;
    Setting.reset();

    try {
      const modal = new ManageModelsModal({} as never, {
        feedback: { show: vi.fn() },
        initialTask: 'tts',
        manager,
        onChanged: vi.fn(),
      });
      modal.open();
      expect(
        (modal.contentEl as unknown as TestElement).findByClass('search-input-clear-button'),
      ).toBeDefined();
      const row = Setting.named('Pocket TTS en');
      expect(texts(row.descEl)).toContain('Installed');
      expect(row.extraButtonComponents).toHaveLength(1);
      expect(row.extraButtonComponents[0]?.tooltip).toBe('Details');
      await row.extraButtonComponents[0]?.click();
      modal.close();
    } finally {
      globalThis.createFragment = originalCreateFragment;
      open.mockRestore();
    }

    if (capture.opened === null) {
      throw new Error('Expected the model-manager details action to open a modal');
    }
    const opened = capture.opened;
    opened?.onOpen();

    expect(opened?.titleEl.textContent).toBe('Pocket TTS en');
    expect(texts(opened?.contentEl as unknown as TestElement)).toEqual(
      expect.arrayContaining([
        'Languages',
        'Available voices',
        'Installed voices',
        'Speed control',
      ]),
    );
  });

  it('reports an install failure on the failed model row and reveals it across tasks', () => {
    Setting.reset();
    const elementPrototype = TestElement.prototype as TestElement & {
      addEventListener?: () => void;
    };
    const originalAddEventListener = elementPrototype.addEventListener;
    elementPrototype.addEventListener = () => {};
    // The failed row builds a real progress element, which reaches for Obsidian's
    // element helpers rather than the modal's own container methods.
    const originalGlobals = {
      createDiv: globalThis.createDiv,
      createFragment: globalThis.createFragment,
      createSpan: globalThis.createSpan,
    };
    globalThis.createDiv = () => new TestElement() as unknown as HTMLDivElement;
    globalThis.createSpan = () => new TestElement() as unknown as HTMLSpanElement;
    globalThis.createFragment = () => new TestElement() as unknown as DocumentFragment;
    const failedModel = ttsModel('pocket-it', 'it');
    const state: ModelManagerState = {
      activeInstall: null,
      catalog: {
        catalogVersion: 1,
        collections: [],
        families: [
          {
            displayName: 'Pocket TTS',
            familyId: 'pocket_tts',
            runtimeId: 'onnx_runtime',
            summary: '',
            task: 'tts',
          },
        ],
        models: [failedModel],
      },
      compiledAdapters: [
        {
          displayName: 'Pocket TTS',
          familyCapabilities: null,
          familyId: 'pocket_tts',
          runtimeId: 'onnx_runtime',
        },
      ] as unknown as ModelManagerState['compiledAdapters'],
      compiledRuntimes: [],
      failedInstall: {
        artifactIds: ['voice-alba'],
        failureId: 'install-failed',
        message: 'connection reset by peer',
        selection: {
          familyId: 'pocket_tts',
          kind: 'catalog_model',
          modelId: 'pocket-it',
          runtimeId: 'onnx_runtime',
        },
      },
      installedModels: [],
      installRequestPending: false,
      loadError: null,
      loadStatus: 'ready',
      modelStore: { overridePath: null, path: '/models', usingDefaultPath: true },
      selectedModel: null,
      selectedModelCapabilities: { status: 'none' },
      selectedTtsModel: null,
      selectedTtsModelCapabilities: { status: 'none' },
    };
    const manager = {
      dismissFailedInstall: vi.fn(),
      getDictationLanguage: () => 'en',
      getState: () => state,
      subscribe: () => () => {},
    } as unknown as ModelInstallManager;
    // Opens on dictation models by default; the failure lives on a read-aloud
    // model, so revealing it has to override the requested initial task.
    const modal = new ManageModelsModal({} as never, {
      feedback: { show: vi.fn() },
      initialTask: 'stt',
      manager,
      onChanged: vi.fn(),
    });
    (modal as unknown as { modalEl: TestElement }).modalEl = new TestElement();

    try {
      modal.open();
      const content = modal.contentEl as unknown as TestElement;
      const failedFamily = content.findByClass('local-stt-model-family');
      expect((failedFamily as unknown as HTMLDetailsElement).open).toBe(true);

      // No separate banner anywhere in the modal.
      expect(content.findByClass('local-stt-install-failure')).toBeUndefined();

      const failedRow = Setting.named('Pocket TTS it');
      const progress = failedRow.descEl.findByClass('local-stt-install-progress');
      expect(progress?.className).toContain('local-stt-install-progress--failed');
      expect(texts(failedRow.descEl)).toEqual(
        expect.arrayContaining(['Model install failed', 'connection reset by peer']),
      );
      expect(Setting.buttonNamed('Retry')).toBeDefined();
      expect(Setting.buttonNamed('Dismiss')).toBeDefined();
    } finally {
      modal.close();
      globalThis.createDiv = originalGlobals.createDiv;
      globalThis.createSpan = originalGlobals.createSpan;
      globalThis.createFragment = originalGlobals.createFragment;
      if (originalAddEventListener === undefined) {
        Reflect.deleteProperty(elementPrototype, 'addEventListener');
      } else {
        elementPrototype.addEventListener = originalAddEventListener;
      }
    }
  });
});

function texts(element: TestElement): string[] {
  return [element.textContent, ...element.children.flatMap(texts)];
}

function activeLanguage(modal: ManageModelsModal): string | null {
  const content = modal.contentEl as unknown as TestElement;
  const setting = Setting.instances.find(
    (candidate) => candidate.name === 'Languages' && content.contains(candidate.settingEl),
  );
  const dropdown = setting?.onlyDropdown();
  return (
    dropdown?.selectEl.options.find((option) => option.value === dropdown.selectEl.value)?.label ??
    null
  );
}

async function selectLanguage(modal: ManageModelsModal, label: string): Promise<void> {
  const content = modal.contentEl as unknown as TestElement;
  const setting = Setting.instances.find(
    (candidate) => candidate.name === 'Languages' && content.contains(candidate.settingEl),
  );
  const dropdown = setting?.onlyDropdown();
  const option = dropdown?.selectEl.options.find((candidate) => candidate.label === label);
  if (dropdown === undefined || option === undefined)
    throw new Error(`Language filter not found: ${label}`);
  dropdown.change(option.value);
  await Promise.resolve();
}

async function selectTask(modal: ManageModelsModal, label: string): Promise<void> {
  const content = modal.contentEl as unknown as TestElement;
  const button = content
    .querySelectorAll('.local-stt-task-switcher__button')
    .find((candidate) => candidate.textContent === label);
  if (button === undefined) throw new Error(`Model task not found: ${label}`);
  await button.click();
}
