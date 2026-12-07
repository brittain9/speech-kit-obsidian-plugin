mod frontend;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use ort::session::{Session, SessionInputValue, SessionOutputs};
use ort::value::{DynValue, Tensor, TensorElementType, ValueType};
use serde::Deserialize;

use crate::adapters::cohere_transcribe::greedy_argmax_with_logprob;
use crate::engine::capabilities::{
    LanguageSupport, ModelFamilyCapabilities, ModelFamilyId, ModelTask, RuntimeId,
};
use crate::engine::traits::{LoadedModel, ModelFamilyAdapter};
use crate::protocol::{TimestampGranularity, TimestampSource, TranscriptSegment};
use crate::runtimes::onnx::build_session;
use crate::transcription::{
    EngineTranscriptOutput, GpuConfig, SegmentDiagnostics, TranscriptionError,
    TranscriptionRequest, validate_audio_samples, validate_model_path,
};

use frontend::Frontend;

const LANGUAGES: &[&str] = &[
    "ar", "de", "el", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "vi", "zh",
];
const SAMPLE_RATE: usize = 16_000;
const MAX_CHUNK_SAMPLES: usize = 35 * SAMPLE_RATE;
const BOUNDARY_SEARCH_SAMPLES: usize = 5 * SAMPLE_RATE;
const ENERGY_WINDOW_SAMPLES: usize = SAMPLE_RATE / 10;

const ENCODER_FILE: &str = "encoder/model.onnx";
const CACHE_FILE: &str = "cache_init/model.onnx";
const DECODER_FILE: &str = "decoder/model.onnx";
const ENCODER_HIDDEN: &str = "last_hidden_state";
const ENCODER_MASK: &str = "output.attention_mask";
const DECODER_MASK: &str = "encoder_outputs.attention_mask";
const DECODER_IDS: &str = "decoder_input_ids";
const SELF_CACHE: &str = "cache.self_attention_cache.";
const CROSS_CACHE: &str = "cache.cross_attention_cache.";

pub struct CohereTranscribe2Adapter;

static CAPABILITIES: LazyLock<ModelFamilyCapabilities> =
    LazyLock::new(|| ModelFamilyCapabilities {
        task: ModelTask::Stt,
        supports_hardware_acceleration: false,
        available_voices: Vec::new(),
        supports_speed_control: false,
        output_sample_rate: None,
        supports_segment_timestamps: false,
        supports_word_timestamps: false,
        supports_initial_prompt: false,
        supports_streaming: false,
        supports_language_selection: true,
        supports_automatic_language_detection: true,
        supported_languages: LanguageSupport::List {
            tags: LANGUAGES.iter().map(|tag| (*tag).into()).collect(),
        },
        max_audio_duration_secs: None,
        produces_punctuation: true,
    });

impl ModelFamilyAdapter for CohereTranscribe2Adapter {
    fn runtime_id(&self) -> RuntimeId {
        RuntimeId::OnnxRuntime
    }

    fn family_id(&self) -> ModelFamilyId {
        ModelFamilyId::CohereTranscribe2
    }

    fn capabilities(&self) -> &ModelFamilyCapabilities {
        &CAPABILITIES
    }

    fn probe_model(&self, path: &Path) -> Result<(), TranscriptionError> {
        let bundle = Bundle::open(path)?;
        // Each graph loads its external data. Release each graph before opening
        // the next so installation does not keep all three weight sets resident.
        bundle.open_graph(ENCODER_FILE)?;
        let cache_outputs = bundle
            .open_graph(CACHE_FILE)?
            .outputs()
            .iter()
            .map(|output| output.name().to_owned())
            .collect();
        Decoder::load(bundle.open_graph(DECODER_FILE)?, &cache_outputs)?;
        Ok(())
    }

    fn managed_session_language_support(
        &self,
        _path: &Path,
    ) -> Result<LanguageSupport, TranscriptionError> {
        // Both pinned installs have the same prompts. Let the worker load and
        // cache the graphs instead of loading them again on the protocol thread.
        Ok(CAPABILITIES.supported_languages.clone())
    }

