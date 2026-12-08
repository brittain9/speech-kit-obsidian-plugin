import { describe, expect, it } from 'vitest';

import catalog from '../native/catalog.json';
import { supportedDictationLanguageOptions } from '../src/language/dictation-language';

describe('model catalog presentation', () => {
  it('explains the Whisper timestamp advantage at the family level', () => {
    const whisper = catalog.families.find((family) => family.familyId === 'whisper');

    expect(whisper?.summary).toContain('more accurate timestamps than other model families');
    expect(whisper?.summary).toContain('word-level timing');
  });

  it('keeps artifact precision out of primary Whisper names', () => {
    const whisperModels = catalog.models.filter((model) => model.familyId === 'whisper');

    expect(whisperModels.map((model) => model.displayName)).toEqual([
      'Whisper Tiny',
      'Whisper Base',
      'Whisper Small English',
      'Whisper Small Multilingual',
      'Whisper Medium',
      'Whisper Large V3 Turbo',
    ]);
    for (const model of whisperModels) {
      expect(model.displayName).not.toMatch(/\bQ\d/u);
      expect(model.artifacts[0]?.filename).toMatch(/q(?:5|8)_\d/u);
    }
    for (const modelId of [
      'whisper_tiny_en_q8_0',
      'whisper_base_en_q8_0',
      'whisper_small_en_q5_1',
      'whisper_medium_en_q5_0',
    ]) {
      expect(whisperModels.find((model) => model.modelId === modelId)?.languageTags).toEqual([
        'en',
      ]);
    }
    const turbo = whisperModels.find((model) => model.modelId === 'whisper_large_v3_turbo_q8_0');
    expect(turbo?.languageTags).toEqual([
      'en',
      'es',
      'de',
      'fr',
      'pt',
      'it',
      'nl',
      'ja',
      'hr',
      'sr',
    ]);
    expect(turbo?.supportsAutomaticLanguageDetection).toBe(true);
  });

  it('does not use a generic recommendation tag', () => {
    for (const model of catalog.models) {
      const tags: readonly string[] = model.uxTags;
      expect(tags).not.toContain('starter');
    }
  });

  it('describes Cohere Q4 relative to its family, not as lightweight', () => {
    const model = catalog.models.find((candidate) => candidate.modelId === 'cohere_transcribe_q4');

    expect(model?.uxTags).toEqual(['smallest']);
    expect(
      model?.artifacts.reduce((total, artifact) => total + artifact.sizeBytes, 0),
    ).toBeGreaterThan(2_000_000_000);
  });

  it('offers Auto and the 14 Cohere Transcribe 2 languages for both variants', () => {
    const models = catalog.models.filter((model) => model.familyId === 'cohere_transcribe_2');
    expect(models.map((model) => model.displayName)).toEqual([
      'Cohere Transcribe 2 Nano',
      'Cohere Transcribe 2',
    ]);
    for (const model of models) {
      const options = supportedDictationLanguageOptions(
        { kind: 'list', tags: model.languageTags },
        model.supportsAutomaticLanguageDetection,
      );
      expect(options.map(({ value }) => value).sort()).toEqual([
        'ar',
        'auto',
        'de',
        'el',
        'en',
        'es',
        'fr',
        'it',
        'ja',
        'ko',
        'nl',
        'pl',
        'pt',
        'vi',
        'zh',
      ]);
    }
  });

  it('ships the pinned Apache-2.0 HY-MT 2 Q4 models with presentation-only resource metadata', () => {
    const models = catalog.models.filter((model) => model.familyId === 'tencent_hy_mt');
    expect(models.map((model) => model.modelId)).toEqual([
      'tencent_hy_mt_2_1_8b_q4_k_m',
      'tencent_hy_mt_2_7b_q4_k_m',
    ]);
    expect(
      models.map((model) => [model.artifacts[0]?.sizeBytes, model.artifacts[0]?.sha256]),
    ).toEqual([
      [1133080448, 'dc5f44fcf1fa496ee7ad725982c0c8c553a4de00259b53af84c4b89fb0c06699'],
      [4624648896, '9f96256500f3fc1ab4d64336b58f52a949a95ad7516b0c229476eef782f9f77b'],
    ]);
    expect(models.every((model) => model.licenseLabel === 'Apache-2.0')).toBe(true);
    expect(
      models.every((model) =>
        model.licenseUrl.endsWith('/71928c82b61fc04e0289ad7eab1faf5ebef721b2/LICENSE.txt'),
      ),
    ).toBe(true);
    expect(models[0]?.summary).toContain('suitable for most local translation');
    expect(models[0]?.uxTags).not.toContain('heavy');
    expect(models[1]?.uxTags).toContain('heavy');
  });
});
