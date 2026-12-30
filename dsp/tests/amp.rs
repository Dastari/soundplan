use soundplan_dsp::{Error, NamAmp, MAX_BYTES, MAX_FRAMES};

const ECHO: &[u8] = br#"{"version":"0.5.4","architecture":"Linear",
    "config":{"receptive_field":3,"bias":false},"weights":[0.25,0,-0.5]}"#;

#[test]
fn history_is_per_channel_and_resettable() {
    let mut left = NamAmp::new(ECHO, 48000).unwrap();
    let mut right = NamAmp::new(ECHO, 48000).unwrap();
    let mut impulse = [1.0, 0.0];
    left.process(&mut impulse).unwrap();
    assert_eq!(impulse, [0.25, 0.0]);
    let mut zero = [0.0];
    right.process(&mut zero).unwrap();
    assert_eq!(zero, [0.0]);
    left.process(&mut zero).unwrap();
    assert_eq!(zero, [-0.5]);
    left.process(&mut [1.0]).unwrap();
    left.reset();
    let mut silence = [0.0; MAX_FRAMES];
    left.process(&mut silence).unwrap();
    assert_eq!(silence, [0.0; MAX_FRAMES]);
}

#[test]
fn invalid_blocks_do_not_advance_the_stream() {
    let mut amp = NamAmp::new(ECHO, 48000).unwrap();
    amp.process(&mut [1.0]).unwrap();
    assert_eq!(amp.process(&mut []), Err(Error::Block));
    assert_eq!(amp.process(&mut [0.0; MAX_FRAMES + 1]), Err(Error::Block));
    assert_eq!(amp.process(&mut [f32::NAN]), Err(Error::NonFinite));
    let mut tail = [0.0; 3];
    amp.process(&mut tail).unwrap();
    assert_eq!(tail, [0.0, -0.5, 0.0]);
}

#[test]
fn reject_oversized_or_mismatched_captures_before_processing() {
    assert_eq!(NamAmp::new(ECHO, 44100).err(), Some(Error::Rate));
    assert_eq!(
        NamAmp::new(&vec![0; MAX_BYTES + 1], 48000).err(),
        Some(Error::Size)
    );
    assert_eq!(NamAmp::new(b"{", 48000).err(), Some(Error::Model));
    for body in [
        r#""architecture":"Linear","config":{"receptive_field":65536}"#,
        r#""architecture":"LSTM","config":{"input_size":1,"hidden_size":8,"num_layers":30000}"#,
        r#""architecture":"Sequential","config":{"models":[]}"#,
        r#""architecture":"WaveNet","config":{"condition_dsp":{},"layers":[]}"#,
        r#""architecture":"WaveNet","config":{"layers":[{"activation":"Tanh","input_size":1,"condition_size":1,"channels":1,"head_size":1,"kernel_size":3,"dilations":[8192,8192]}]}"#,
    ] {
        let bytes = format!(r#"{{"version":"0.5.4",{body},"weights":[]}}"#);
        assert_eq!(
            NamAmp::new(bytes.as_bytes(), 48000).err(),
            Some(Error::Unsupported)
        );
    }
}

// One cell with fixed half-open gates and a unit candidate weight, no bias.
// h[t] = tanh(0.5 * c[t-1] + 0.5 * tanh(x[t])) / 2.
#[test]
fn lstm_matches_the_recurrence_across_arbitrary_blocks() {
    let model = br#"{"version":"0.5.4","architecture":"LSTM","sample_rate":44100,
        "config":{"input_size":1,"hidden_size":1,"num_layers":1},
        "weights":[0,0,0,0,1,0,0,0,0,0,0,0,0,0,1,0]}"#;
    let mut amp = NamAmp::new(model, 44100).unwrap();
    for _ in 0..2 {
        let mut c = 0.0;
        for n in [1, 128, 31, 512, 3] {
            let mut block: Vec<_> = (0..n).map(|i| i as f32 / n as f32 - 0.5).collect();
            let input = block.clone();
            amp.process(&mut block).unwrap();
            for (sample, out) in input.into_iter().zip(block) {
                c = 0.5 * (c + sample.tanh());
                assert!((out - 0.5 * c.tanh()).abs() < 1e-5);
            }
        }
        amp.reset();
    }
}
