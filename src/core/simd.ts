import type { SimdCheckResult } from './types';

/**
 * Minimal WebAssembly SIMD probe module (i32x4.splat) to detect legacy browsers
 * such as iOS/iPadOS Safari 16.3 and older before instantiating @babylonjs/havok.
 */
const WASM_SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0,
  1, 5, 1, 96, 0, 1, 123,
  3, 2, 1, 0,
  10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

export function checkWebAssemblySimd(): SimdCheckResult {
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.validate !== 'function') {
    return {
      wasmSupported: false,
      simdSupported: false,
      reason: 'WebAssembly is not available in this browser.',
    };
  }

  try {
    const simdSupported = WebAssembly.validate(WASM_SIMD_PROBE);
    if (!simdSupported) {
      return {
        wasmSupported: true,
        simdSupported: false,
        reason:
          'WebAssembly SIMD is not supported in this browser (required by Havok; iOS Safari 16.4+ or modern Chrome/Firefox/Edge needed).',
      };
    }

    return {
      wasmSupported: true,
      simdSupported: true,
      reason: null,
    };
  } catch (err) {
    return {
      wasmSupported: true,
      simdSupported: false,
      reason: `WebAssembly SIMD probe failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
