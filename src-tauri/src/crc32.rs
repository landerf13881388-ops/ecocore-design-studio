//! v51.8: CRC32 (IEEE, reflected) for native-side payload verification.
//!
//! The deferred-hydration pump used to re-run the JS slicing-by-8 pass over
//! every payload it materialized — a second full read of ~200 MB on the
//! WebView main thread just to compare against the central directory's
//! checksum. The checksum now travels with the ranged read instead: the
//! pump passes the primed CRC as a hint, and THIS implementation verifies it
//! inside the blocking read task, off the UI thread. Same polynomial and
//! table shape as `src/engine/assets/asset-crc.ts`, so the two sides agree
//! bit-for-bit on every payload.

use std::sync::OnceLock;

static TABLES: OnceLock<[[u32; 256]; 8]> = OnceLock::new();

fn tables() -> &'static [[u32; 256]; 8] {
  TABLES.get_or_init(|| {
    let mut tables = [[0u32; 256]; 8];
    for value in 0..256u32 {
      let mut entry = value;
      for _ in 0..8 {
        entry = if entry & 1 != 0 {
          0xedb8_8320 ^ (entry >> 1)
        } else {
          entry >> 1
        };
      }
      tables[0][value as usize] = entry;
    }
    for table in 1..8 {
      for value in 0..256u32 {
        let previous = tables[table - 1][value as usize];
        tables[table][value as usize] = tables[0][(previous & 0xff) as usize] ^ (previous >> 8);
      }
    }
    tables
  })
}

/// CRC32 (IEEE, reflected) — the writer's payload checksum algorithm.
pub fn crc32_ieee(bytes: &[u8]) -> u32 {
  let tables = tables();
  let mut crc: u32 = 0xffff_ffff;
  let chunks = bytes.len() / 8 * 8;
  let mut index = 0;
  while index < chunks {
    let word = u32::from_le_bytes([
      bytes[index],
      bytes[index + 1],
      bytes[index + 2],
      bytes[index + 3],
    ]);
    crc ^= word;
    crc = tables[7][(crc & 0xff) as usize]
      ^ tables[6][((crc >> 8) & 0xff) as usize]
      ^ tables[5][((crc >> 16) & 0xff) as usize]
      ^ tables[4][(crc >> 24) as usize]
      ^ tables[3][bytes[index + 4] as usize]
      ^ tables[2][bytes[index + 5] as usize]
      ^ tables[1][bytes[index + 6] as usize]
      ^ tables[0][bytes[index + 7] as usize];
    index += 8;
  }
  while index < bytes.len() {
    crc = tables[0][((crc ^ bytes[index] as u32) & 0xff) as usize] ^ (crc >> 8);
    index += 1;
  }
  crc ^ 0xffff_ffff
}

#[cfg(test)]
mod tests {
  use super::crc32_ieee;

  #[test]
  fn known_vectors_match_the_js_implementation() {
    assert_eq!(crc32_ieee(b""), 0);
    assert_eq!(crc32_ieee(b"123456789"), 0xcbf4_3926);
    assert_eq!(
      crc32_ieee(b"The quick brown fox jumps over the lazy dog"),
      0x414f_a339
    );
  }

  #[test]
  fn long_input_slices_cleanly() {
    // A 7-byte tail exercises the residual loop after the 8-byte blocks.
    let bytes = vec![7u8; 8 * 1024 * 1024 + 7];
    let single = crc32_ieee(&bytes);
    let mut two_parts = bytes.clone();
    assert_eq!(single, crc32_ieee(&two_parts));
    two_parts[0] = 8;
    assert_ne!(single, crc32_ieee(&two_parts));
  }
}
