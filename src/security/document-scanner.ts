import { createConnection } from "node:net";

export type MalwareScanOptions = {
  host?: string;
  port?: number;
  timeoutMs?: number;
  maxBytes?: number;
};

const serviceUnavailable = (message: string, code: string) =>
  Object.assign(new Error(message), { status: 503, code });
const rejectedFile = (message: string, code: string) =>
  Object.assign(new Error(message), { status: 415, code });

export function assertDocumentSignature(contentType: string, prefix: Uint8Array): void {
  const bytes = Buffer.from(prefix);
  const starts = (signature: number[]) => signature.every((byte, index) => bytes[index] === byte);
  const valid =
    contentType === "application/pdf" ? bytes.subarray(0, 5).toString("ascii") === "%PDF-" :
    contentType === "image/jpeg" ? starts([0xff, 0xd8, 0xff]) :
    contentType === "image/png" ? starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) :
    contentType === "image/webp" ? bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP" :
    contentType === "application/msword" ? starts([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) :
    contentType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    contentType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ? starts([0x50, 0x4b, 0x03, 0x04]) :
    false;
  if (!valid) throw rejectedFile("The uploaded file signature does not match its declared document type.", "DOCUMENT_SIGNATURE_MISMATCH");
}

async function writeChunk(socket: import("node:net").Socket, chunk: Buffer): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    socket.write(chunk, error => error ? reject(error) : resolve());
  });
}

export async function scanDocumentWithClamAV(
  source: AsyncIterable<Uint8Array>,
  contentType: string,
  options: MalwareScanOptions = {}
): Promise<void> {
  const host = options.host || process.env.CLAMAV_HOST;
  const port = options.port || Number(process.env.CLAMAV_PORT || 3310);
  const timeoutMs = options.timeoutMs || 15_000;
  const maxBytes = options.maxBytes || 15 * 1024 * 1024;
  if (!host) throw serviceUnavailable("Malware scanning is not configured. Document upload is blocked.", "MALWARE_SCANNER_NOT_CONFIGURED");

  const iterator = source[Symbol.asyncIterator]();
  const prefixChunks: Buffer[] = [];
  let prefixLength = 0;
  while (prefixLength < 16) {
    const next = await iterator.next();
    if (next.done) break;
    const chunk = Buffer.from(next.value);
    prefixChunks.push(chunk);
    prefixLength += chunk.length;
  }
  const first = Buffer.concat(prefixChunks);
  assertDocumentSignature(contentType, first.subarray(0, 16));

  async function* replay(): AsyncGenerator<Uint8Array> {
    yield first;
    while (true) {
      const next = await iterator.next();
      if (next.done) break;
      yield next.value;
    }
  }

  await new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host, port });
    let response = "";
    let totalBytes = 0;
    let settled = false;
    let timeout: ReturnType<typeof setTimeout>;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      socket.destroy();
      reject(error);
    };
    timeout = setTimeout(() => fail(serviceUnavailable("Malware scanner timed out. Document upload is blocked.", "MALWARE_SCANNER_TIMEOUT")), timeoutMs);
    socket.on("error", () => fail(serviceUnavailable("Malware scanner is unavailable. Document upload is blocked.", "MALWARE_SCANNER_UNAVAILABLE")));
    const completeResponse = () => {
      if (settled) return;
      if (/FOUND\b/.test(response)) {
        fail(Object.assign(new Error("The uploaded document was identified as malicious and has been quarantined."), { status: 422, code: "MALWARE_DETECTED" }));
      } else if (/stream:\s*OK|^OK$/i.test(response)) {
        settled = true;
        clearTimeout(timeout);
        socket.destroy();
        resolve();
      } else {
        fail(serviceUnavailable("Malware scanner returned an invalid response. Document upload is blocked.", "MALWARE_SCANNER_INVALID_RESPONSE"));
      }
    };
    socket.on("data", data => {
      response += data.toString("utf8");
      if (response.includes("\0")) completeResponse();
    });
    socket.on("end", completeResponse);
    socket.on("connect", async () => {
      try {
        await writeChunk(socket, Buffer.from("zINSTREAM\0", "binary"));
        for await (const value of replay()) {
          const valueBuffer = Buffer.from(value);
          for (let offset = 0; offset < valueBuffer.length; offset += 64 * 1024) {
            const chunk = valueBuffer.subarray(offset, Math.min(offset + 64 * 1024, valueBuffer.length));
            totalBytes += chunk.length;
            if (totalBytes > maxBytes) throw rejectedFile("The uploaded document exceeds the permitted size.", "DOCUMENT_TOO_LARGE");
            const length = Buffer.alloc(4);
            length.writeUInt32BE(chunk.length, 0);
            await writeChunk(socket, length);
            await writeChunk(socket, chunk);
          }
        }
        await writeChunk(socket, Buffer.alloc(4));
        socket.end();
      } catch (error) {
        fail(error instanceof Error ? error : serviceUnavailable("Malware scanning failed.", "MALWARE_SCANNER_UNAVAILABLE"));
      }
    });
  });
}
