/** Save a blob as a file on this device (a link with `download`; works over plain HTTP). */
export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  // some browsers start the download only after this task: give the URL a moment
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
