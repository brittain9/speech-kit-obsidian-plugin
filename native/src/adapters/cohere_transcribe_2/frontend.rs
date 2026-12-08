use std::path::Path;
use std::sync::Arc;

use ndarray::{Array2, Array3, s};
use realfft::num_complex::Complex32;
use realfft::{RealFftPlanner, RealToComplex};

use crate::transcription::TranscriptionError;

const WINDOW_SIZE: usize = 400;
const FFT_SIZE: usize = 512;
const FFT_BINS: usize = FFT_SIZE / 2 + 1;
const FFT_WINDOW_START: usize = (FFT_SIZE - WINDOW_SIZE) / 2;
const HOP_SIZE: usize = 160;
const MEL_BINS: usize = 128;
const PREEMPHASIS: f32 = 0.97;
const DITHER: f32 = 1.0e-5;
const LOG_FLOOR: f32 = 1.0 / 16_777_216.0;
const NORM_EPSILON: f32 = 1.0e-5;
const TABLE_BYTES: usize = (WINDOW_SIZE + MEL_BINS * FFT_BINS) * size_of::<f32>();

pub(super) struct Frontend {
    window: [f32; WINDOW_SIZE],
    mel_weights: Array2<f32>,
    fft: Arc<dyn RealToComplex<f32>>,
    fft_input: Vec<f32>,
    fft_output: Vec<Complex32>,
    fft_scratch: Vec<Complex32>,
}

impl Frontend {
    pub(super) fn load(path: &Path) -> Result<Self, TranscriptionError> {
        use std::io::Read;

        let invalid = |message: &str| {
            TranscriptionError::invalid_model_with_details(format!("{}: {message}", path.display()))
        };
        let file = std::fs::File::open(path).map_err(|error| invalid(&error.to_string()))?;
        let mut bytes = Vec::with_capacity(TABLE_BYTES);
        file.take((TABLE_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|error| invalid(&error.to_string()))?;
        if bytes.len() != TABLE_BYTES {
            return Err(invalid("unexpected frontend table size"));
        }
        let mut values = bytes
            .chunks_exact(4)
            .map(|bytes| f32::from_le_bytes(bytes.try_into().expect("four bytes per float")));
        let window = std::array::from_fn(|_| values.next().expect("validated table size"));
        let mel_weights = Array2::from_shape_vec((MEL_BINS, FFT_BINS), values.collect())
            .expect("validated table size");
        if window.iter().any(|value| !value.is_finite())
            || mel_weights
                .iter()
                .any(|value| !value.is_finite() || *value < 0.0)
        {
            return Err(invalid("invalid frontend table values"));
        }

        Ok(Self::new(window, mel_weights))
    }

    fn new(window: [f32; WINDOW_SIZE], mel_weights: Array2<f32>) -> Self {
        let fft = RealFftPlanner::new().plan_fft_forward(FFT_SIZE);
        Self {
            window,
            mel_weights,
            fft_input: fft.make_input_vec(),
            fft_output: fft.make_output_vec(),
            fft_scratch: fft.make_scratch_vec(),
            fft,
        }
    }

    pub(super) fn extract(
        &mut self,
        samples: &[f32],
    ) -> Result<(Array3<f32>, Array2<bool>), TranscriptionError> {
        let valid_frames = samples.len() / HOP_SIZE;
        let mask = Array2::from_shape_fn((1, valid_frames + 1), |(_, frame)| frame < valid_frames);
        // A single valid frame has no sample variance. Its centered value is zero.
        if valid_frames < 2 {
            return Ok((Array3::zeros((1, valid_frames + 1, MEL_BINS)), mask));
        }
        let waveform = dither_and_preemphasize(samples);
        let mut power = Array2::zeros((valid_frames, FFT_BINS));

        for (frame, mut spectrum) in power.outer_iter_mut().enumerate() {
            let center = frame * HOP_SIZE;
            let start = center.saturating_sub(WINDOW_SIZE / 2);
            let end = (center + WINDOW_SIZE / 2).min(waveform.len());
            let skip = (WINDOW_SIZE / 2).saturating_sub(center);
            let offset = FFT_WINDOW_START + skip;

            self.fft_input.fill(0.0);
            for ((target, &sample), &weight) in self.fft_input[offset..]
                .iter_mut()
                .zip(&waveform[start..end])
                .zip(&self.window[skip..])
            {
                *target = sample * weight;
            }
            self.fft
                .process_with_scratch(
                    &mut self.fft_input,
                    &mut self.fft_output,
                    &mut self.fft_scratch,
                )
                .map_err(|error| {
                    TranscriptionError::transcription_failure("Cohere frontend FFT", error)
                })?;
            for (power, value) in spectrum.iter_mut().zip(&self.fft_output) {
                *power = value.norm_sqr();
            }
        }

        let mut mel = power.dot(&self.mel_weights.t());
        mel.mapv_inplace(|energy| (energy + LOG_FLOOR).ln());
        let n = valid_frames as f32;
        for mut band in mel.columns_mut() {
            let mean = band.sum() / n;
            band.mapv_inplace(|value| value - mean);
            let variance = band.iter().map(|value| value * value).sum::<f32>() / (n - 1.0);
            let denominator = variance.sqrt() + NORM_EPSILON;
            band.mapv_inplace(|value| value / denominator);
        }

        let mut features = Array3::zeros((1, valid_frames + 1, MEL_BINS));
        features.slice_mut(s![0, ..valid_frames, ..]).assign(&mel);
        Ok((features, mask))
    }
}

fn dither_and_preemphasize(samples: &[f32]) -> Vec<f32> {
    let mut rng = Mt19937::new(samples.len() as u32);
    let mut waveform: Vec<_> = (0..samples.len()).map(|_| rng.uniform()).collect();
    let mut blocks = waveform.chunks_exact_mut(16);
    for block in &mut blocks {
        normal_block(block);
    }
    if !blocks.into_remainder().is_empty() {
        // Match the reference CPU generator's replacement of the final 16 samples.
        let final_block = &mut waveform[samples.len() - 16..];
        final_block.fill_with(|| rng.uniform());
        normal_block(final_block);
    }

    let mut previous = 0.0;
    for (noise, &sample) in waveform.iter_mut().zip(samples) {
        let dithered = sample + DITHER * *noise;
        *noise = dithered - PREEMPHASIS * previous;
        previous = dithered;
    }
    waveform
}

fn normal_block(block: &mut [f32]) {
    let (radials, angles) = block.split_at_mut(8);
    for (radial, angle) in radials.iter_mut().zip(angles) {
        let radius = (-2.0 * (1.0 - *radial).ln()).sqrt();
        let (sin, cos) = (std::f32::consts::TAU * *angle).sin_cos();
        *radial = radius * cos;
        *angle = radius * sin;
    }
}

const MT_STATE_SIZE: usize = 624;
const MT_OFFSET: usize = 397;

/// The reference CPU generator emits the low 24 bits of MT19937 draws as floats.
struct Mt19937 {
    words: [u32; MT_STATE_SIZE],
    cursor: usize,
}

impl Mt19937 {
    fn new(seed: u32) -> Self {
        let mut words = [seed; MT_STATE_SIZE];
        for index in 1..MT_STATE_SIZE {
            let previous = words[index - 1];
            words[index] = 1_812_433_253_u32
                .wrapping_mul(previous ^ (previous >> 30))
                .wrapping_add(index as u32);
        }
        Self {
            words,
            cursor: MT_STATE_SIZE,
        }
    }