    fn load(
        &self,
        path: &Path,
        _gpu: GpuConfig,
    ) -> Result<Box<dyn LoadedModel>, TranscriptionError> {
        let bundle = Bundle::open(path)?;
        let encoder = bundle.open_graph(ENCODER_FILE)?;
        let cache_init = bundle.open_graph(CACHE_FILE)?;
        let cache_outputs = cache_init
            .outputs()
            .iter()
            .map(|output| output.name().to_owned())
            .collect();
        let decoder = Decoder::load(bundle.open_graph(DECODER_FILE)?, &cache_outputs)?;
        Ok(Box::new(LoadedCohereTranscribe2 {
            bundle,
            encoder,
            cache_init,
            decoder,
        }))
    }
}

#[derive(Deserialize)]
struct Manifest {
    schema_version: u32,
    architecture: String,
    eos_token_id: u32,
    max_length: usize,
    prompts: HashMap<String, Prompts>,
}

#[derive(Deserialize)]
struct Prompts {
    verbatim: Vec<i64>,
}

struct Bundle {
    directory: PathBuf,
    frontend: Frontend,
    manifest: Manifest,
    tokenizer: Tokenizer,
}

impl Bundle {
    fn open(path: &Path) -> Result<Self, TranscriptionError> {
        validate_model_path(path)?;
        let directory = path
            .parent()
            .and_then(Path::parent)
            .filter(|directory| directory.join(ENCODER_FILE) == path)
            .ok_or_else(|| invalid_model("expected the bundle's encoder/model.onnx"))?;
        let frontend = Frontend::load(&directory.join("frontend.f32"))?;
        let tokenizer = Tokenizer::load(&directory.join("tokenizer.json"))?;
        let manifest: Manifest = read_json(&directory.join("manifest.json"))?;
        if manifest.schema_version != 1
            || manifest.architecture != "encoder-cached-decoder"
            || manifest.max_length == 0
            || manifest.max_length > 512
            || !tokenizer.special_tokens.contains(&manifest.eos_token_id)
        {
            return Err(invalid_model("unsupported manifest configuration"));
        }
        for language in LANGUAGES.iter().copied().chain(["auto"]) {
            let prompt = manifest
                .prompts
                .get(language)
                .ok_or_else(|| invalid_model(format!("missing prompt for {language}")))?;
            if prompt.verbatim.is_empty()
                || prompt.verbatim.len() >= manifest.max_length
                || prompt.verbatim.iter().any(|&token| {
                    u32::try_from(token).map_or(true, |id| !tokenizer.vocab.contains_key(&id))
                })
            {
                return Err(invalid_model(format!(
                    "invalid verbatim prompt for {language}"
                )));
            }
        }

        Ok(Self {
            directory: directory.to_owned(),
            frontend,
            manifest,
            tokenizer,
        })
    }

