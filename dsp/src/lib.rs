//! A bounded, independent mono amp for a live channel or an offline stream.
//! Build it once before playback. No file access or allocation in process().

use nam_rs::{Model, NamModel};
use serde::Deserialize;
use serde_json::{value::RawValue, Value};

#[cfg(target_arch = "wasm32")]
mod wasm;

pub const MAX_BYTES: usize = 1 << 20;
pub const MAX_FRAMES: usize = 512;

/// Errors returned by both the Rust API and the single-channel WASM adapter.
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    Size = 1,
    Model,
    Unsupported,
    Rate,
    Block,
    NonFinite,
    Unloaded,
}

// Check sizes *before* nam-rs expands per-layer parameters and allocates
// histories. A tiny file can request a very long prewarm or delay line.
#[derive(Deserialize)]
struct Header<'a> {
    architecture: &'a str,
    #[serde(borrow)]
    config: &'a RawValue,
}

fn dimension(v: &Value, name: &str, limit: u64) -> Result<u64, Error> {
    v[name]
        .as_u64()
        .filter(|n| (1..=limit).contains(n))
        .ok_or(Error::Unsupported)
}

fn check_config(bytes: &[u8]) -> Result<(), Error> {
    if !(1..=MAX_BYTES).contains(&bytes.len()) {
        return Err(Error::Size);
    }
    let h: Header = serde_json::from_slice(bytes).map_err(|_| Error::Model)?;
    if h.config.get().len() > 8192 {
        return Err(Error::Unsupported);
    }
    let cfg: Value = serde_json::from_str(h.config.get()).map_err(|_| Error::Model)?;
    match h.architecture {
        "Linear" => {
            dimension(&cfg, "receptive_field", 4096)?;
        }
        "LSTM" => {
            dimension(&cfg, "input_size", 1)?;
            dimension(&cfg, "hidden_size", 32)?;
            dimension(&cfg, "num_layers", 2)?;
        }
        "WaveNet" => {
            // Classic mono layer arrays. Deliberately keep nested models,
            // optional heads, grouped convolutions and FiLM outside this ABI.
            if !cfg["condition_dsp"].is_null() || !cfg["head"].is_null() {
                return Err(Error::Unsupported);
            }
            let layers = cfg["layers"].as_array().ok_or(Error::Model)?;
            if !(1..=4).contains(&layers.len()) {
                return Err(Error::Unsupported);
            }
            let mut history = 0;
            for layer in layers {
                if layer.as_object().ok_or(Error::Model)?.keys().any(|key| {
                    !matches!(
                        key.as_str(),
                        "input_size"
                            | "condition_size"
                            | "head_size"
                            | "channels"
                            | "kernel_size"
                            | "dilations"
                            | "activation"
                            | "gated"
                            | "head_bias"
                    )
                }) || !layer["activation"].is_string()
                {
                    return Err(Error::Unsupported);
                }
                dimension(layer, "input_size", 32)?;
                dimension(layer, "condition_size", 1)?;
                dimension(layer, "channels", 32)?;
                dimension(layer, "head_size", 32)?;
                let kernel = dimension(layer, "kernel_size", 16)?;
                let ds = layer["dilations"].as_array().ok_or(Error::Model)?;
                if !(1..=32).contains(&ds.len()) {
                    return Err(Error::Unsupported);
                }
                for dilation in ds {
                    let d = dilation
                        .as_u64()
                        .filter(|v| (1..=8192).contains(v))
                        .ok_or(Error::Unsupported)?;
                    history += d * (kernel - 1);
                }
            }
            if history > 16384 {
                return Err(Error::Unsupported);
            }
        }
        _ => return Err(Error::Unsupported),
    }
    Ok(())
}

/// Owns all state for a single channel. Create a separate amp for each signal.
pub struct NamAmp(Model);

impl NamAmp {
    /// Parse and prewarm a model at the exact stream rate. Legacy files use 48 kHz.
    pub fn new(bytes: &[u8], sample_rate: u32) -> Result<Self, Error> {
        check_config(bytes)?;
        let file = NamModel::from_slice(bytes).map_err(|_| Error::Model)?;
        if !(8000..=192000).contains(&sample_rate)
            || file.expected_sample_rate() != f64::from(sample_rate)
        {
            return Err(Error::Rate);
        }
        if file.weights.len() > 32768 || !file.weights.iter().all(|x| x.is_finite()) {
            return Err(Error::Model);
        }
        let model = Model::from_nam(&file).map_err(|_| Error::Model)?;
        Ok(Self(model))
    }

    /// Advance the amp exactly once for each frame, replacing the input in place.
    /// Non-finite input is rejected before advancing the model.
    pub fn process(&mut self, samples: &mut [f32]) -> Result<(), Error> {
        if !(1..=MAX_FRAMES).contains(&samples.len()) {
            return Err(Error::Block);
        }
        if !samples.iter().all(|x| x.is_finite()) {
            return Err(Error::NonFinite);
        }
        self.0.process_buffer(samples);
        if !samples.iter().all(|x| x.is_finite()) {
            samples.fill(0.0);
            self.reset();
            return Err(Error::NonFinite);
        }
        Ok(())
    }

    /// Restore the model's prewarmed state for a new playback or seek.
    pub fn reset(&mut self) {
        self.0.reset();
    }
}
