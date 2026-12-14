import type { SupportedImageMimeType } from "@work-shape/catalyst-core";

// How far from the end of the bytes a format's end marker may stand. Some writers pad a file
// after it; a file cut off while it was written ends before its marker.
const END_MARKER_WINDOW_BYTES = 64;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// The IEND chunk's type and its fixed checksum: the last chunk of every PNG.
const PNG_END = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
const JPEG_START = [0xff, 0xd8, 0xff];
const JPEG_END = [0xff, 0xd9];
const GIF_TRAILER = [0x3b];

/**
 * Whether the bytes are a whole image of the type they are declared as: the format's signature at
 * the start and, where the format has one, its end marker at the end. A model provider refuses a
 * request that holds an image it cannot read, so an image cut off while it was written, or a file
 * named for another format, never goes to it. Reads only the first and last bytes.
 */
export function isCompleteImageData(data: Uint8Array, mimeType: SupportedImageMimeType): boolean {
  switch (mimeType) {
    case "image/png":
      return startsWith(data, PNG_SIGNATURE) && endsNear(data, PNG_END);
    case "image/jpeg":
      return startsWith(data, JPEG_START) && endsNear(data, JPEG_END);
    case "image/gif":
      return (
        (startsWith(data, ascii("GIF87a")) || startsWith(data, ascii("GIF89a"))) &&
        endsNear(data, GIF_TRAILER)
      );
    case "image/webp": {
      if (!startsWith(data, ascii("RIFF")) || !startsWith(data.subarray(8), ascii("WEBP"))) {
        return false;
      }
      // The RIFF header says how many bytes follow it.
      const declared = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(
        4,
        true
      );
      return declared + 8 <= data.byteLength;
    }
  }
}

function startsWith(data: Uint8Array, prefix: readonly number[]): boolean {
  return data.byteLength >= prefix.length && prefix.every((byte, index) => data[index] === byte);
}

function endsNear(data: Uint8Array, marker: readonly number[]): boolean {
  const from = Math.max(0, data.byteLength - END_MARKER_WINDOW_BYTES);
  for (let index = data.byteLength - marker.length; index >= from; index -= 1) {
    if (marker.every((byte, offset) => data[index + offset] === byte)) return true;
  }
  return false;
}

function ascii(value: string): number[] {
  return [...value].map((character) => character.charCodeAt(0));
}