    fn open_graph(&self, file: &str) -> Result<Session, TranscriptionError> {
        let path = self.directory.join(file);
        validate_model_path(&path)?;
        build_session(&path, GpuConfig::default())
            .map_err(|error| invalid_model(format!("could not load {file}: {error}")))
    }
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T, TranscriptionError> {
    let file = std::fs::File::open(path)
        .map_err(|error| invalid_model(format!("could not open {}: {error}", path.display())))?;
    serde_json::from_reader(std::io::BufReader::new(file))
        .map_err(|error| invalid_model(format!("could not read {}: {error}", path.display())))
}

fn invalid_model(details: impl Into<String>) -> TranscriptionError {
    TranscriptionError::invalid_model_with_details(details.into())
}

struct LoadedCohereTranscribe2 {
    bundle: Bundle,
    encoder: Session,
    cache_init: Session,
    decoder: Decoder,
}

impl LoadedModel for LoadedCohereTranscribe2 {
    fn transcribe(
        &mut self,
        request: &TranscriptionRequest,
    ) -> Result<EngineTranscriptOutput, TranscriptionError> {
        validate_audio_samples(&request.audio_samples)?;
        let prompt = self
            .bundle
            .manifest
            .prompts
            .get(&request.language)
            .filter(|_| {
                request.language == "auto" || LANGUAGES.contains(&request.language.as_str())
            })
            .ok_or_else(|| {
                TranscriptionError::unsupported_language(
                    &request.language,
                    "Cohere Transcribe 2 supports Auto and 14 languages",
                )
            })?;
        let mut segments = Vec::new();
        let mut diagnostics = Vec::new();
        let mut start = 0;
        let samples = &request.audio_samples;
        while start < samples.len() {
            let end = start + chunk_length(&samples[start..]);
            let chunk = &samples[start..end];
            if chunk.len() >= SAMPLE_RATE / 100 && chunk.iter().any(|sample| *sample != 0.0) {
                let (features, mask) = self.bundle.frontend.extract(chunk)?;
                let mut encoded = self.encoder.run(ort::inputs![
                    "input_features" => inference("encoder features", Tensor::from_array(features))?,
                    "input.attention_mask" => inference("encoder attention mask", Tensor::from_array(mask))?,
                ]).map_err(|error| TranscriptionError::transcription_failure("encoder", error))?;
                let hidden = take_output(&mut encoded, ENCODER_HIDDEN)?;
                let mask = take_output(&mut encoded, ENCODER_MASK)?;
                let cross_cache = self
                    .cache_init
                    .run(ort::inputs![
                        "encoder_outputs.last_hidden_state" => hidden,
                        DECODER_MASK => &mask,
                    ])
                    .map_err(|error| {
                        TranscriptionError::transcription_failure("cross-attention cache", error)
                    })?;
                let (tokens, stats) = self.decoder.generate(
                    &mask,
                    &cross_cache,
                    &prompt.verbatim,
                    &self.bundle.manifest,
                )?;
                let text = self.bundle.tokenizer.decode(&tokens);
                if !text.is_empty() {
                    segments.push(TranscriptSegment {
                        start_ms: (start as u64 * 1_000) / SAMPLE_RATE as u64,
                        end_ms: (end as u64 * 1_000) / SAMPLE_RATE as u64,
                        text,
                        speaker: None,
                        timestamp_granularity: TimestampGranularity::Utterance,
                        timestamp_source: TimestampSource::Vad,
                        words: Vec::new(),
                    });
                    diagnostics.push(stats);
                }
            }
            start = end;
        }
        Ok(EngineTranscriptOutput {
            segments,
            diagnostics,
            detected_language: None,
        })
    }
}

fn chunk_length(samples: &[f32]) -> usize {
    if samples.len() <= MAX_CHUNK_SAMPLES {
        return samples.len();
    }
    let search_start = MAX_CHUNK_SAMPLES - BOUNDARY_SEARCH_SAMPLES;
    let last_window = MAX_CHUNK_SAMPLES - ENERGY_WINDOW_SAMPLES;
    let mut best_energy = f32::INFINITY;
    let mut boundary = MAX_CHUNK_SAMPLES;
    for start in (search_start..last_window).step_by(ENERGY_WINDOW_SAMPLES) {
        let energy = samples[start..start + ENERGY_WINDOW_SAMPLES]
            .iter()
            .map(|sample| sample * sample)
            .sum::<f32>();
        if energy < best_energy {
            best_energy = energy;
            boundary = start;
        }
    }
    boundary
}

struct SelfCache {
    input: String,
    output: String,
    empty_shape: [usize; 4],
}

struct Decoder {
    session: Session,
    self_cache: Vec<SelfCache>,
    cross_cache: Vec<(String, String)>,
}

impl Decoder {
    fn load(session: Session, cache_outputs: &HashSet<String>) -> Result<Self, TranscriptionError> {
        let mut self_cache = Vec::new();
        let mut cross_cache = Vec::new();
        for input in session.inputs() {
            let name = input.name();
            let cache_name = name.strip_prefix("input.").unwrap_or(name);
            if cache_name.starts_with(SELF_CACHE) {
                let ValueType::Tensor {
                    ty: TensorElementType::Float32,
                    shape,
                    dimension_symbols,
                } = input.dtype()
                else {
                    return Err(invalid_model(format!("unexpected tensor type for {name}")));
                };
                let [1, heads, _, head_width] = **shape else {
                    return Err(invalid_model(format!(
                        "unexpected shape for {name}: {shape:?}"
                    )));
                };
                // The exports can store fixed dimensions as numeric symbols.
                let fixed_dimension = |dim: i64, axis: usize| {
                    if dim == -1 {
                        dimension_symbols[axis].parse::<i64>().unwrap_or(-1)
                    } else {
                        dim
                    }
                };
                let heads = fixed_dimension(heads, 1);
                let head_width = fixed_dimension(head_width, 3);
                let output = format!("output.{cache_name}");
                if heads != 4
                    || head_width != 128
                    || !session.outputs().iter().any(|value| value.name() == output)
                {
                    return Err(invalid_model(format!("unsupported decoder cache {name}")));
                }
                self_cache.push(SelfCache {
                    input: name.into(),
                    output,
                    empty_shape: [1, heads as usize, 0, head_width as usize],
                });
            } else if cache_name.starts_with(CROSS_CACHE) {
                let output = cache_outputs
                    .get(cache_name)
                    .or_else(|| cache_outputs.get(&format!("output.{cache_name}")))
                    .ok_or_else(|| {
                        invalid_model(format!("missing cross-attention cache {cache_name}"))
                    })?;
                cross_cache.push((name.into(), output.clone()));
            } else if name != DECODER_IDS && name != DECODER_MASK {
                return Err(invalid_model(format!("unexpected decoder input {name}")));
            }
        }
        if self_cache.is_empty()
            || self_cache.len() != cross_cache.len()
            || !session
                .outputs()
                .iter()
                .any(|value| value.name() == "logits")
        {
            return Err(invalid_model("incomplete cached decoder"));
        }
        Ok(Self {
            session,
            self_cache,
            cross_cache,
        })
    }

