#![cfg(feature = "engine-cohere-transcribe")]

mod common;

use std::io::{BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use common::{audio, driver, text};
use serde_json::{Value, json};
use uuid::Uuid;

const ENGLISH: (&str, &str, &str) = (
    "en",
    "3575-170457-0051.wav",
    "At tea time they were sad and silent and the meal went away untouched by any of the three",
);
const GERMAN: (&str, &str, &str) = (
    "de",
    "de-fleurs-1577.wav",
    "das erschien mir nicht sinnvoll es war ganz gewiss nicht fair",
);

#[test]
#[ignore = "downloads 285 MB from the pinned catalog"]
fn nano_managed_install_transcribes_known_speech() {
    install_and_transcribe("cohere_transcribe_2_nano_q4", 481_598_619);
}

#[test]
#[ignore = "downloads 2.30 GB from the pinned catalog"]
fn full_managed_install_transcribes_known_speech() {
    install_and_transcribe("cohere_transcribe_2_int8", 3_465_001_117);
}

#[test]
#[ignore = "downloads the 2.13 GB first-generation Q4 bundle"]
fn first_generation_managed_model_still_transcribes() {
    let selection = json!({
        "kind": "catalog_model",
        "runtimeId": "onnx_runtime",
        "familyId": "cohere_transcribe",
        "modelId": "cohere_transcribe_q4",
    });
    let store = store_path();
    let mut sidecar = Sidecar::spawn();
    sidecar.install(&selection, &store);
    let run = sidecar.transcribe(&selection, &store, "en", &samples(ENGLISH.1), false);
    let wer = text::word_error_rate(ENGLISH.2, &run.text);
    eprintln!("first-generation Cohere Q4: {} (WER {wer:.3})", run.text);
    assert!(wer <= 0.30, "{} (WER {wer:.3})", run.text);
    sidecar.remove(&selection, &store);
}

#[cfg(feature = "engine-whisper")]
#[test]
#[ignore = "uses the pinned Whisper Large V3 Turbo model"]
fn whisper_turbo_baseline() {
    let path = common::model::require_multilingual_whisper_model();
    benchmark(
        &json!({
            "kind": "external_file",
            "runtimeId": "whisper_cpp",
            "familyId": "whisper",
            "filePath": path,
        }),
        &store_path(),
    );
}

fn store_path() -> PathBuf {
    std::env::var_os("STT_TEST_COHERE_2_STORE")
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir().join("speech-kit-cohere-2-e2e"))
}

fn install_and_transcribe(model_id: &str, restored_payload: u64) {
    let selection = json!({
        "kind": "catalog_model",
        "runtimeId": "onnx_runtime",
        "familyId": "cohere_transcribe_2",
        "modelId": model_id,
    });
    let store = store_path();
    let mut sidecar = Sidecar::spawn();
    // Set reuse only after running a fresh managed install through this test.
    if std::env::var_os("STT_TEST_COHERE_2_REUSE").is_none() {
        sidecar.install(&selection, &store);
    }
    sidecar.send(&json!({
        "type": "list_installed_models",
        "modelStorePathOverride": store,
    }));
    let event = sidecar.until("installed_models");
    let installed = event["models"].as_array().expect("installed models");
    let model = installed
        .iter()
        .find(|model| model["modelId"] == model_id)
        .expect("managed model in store");
    assert_eq!(model["totalSizeBytes"], restored_payload);
    drop(sidecar);

    benchmark(&selection, &store);

    let mut sidecar = Sidecar::spawn();
    let silence = sidecar.transcribe(&selection, &store, "auto", &vec![0; 32_000], true);
    assert!(silence.text.is_empty(), "silence: {}", silence.text);
    let short = samples(ENGLISH.1);
    let short = sidecar.transcribe(&selection, &store, "en", &short[..32_000], true);
    assert!(
        short.text.to_lowercase().contains("tea"),
        "short: {}",
        short.text
    );
    let repeated = samples(ENGLISH.1).repeat(9);
    assert!(repeated.len() > 35 * 16_000);
    let long = sidecar.transcribe(&selection, &store, "en", &repeated, true);
    assert!(
        long.text.to_lowercase().matches("untouched").count() >= 8,
        "long input: {}",
        long.text
    );
    assert!(long.utterance_timing, "expected utterance timing");

    if std::env::var_os("STT_TEST_COHERE_2_KEEP_MODELS").is_none() {
        sidecar.remove(&selection, &store);
    }
}

fn samples(file: &str) -> Vec<i16> {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/audio")
        .join(file);
    audio::decode_wav_16k_mono(&fixture).unwrap()
}

fn benchmark(selection: &Value, store: &Path) {
    let mut sidecar = Sidecar::spawn();
    for (language, file, reference) in [ENGLISH, GERMAN] {
        let pcm = samples(file);
        let audio_seconds = pcm.len() as f64 / 16_000.0;
        for requested_language in ["auto", language] {
            let run = sidecar.transcribe(selection, store, requested_language, &pcm, false);
            let wer = text::word_error_rate(reference, &run.text);
            let first_text_ms = run.first_text.expect("useful text").as_millis();
            let final_text_ms = run.final_text.expect("final text").as_millis();
            let throughput = audio_seconds / run.final_text.unwrap().as_secs_f64();
            eprintln!(
                "{file} {requested_language}: WER={wer:.3} first_ms={first_text_ms} final_ms={final_text_ms} realtime={throughput:.2} peak_kib={:?} text={}",
                sidecar.peak_rss_kib(),
                run.text,
            );
            assert!(
                wer <= 0.30,
                "{requested_language}: {} (WER {wer:.3})",
                run.text
            );
        }
    }
}

