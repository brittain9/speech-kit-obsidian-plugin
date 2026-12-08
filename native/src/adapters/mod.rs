pub mod firefox_translations;

#[cfg(feature = "engine-hy-mt")]
pub mod tencent_hy_mt;

#[cfg(feature = "engine-cohere-transcribe")]
pub mod cohere_transcribe;
#[cfg(feature = "engine-cohere-transcribe")]
pub mod cohere_transcribe_2;

#[cfg(feature = "engine-moonshine")]
pub mod moonshine;

#[cfg(feature = "engine-nemotron-asr")]
pub mod nemotron_asr;

#[cfg(feature = "engine-pocket-tts")]
pub mod pocket_tts;

#[cfg(feature = "engine-whisper")]
pub mod whisper;

#[cfg(feature = "engine-supertonic")]
pub mod supertonic;

#[cfg(any(feature = "engine-nemotron-asr", feature = "engine-parakeet-unified"))]
pub(crate) mod nemo_rnnt;
#[cfg(feature = "engine-parakeet-unified")]
pub mod parakeet_unified;

#[cfg(feature = "engine-qwen-asr")]
pub mod qwen_asr;