    fn generate(
        &mut self,
        mask: &DynValue,
        cross: &SessionOutputs<'_>,
        prompt: &[i64],
        manifest: &Manifest,
    ) -> Result<(Vec<u32>, SegmentDiagnostics), TranscriptionError> {
        let cross = self
            .cross_cache
            .iter()
            .map(|(input, output)| {
                cross
                    .get(output)
                    .map(|value| (input.as_str(), value))
                    .ok_or_else(|| {
                        TranscriptionError::transcription_failure("cache initialization", output)
                    })
            })
            .collect::<Result<Vec<_>, _>>()?;
        let mut cache = self
            .self_cache
            .iter()
            .map(|entry| {
                inference(
                    "initial decoder cache",
                    Tensor::from_array(ndarray::Array4::<f32>::zeros(entry.empty_shape)),
                )
                .map(Tensor::into_dyn)
            })
            .collect::<Result<Vec<_>, _>>()?;
        let mut tokens = Vec::new();
        let mut score = 0.0;
        let mut reached_eos = false;
        let mut token = prompt[0];
        // The last prompt token predicts the first generated token. The final
        // generated token does not need a decoder call of its own.
        for position in 0..manifest.max_length - 1 {
            let ids = inference("decoder token", Tensor::from_array(([1, 1], vec![token])))?;
            let mut inputs = Vec::with_capacity(2 + cache.len() + cross.len());
            inputs.push((DECODER_IDS, SessionInputValue::from(ids)));
            inputs.push((DECODER_MASK, SessionInputValue::from(mask)));
            inputs.extend(
                self.self_cache
                    .iter()
                    .zip(&cache)
                    .map(|(entry, value)| (entry.input.as_str(), SessionInputValue::from(value))),
            );
            inputs.extend(
                cross
                    .iter()
                    .map(|(name, value)| (*name, SessionInputValue::from(*value))),
            );
            let mut outputs = self
                .session
                .run(inputs)
                .map_err(|error| TranscriptionError::transcription_failure("decoder", error))?;

            if let Some(&prompt_token) = prompt.get(position + 1) {
                token = prompt_token;
            } else {
                let logits = take_output(&mut outputs, "logits")?;
                let (next, logprob) = greedy_argmax_with_logprob(&logits)?;
                if next == i64::from(manifest.eos_token_id) {
                    reached_eos = true;
                    break;
                }
                token = next;
                tokens.push(next as u32);
                score += logprob;
            }
            for (entry, value) in self.self_cache.iter().zip(&mut cache) {
                *value = take_output(&mut outputs, &entry.output)?;
            }
        }
        let count = tokens.len();
        Ok((
            tokens,
            SegmentDiagnostics {
                avg_logprob: (count > 0 && score.is_finite()).then(|| score / count as f32),
                decode_reached_eos: Some(reached_eos),
                token_count: Some(count as u32),
                no_speech_prob: None,
            },
        ))
    }
}

fn inference<T>(context: &str, result: ort::Result<T>) -> Result<T, TranscriptionError> {
    result.map_err(|error| TranscriptionError::transcription_failure(context, error))
}

fn take_output(
    outputs: &mut SessionOutputs<'_>,
    name: &str,
) -> Result<DynValue, TranscriptionError> {
    outputs
        .remove(name)
        .ok_or_else(|| TranscriptionError::transcription_failure("missing graph output", name))
}

#[derive(Deserialize)]
struct TokenizerFile {
    model: Vocabulary,
    added_tokens: Vec<AddedToken>,
}

#[derive(Deserialize)]
struct Vocabulary {
    vocab: HashMap<String, u32>,
}

#[derive(Deserialize)]
struct AddedToken {
    id: u32,
    content: String,
    special: bool,
}

struct Tokenizer {
    vocab: HashMap<u32, String>,
    special_tokens: HashSet<u32>,
}

impl Tokenizer {
    fn load(path: &Path) -> Result<Self, TranscriptionError> {
        let file: TokenizerFile = read_json(path)?;
        let mut vocab: HashMap<_, _> = file
            .model
            .vocab
            .into_iter()
            .map(|(text, id)| (id, text))
            .collect();
        let mut special_tokens = HashSet::new();
        for token in file.added_tokens {
            vocab.insert(token.id, token.content);
            if token.special {
                special_tokens.insert(token.id);
            }
        }
        Ok(Self {
            vocab,
            special_tokens,
        })
    }