struct Run {
    text: String,
    first_text: Option<Duration>,
    final_text: Option<Duration>,
    utterance_timing: bool,
}

struct Sidecar {
    child: Child,
    stdin: ChildStdin,
    events: Receiver<(Instant, Value)>,
    reader: Option<JoinHandle<()>>,
}

impl Sidecar {
    fn spawn() -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_local-dictation-sidecar"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take().unwrap();
        let mut stdout = BufReader::new(child.stdout.take().unwrap());
        let (tx, events) = mpsc::channel();
        let reader = Some(std::thread::spawn(move || {
            while let Some(event) = driver::read_event_frame(&mut stdout) {
                if tx.send((Instant::now(), event)).is_err() {
                    break;
                }
            }
        }));
        Self {
            child,
            stdin,
            events,
            reader,
        }
    }

    fn send(&mut self, command: &Value) {
        driver::write_command_frame(&mut self.stdin, command).unwrap();
        self.stdin.flush().unwrap();
    }

    fn receive(&self) -> Value {
        self.receive_timed().1
    }

    fn receive_timed(&self) -> (Instant, Value) {
        let (received_at, event) = self
            .events
            .recv_timeout(Duration::from_secs(300))
            .expect("sidecar event");
        assert_ne!(event["type"], "error", "{event}");
        (received_at, event)
    }

    fn until(&self, event_type: &str) -> Value {
        loop {
            let event = self.receive();
            if event["type"] == event_type {
                return event;
            }
        }
    }

    fn install(&mut self, selection: &Value, store: &Path) {
        let install_id = Uuid::new_v4().to_string();
        self.send(&json!({
            "type": "install_model",
            "runtimeId": selection["runtimeId"],
            "familyId": selection["familyId"],
            "modelId": selection["modelId"],
            "installId": install_id,
            "modelStorePathOverride": store,
        }));
        loop {
            let event = self.receive();
            if event["type"] == "model_install_update" && event["installId"] == install_id {
                assert_ne!(event["state"], "failed", "{event}");
                assert_ne!(event["state"], "cancelled", "{event}");
                if event["state"] == "completed" {
                    eprintln!("{} managed install completed", selection["modelId"]);
                    break;
                }
            }
        }
    }

    fn remove(&mut self, selection: &Value, store: &Path) {
        self.send(&json!({
            "type": "remove_model",
            "runtimeId": selection["runtimeId"],
            "familyId": selection["familyId"],
            "modelId": selection["modelId"],
            "modelStorePathOverride": store,
        }));
        assert_eq!(self.until("model_removed")["removed"], true);
    }

    fn transcribe(
        &mut self,
        selection: &Value,
        store: &Path,
        language: &str,
        pcm: &[i16],
        file_audio: bool,
    ) -> Run {
        let session_id = Uuid::new_v4().to_string();
        self.send(&json!({
            "type": "start_session",
            "sessionId": session_id,
            "sessionStartUnixMs": 1_700_000_000_000_u64,
            "mode": "always_on",
            "language": language,
            "accelerationPreference": "cpu_only",
            "modelSelection": selection,
            "modelStorePathOverride": store,
            "fileAudioFlowControl": file_audio,
        }));
        let input_start = Instant::now();
        for frame in audio::samples_to_frames(pcm) {
            driver::write_audio_frame(&mut self.stdin, &session_id, &frame).unwrap();
        }
        let stop_requested = Instant::now();
        self.send(&json!({ "type": "stop_session", "sessionId": session_id }));
        let mut run = Run {
            text: String::new(),
            first_text: None,
            final_text: None,
            utterance_timing: false,
        };
        loop {
            let (received_at, event) = self.receive_timed();
            match event["type"].as_str() {
                Some("session_stopped") => break,
                Some("context_request") => self.send(&json!({
                    "type": "context_response", "correlationId": event["correlationId"], "context": null,
                })),
                Some("transcript_ready") => {
                    let text = event["text"].as_str().unwrap();
                    if text.trim().is_empty() {
                        continue;
                    }
                    run.first_text.get_or_insert(received_at.saturating_duration_since(input_start));
                    if event["isFinal"] == true {
                        run.final_text = Some(received_at.saturating_duration_since(stop_requested));
                        if !run.text.is_empty() {
                            run.text.push(' ');
                        }
                        run.text.push_str(text);
                        run.utterance_timing |= event["segments"].as_array().is_some_and(|segments| {
                            segments.iter().any(|segment| segment["timestampGranularity"] == "utterance"
                                && segment["endMs"].as_u64() > segment["startMs"].as_u64())
                        });
                    }
                }
                _ => {}
            }
        }
        run
    }

    fn peak_rss_kib(&self) -> Option<u64> {
        let status = std::fs::read_to_string(format!("/proc/{}/status", self.child.id())).ok()?;
        status.lines().find_map(|line| {
            let value = line.strip_prefix("VmHWM:")?.split_whitespace().next()?;
            value.parse().ok()
        })
    }
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}
