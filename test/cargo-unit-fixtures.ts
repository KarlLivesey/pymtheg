// SPDX-License-Identifier: MIT
// Cargo target-directory files for completed build scripts and proc macros,
// in Cargo's per-unit (`unit`) and legacy layouts. Shared by the Cargo unit
// proof suite and the Rust toolchain route suite.

/** A 16-digit Cargo hash as the 64-bit integer Cargo's fingerprint JSON records. */
export const cargoU64 = (hex: string): string =>
  Buffer.from(hex, "hex").readBigUInt64LE().toString();
/** A unit's success fingerprint: the hash file and its JSON. */
export const cargoSuccess = (
  file: string,
  hash: string,
  json = '{"rustc":1,"deps":[],"local":[]}',
) => ({
  [file]: hash,
  [`${file}.json`]: json,
});
/**
 * A rustc dep-info file: the root first, then the other files it read
 * (modules, `include_str!` inputs), as rustc writes them, escaping only
 * spaces.
 */
const depInfo = (output: string, files: readonly string[]): string => {
  const escaped = files.map((file) => file.replaceAll(" ", "\\ "));
  return `${output}: ${escaped.join(" ")}\n\n${escaped.map((file) => `${file}:\n`).join("")}`;
};
/**
 * A build script Cargo compiled and ran to success, as profile-relative
 * files, in the per-unit (`unit`) or legacy layout. `src` is the script's
 * root source in the compiler's dep-info; `options.inputs` are other files
 * the compilation read.
 */
export function cargoScript(
  layout: string,
  pkg: string,
  src: string,
  options: {
    run?: string;
    compile?: string;
    built?: string;
    inputs?: readonly string[];
    stdout?: string;
  } = {},
): Record<string, string> {
  const run = options.run ?? "0123456789abcdef";
  const compile = options.compile ?? "1123456789abcdef";
  const built = options.built ?? "aaaabbbbccccdddd";
  const runJson = `{"rustc":1,"deps":[[7,"build_script_build",false,${cargoU64(built)}]],"local":[]}`;
  const unit = layout === "unit";
  const compileDir = unit
    ? `build/${pkg}/${compile}/fingerprint`
    : `.fingerprint/${pkg}-${compile}`;
  const runDir = unit
    ? `build/${pkg}/${run}/fingerprint`
    : `.fingerprint/${pkg}-${run}`;
  return {
    ...cargoSuccess(`${compileDir}/build-script-build-script-build`, built),
    [unit
      ? `build/${pkg}/${compile}/out/build_script_build.d`
      : `build/${pkg}-${compile}/build_script_build-${compile}.d`]: depInfo(
      "script",
      [src, ...(options.inputs ?? [])],
    ),
    ...cargoSuccess(
      `${runDir}/run-build-script-build-script-build`,
      "0123012301230123",
      runJson,
    ),
    [unit ? `build/${pkg}/${run}/run/stdout` : `build/${pkg}-${run}/output`]:
      options.stdout ?? "",
  };
}
/**
 * A proc-macro library Cargo compiled to success, as profile-relative files;
 * `inputs` are other files the compilation read.
 */
export function cargoMacro(
  layout: string,
  pkg: string,
  crate: string,
  src: string,
  hash = "abcdef0123456789",
  inputs: readonly string[] = [],
): Record<string, string> {
  const unit = layout === "unit";
  const fingerprints = unit
    ? `build/${pkg}/${hash}/fingerprint`
    : `.fingerprint/${pkg}-${hash}`;
  const out = unit ? `build/${pkg}/${hash}/out` : "deps";
  return {
    ...cargoSuccess(`${fingerprints}/lib-${crate}`, "4567456745674567"),
    [`${out}/lib${crate}-${hash}.so`]: "",
    [`${out}/${crate}-${hash}.d`]: depInfo("lib", [src, ...inputs]),
  };
}