    fn uniform(&mut self) -> f32 {
        if self.cursor == MT_STATE_SIZE {
            for index in 0..MT_STATE_SIZE {
                let next = self.words[(index + 1) % MT_STATE_SIZE];
                let combined = (self.words[index] & 0x8000_0000) | (next & 0x7fff_ffff);
                let parity = (combined & 1).wrapping_mul(0x9908_b0df);
                self.words[index] =
                    self.words[(index + MT_OFFSET) % MT_STATE_SIZE] ^ (combined >> 1) ^ parity;
            }
            self.cursor = 0;
        }
        let mut word = self.words[self.cursor];
        self.cursor += 1;
        word ^= word >> 11;
        word ^= (word << 7) & 0x9d2c_5680;
        word ^= (word << 15) & 0xefc6_0000;
        word ^= word >> 18;
        (word & 0x00ff_ffff) as f32 / 16_777_216.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frontend_matches_reference_on_quiet_pcm_with_a_partial_hop() {
        // These values come from PyTorch's seeded CPU randn, centered STFT,
        // and per-band sample standard deviation, using this synthetic table.
        // The 643-sample waveform also crosses the MT state and dither block boundaries.
        let waveform: Vec<_> = (0..643).map(|i| ((i % 73) as f32 - 36.0) * 5e-7).collect();
        let mut mel_weights = Array2::zeros((MEL_BINS, FFT_BINS));
        mel_weights.column_mut(2).fill(0.5);
        mel_weights.column_mut(33).fill(0.25);
        mel_weights[[1, 128]] = 0.125;
        let mut frontend = Frontend::new([0.75; WINDOW_SIZE], mel_weights);
        let (features, mask) = frontend.extract(&waveform).unwrap();
        let expected = [
            [-0.672_996, -0.790_459],
            [-0.259_092, 1.366_171],
            [-0.544_825, 0.125_923],
            [1.476_913, -0.701_670],
        ];
        assert_eq!(mask.as_slice().unwrap(), &[true, true, true, true, false]);
        assert_eq!(features.shape(), &[1, 5, 128]);
        for (frame, expected_bands) in expected.iter().enumerate() {
            for (band, &expected_value) in expected_bands.iter().enumerate() {
                let value = features[[0, frame, band]];
                assert!(
                    (value - expected_value).abs() < 5e-4,
                    "{frame}/{band}: {value}"
                );
            }
        }
        assert!(
            features
                .slice(s![0, 4, ..])
                .iter()
                .all(|value| *value == 0.0)
        );
    }

    #[test]
    fn a_single_valid_frame_normalizes_to_finite_zeros() {
        let mut frontend = Frontend::new([1.0; WINDOW_SIZE], Array2::ones((MEL_BINS, FFT_BINS)));
        let (features, mask) = frontend.extract(&[0.2; HOP_SIZE]).unwrap();
        assert_eq!(mask.as_slice().unwrap(), &[true, false]);
        assert!(features.iter().all(|value| *value == 0.0));
    }
}
