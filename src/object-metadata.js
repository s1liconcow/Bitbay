export function filenameMetadata(filename) {
  return filename ? { "bitbay-filename": encodeURIComponent(filename) } : undefined;
}

export function storedFilename(metadata) {
  const encoded = metadata?.["bitbay-filename"];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {}
  }
  return metadata?.name;
}
