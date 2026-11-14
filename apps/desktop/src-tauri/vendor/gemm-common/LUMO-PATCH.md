# gemm-common 0.19.0 ARM64 compatibility patch

Source: the published MIT-licensed `gemm-common` 0.19.0 crate from crates.io.
Original archive SHA256:
`88027625910cc9b1085aaaa1c4bc46bb3a36aad323452b33c25b5e4e7c8e2a3e`.
The cached archive was checked against the checksum in the original Cargo.lock.
Upstream: https://github.com/sarah-ek/gemm .

Only four functions in `src/simd.rs` change: `vmulq_f16`, `vaddq_f16`,
`vfmaq_f16` and `vfmaq_laneq_f16` receive `#[target_feature(enable = "fp16")]`,
matching the existing scalar FP16 helpers in the same upstream module.

On a default `aarch64-unknown-linux-gnu` build, Rust/LLVM rejects the half-vector
assembly in these helpers with `instruction requires: fullfp16`. macOS ARM64's
default target already enables this feature, which hid the problem locally.
The original runtime detection and dispatch remain unchanged. Global
`-C target-feature=+fp16` or `target-cpu=native` would raise requirements for the
whole executable, so neither is used as a workaround.

The source, normalized Cargo.toml and upstream license are kept here so builds
are reproducible without modifying any developer's registry cache. Remove the
Cargo patch when an upstream release includes the equivalent fix and passes
the generic ARM64 compile and CPU F32/F16 matrix regression in `embeddings.rs`.