    fn decode(&self, tokens: &[u32]) -> String {
        let mut text = String::new();
        let mut bytes = Vec::new();
        for token in tokens
            .iter()
            .filter(|token| !self.special_tokens.contains(token))
        {
            let Some(piece) = self.vocab.get(token) else {
                continue;
            };
            if let Some(byte) = piece
                .strip_prefix("<0x")
                .and_then(|hex| hex.strip_suffix('>'))
                .filter(|hex| hex.len() == 2)
                .and_then(|hex| u8::from_str_radix(hex, 16).ok())
            {
                bytes.push(byte);
                continue;
            }
            text.push_str(&String::from_utf8_lossy(&bytes));
            bytes.clear();
            text.extend(piece.chars().map(|ch| if ch == '▁' { ' ' } else { ch }));
        }
        text.push_str(&String::from_utf8_lossy(&bytes));
        text.trim().to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_audio_splits_at_the_quietest_window_within_the_graph_limit() {
        let mut samples = vec![0.25; MAX_CHUNK_SAMPLES + SAMPLE_RATE];
        let boundary = MAX_CHUNK_SAMPLES - BOUNDARY_SEARCH_SAMPLES + 7 * ENERGY_WINDOW_SAMPLES;
        samples[boundary..boundary + ENERGY_WINDOW_SAMPLES].fill(0.0);
        assert_eq!(chunk_length(&samples), boundary);
        assert_eq!(chunk_length(&samples[boundary..]), samples.len() - boundary);
    }
}
