# C-57: audit of the 19-pin comparison on the final head

Main (86ca1f2b) and the final head (main merged in) indexed each pin cold
with the same project id; `link-diff.mjs` lists every link that gained or
lost Level 2, changed target, changed resolution otherwise, or exists in
only one store. `audit.mjs` prints each with its source line and its
targets' lines, read from the pin. The files below are its output.

## Every lost Level 2 link (embassy, 43; no other pin loses one)

`audit-embassy-lost-to-candidates.txt` (13) and
`audit-embassy-lost-to-unresolved.txt` (30). Each was read against the pin.

| Links | Site | Main's target | Why main was wrong |
| ---: | --- | --- | --- |
| 13 | embassy-nrf `crypto/pka/mod.rs`, `driver.rs`: `hw::ecc_add`, `ecc_double`, `ecc_mul`, `ecdsa_sign`, `ecdsa_verify`, `point_check` | `crypto/pka/cracen.rs` | `mod hw` is `cryptocell/mod.rs` under `_cryptocell` and `cracen.rs` under `_cracen` (`pka/mod.rs:42`); `cryptocell/mod.rs:8` re-exports the same names from `ecc.rs`. Now a candidate set holding both. |
| 6 | embassy-nrf `crypto/symmetric/aes.rs`: `hw::GcmState`, `gcm_init`, `gcm_aad` (2), `gcm_payload`, `gcm_finish` | `aes_cracen.rs` | The sites are under `any(_cryptocell-312, _cracen)`; `nrf5340-app-s` enables `_cryptocell` and `_cryptocell-312`, so `hw` is `aes_cryptocell.rs`, whose `gcm` module defines them (`aes_cryptocell.rs:170`, `:294`). Now unresolved. |
| 4 | embassy-nrf `usb/usbhs.rs:86–87`: `Endpoint`, `In`, `Out` | `usb/mod.rs` | `usbhs.rs:19–20` imports them from `embassy_usb_synopsys_otg`; `usb/mod.rs` is the other alternative. |
| 2 | embassy-nxp `time_driver/rtc.rs:142`: `impl Driver` | `time_driver/pit.rs` `struct Driver` | `rtc.rs:7` imports the `embassy_time_driver::Driver` trait; `pit.rs` is the other alternative. |
| 7 | embassy-stm32 `rcc/f247.rs`, `g0.rs`, `g4.rs`, `h.rs`, `u5.rs`, `wba.rs`: `PllSource` | `rcc/f013.rs` | Each `rcc` file is one `mod _version` alternative and imports its own `PllSource` from the PAC (`f247.rs:11`). |
| 6 | embassy-stm32 `rcc/l.rs`, `u5.rs`: `MSIRange` | `rcc/u3.rs` | As above (`l.rs:6`). |
| 4 | embassy-stm32 `usb/otg.rs:269–270`: `Endpoint`, `In`, `Out` | `usb/usb.rs` | `usb.rs` and `otg.rs` are the two `mod _version` alternatives. |
| 1 | embassy-stm32 `usb/mod.rs:30`: `fsel_from_freq`, under `#[cfg(stm32n6)]` | `usb/otg.rs:484` | **Main was right.** `otg.rs` is the module under the `otg` cfg, which the build script sets for stm32n6; the tool does not read build-script cfgs, so the call is unresolved. |

## Gains

Seeded samples (`audit.mjs … 5757 30`): `audit-embassy-gained-sample.txt`
(30 of 2,669) and `audit-rustls-gained-sample.txt` (30 of 679). Every
change on serde, crossbeam, helix and dioxus: `audit-small-pins.txt`. All
were read against the pins and are true. Some that needed more than the
site's own file:

- embassy-nrf chip files' `impl_ppi_channel!` → `ppi/mod.rs:260`, defined
  under `not(feature = "_nrf51")`: `chips/nrf51.rs` is the first `mod chip`
  alternative (`lib.rs:241`), so every later chip file excludes `_nrf51`.
- embassy-stm32 `adc/mod.rs:1156` `RingBufferedAdc` → `adc/ringbuffered.rs`:
  `mod ringbuffered` is unconditional (`adc/mod.rs:46`).
- embassy-mspm0 `i2c_target.rs` `Instance` → `i2c.rs:1012`: imported at
  `i2c_target.rs:16`.
- rustls `bogo/src/main.rs` `hpke::DH_KEM_X25519_HKDF_SHA256_AES_256` →
  `rustls-aws-lc-rs/src/hpke/mod.rs:212`: `bogo` imports `hpke` from
  `rustls_aws_lc_rs` (`main.rs:35–42`), a path dependency.
- crossbeam `atomic/seq_lock.rs` and `seq_lock_wide.rs`: each file's
  `SeqLock` and `SeqLockWriteGuard` bind that file's own struct; main gave
  both files' structs as candidates.

Rustls's 6,045 and serde's 1,772 data-only changes, read on serde: 1,678
unresolved links in `serde_derive` changed only their reason from
`conditional-name-may-be-absent` to their own, and 94 changed only a
receiver-typing gap label.

## Resolution changes otherwise

`audit-embassy-resolution-sample.txt` (20 of 157). Of embassy's 157: 108
go from unresolved to a candidate set (embassy-nrf chip files'
`impl_spim!` and `impl_saadc_input!`, defined twice under opposite cfgs in
`spim.rs` and `saadc.rs`); 49 go from a candidate set to unresolved, 43 of
them in embassy-stm32's `rcc` files, where the set named other
alternatives' items.
